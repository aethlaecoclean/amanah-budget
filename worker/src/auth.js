// Qist Budget accounts: sign up / sign in with Google, or with a 6-digit code sent by email.
//
// What is stored: the email address, and hashes of sign-in tokens and codes. Names, budgets and sync
// codes never come here. An account proves who may use the app and the sync server; it can't unlock
// anyone's budget, because budgets are encrypted with a sync code this server never sees.
//
// Settings (Cloudflare → amanah-sync → Settings → Variables and Secrets, type "Secret"):
//   BREVO_API_KEY + MAIL_FROM               turn on email codes
//   GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET turn on "Continue with Google"
// Until at least one pair is set and SIGN_IN allows it, sign-in is off and the app and sync work as they did before.

import { b64u, unb64u, json } from './util.js';

const enc = new TextEncoder();
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const CODE_TTL = 10 * MIN, FLOW_TTL = 10 * MIN, GRANT_TTL = 2 * MIN;
const SESSION_TTL = 90 * DAY;
const MAX_TRIES = 5;           // wrong guesses allowed per code
const RESEND_WAIT = MIN;       // between two codes to the same address
const PER_ADDRESS_HOUR = 5;
const PER_IP_HOUR = 20;
const PER_DAY_TOTAL = 280;     // stay inside Brevo's free 300 emails a day

// SIGN_IN in wrangler.toml says which methods are switched on: "google,email", just one, or "off".
export const methods = (env) => {
  const on = String(env.SIGN_IN ?? 'google,email').split(',').map((x) => x.trim());
  return {
    google: on.includes('google') && !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    email: on.includes('email') && !!(env.BREVO_API_KEY && env.MAIL_FROM)
  };
};
// Pasting a key often brings a stray space or line break with it, which Google and Brevo reject.
const KEYS = ['BREVO_API_KEY', 'MAIL_FROM', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'];
const tidy = (env) => ({ ...env, ...Object.fromEntries(KEYS.filter((k) => env[k]).map((k) => [k, String(env[k]).trim()])) });
export const authOn = (env) => { const m = methods(env); return m.google || m.email; };

const random = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const sha = async (s) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function sixDigits() {
  const a = new Uint32Array(1);
  do crypto.getRandomValues(a); while (a[0] >= 4294000000); // drop the uneven tail so every code is equally likely
  return String(a[0] % 1e6).padStart(6, '0');
}
export function cleanEmail(v) {
  const e = String(v || '').trim().toLowerCase();
  return e.length <= 254 && /^[^\s@<>",;:\\()[\]]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e) ? e : null;
}
const fail = (status, code, error, extra) => json({ error, code, ...extra }, status);

export class Accounts {
  constructor(ctx, env) {
    this.env = tidy(env);
    this.sql = ctx.storage.sql;
    for (const q of [
      'CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
      'CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, account TEXT NOT NULL, exp INTEGER NOT NULL)',
      'CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account)',
      'CREATE TABLE IF NOT EXISTS codes (id TEXT PRIMARY KEY, email TEXT NOT NULL, hash TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, exp INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS flows (state TEXT PRIMARY KEY, back TEXT NOT NULL, challenge TEXT NOT NULL, verifier TEXT NOT NULL, nonce TEXT NOT NULL, exp INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS grants (hash TEXT PRIMARY KEY, email TEXT NOT NULL, challenge TEXT NOT NULL, exp INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS hits (k TEXT NOT NULL, at INTEGER NOT NULL)',
      'CREATE INDEX IF NOT EXISTS hits_k ON hits(k, at)'
    ]) this.sql.exec(q);
    const r = this.sql.exec("SELECT v FROM kv WHERE k = 'pepper'").toArray();
    this.pepper = r.length ? r[0].v : random();
    if (!r.length) this.sql.exec("INSERT INTO kv (k, v) VALUES ('pepper', ?)", this.pepper);
  }
  one(q, ...a) { return this.sql.exec(q, ...a).toArray()[0]; }
  // Keyed hash, so a leaked table can't be matched against guessed emails or codes.
  async keyed(s) {
    const k = await crypto.subtle.importKey('raw', enc.encode(this.pepper), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(s)));
  }
  purge(now) {
    for (const t of ['sessions', 'codes', 'flows', 'grants']) this.sql.exec(`DELETE FROM ${t} WHERE exp <= ?`, now);
    this.sql.exec('DELETE FROM hits WHERE at <= ?', now - DAY);
  }
  hits(k, since) { return this.one('SELECT COUNT(*) AS n FROM hits WHERE k = ? AND at > ?', k, since).n; }

  // The id comes from the email, so deleting an account and signing up again gives the same id
  // and the budget saved on a person's devices is still theirs.
  async signIn(email) {
    const id = (await this.keyed('account:' + email)).slice(0, 22);
    const now = Date.now(); const token = random(); const hash = await sha(token);
    const isNew = !this.one('SELECT id FROM accounts WHERE id = ?', id);
    if (isNew) this.sql.exec('INSERT INTO accounts (id, email, created) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', id, email, now);
    this.sql.exec('INSERT INTO sessions (hash, account, exp) VALUES (?, ?, ?)', hash, id, now + SESSION_TTL);
    return json({ token, account: { id, email }, exp: now + SESSION_TTL, isNew });
  }
  async session(token) {
    if (!TOKEN.test(token || '')) return null;
    const hash = await sha(token); const now = Date.now();
    const s = this.one('SELECT s.account, s.exp, a.email FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.hash = ? AND s.exp > ?', hash, now);
    if (!s) return null;
    if (s.exp < now + SESSION_TTL - DAY) { s.exp = now + SESSION_TTL; this.sql.exec('UPDATE sessions SET exp = ? WHERE hash = ?', s.exp, hash); }
    return { hash, ...s };
  }

  async fetch(req) {
    const url = new URL(req.url); const path = url.pathname;
    this.purge(Date.now());
    if (req.method === 'GET') {
      if (path === '/google/start') return this.googleStart(url);
      if (path === '/google/callback') return this.googleCallback(url);
    }
    if (path === '/status' && req.method === 'GET') return json(await this.status());
    const s = await this.session(req.headers.get('X-Qist-Session'));
    if (path === '/check') return new Response(null, { status: s ? 204 : 401 });
    if (path === '/me' && req.method === 'GET') return s ? json({ account: { id: s.account, email: s.email }, exp: s.exp }) : fail(401, 'signin', 'Please sign in again.');
    if (req.method !== 'POST') return fail(404, 'notfound', 'not found');
    const body = (await req.json().catch(() => null)) || {};
    if (path === '/email/start') return this.emailStart(body, req.headers.get('X-Client-IP') || '');
    if (path === '/email/verify') return this.emailVerify(body);
    if (path === '/google/finish') return this.googleFinish(body);
    if (path === '/signout') { if (s) this.sql.exec('DELETE FROM sessions WHERE hash = ?', s.hash); return json({ ok: true }); }
    if (!s) return fail(401, 'signin', 'Please sign in again.');
    if (path === '/signout-all') { this.sql.exec('DELETE FROM sessions WHERE account = ?', s.account); return json({ ok: true }); }
    if (path === '/delete') {
      this.sql.exec('DELETE FROM sessions WHERE account = ?', s.account);
      this.sql.exec('DELETE FROM codes WHERE email = ?', s.email);
      this.sql.exec('DELETE FROM accounts WHERE id = ?', s.account);
      return json({ ok: true });
    }
    return fail(404, 'notfound', 'not found');
  }

  // ---------- Setup check ----------
  // Asks Google and Brevo whether they accept the saved keys, whether or not sign-in is switched on.
  // Says only what is wrong, never the keys or addresses, and asks at most once a minute.
  async status() {
    const now = Date.now();
    if (this.checked && this.checked.at > now - MIN) return this.checked.result;
    const [google, email] = await Promise.all([this.googleStatus(), this.emailStatus()]);
    this.checked = { at: now, result: { google, email } };
    return this.checked.result;
  }
  async googleStatus() {
    if (!this.env.GOOGLE_CLIENT_ID || !this.env.GOOGLE_CLIENT_SECRET) return 'keys missing';
    try {
      const { data } = await this.googleToken({ code: 'setup-check', redirect_uri: String(this.env.APP_URLS || '').split(',')[0] });
      // With good keys Google gets as far as refusing the made-up code.
      if (['invalid_grant', 'redirect_uri_mismatch'].includes(data.error)) return 'ok';
      return data.error === 'invalid_client' ? 'Google rejects the client ID or client secret' : `unexpected answer: ${String(data.error).slice(0, 40)}`;
    } catch (e) { return 'could not reach Google'; }
  }
  async emailStatus() {
    if (!this.env.BREVO_API_KEY || !this.env.MAIL_FROM) return 'keys missing';
    try {
      const res = await fetch('https://api.brevo.com/v3/senders', { headers: { 'api-key': this.env.BREVO_API_KEY, Accept: 'application/json' } });
      if (res.status === 401 || res.status === 403) return 'Brevo rejects the API key';
      if (!res.ok) return `unexpected answer: ${res.status}`;
      // Brevo accepts mail from an unknown sender and then quietly drops it, so check the sender too.
      const from = ((await res.json()).senders || []).find((x) => String(x.email).toLowerCase() === this.env.MAIL_FROM.toLowerCase());
      return from ? (from.active ? 'ok' : 'the MAIL_FROM sender is not verified in Brevo') : 'MAIL_FROM is not a sender in Brevo';
    } catch (e) { return 'could not reach Brevo'; }
  }

  // ---------- Email codes ----------
  async emailStart(body, ip) {
    if (!methods(this.env).email) return fail(404, 'off', 'Email sign-up is not switched on yet.');
    const email = cleanEmail(body.email);
    if (!email) return fail(400, 'email', "That email address doesn't look right. Check it and try again.");
    const who = 'to:' + await this.keyed(email); const from = 'ip:' + await this.keyed(ip);
    const now = Date.now();
    if (this.hits(who, now - RESEND_WAIT)) return fail(429, 'wait', 'A code was just sent. Wait a minute before asking for another.');
    if (this.hits(who, now - HOUR) >= PER_ADDRESS_HOUR || this.hits(from, now - HOUR) >= PER_IP_HOUR) return fail(429, 'limit', 'Too many codes requested. Try again in an hour.');
    if (this.hits('all', now - DAY) >= PER_DAY_TOTAL) return fail(429, 'limit', "We can't send more codes today. Try again tomorrow, or continue with Google.");
    for (const k of [who, from, 'all']) this.sql.exec('INSERT INTO hits (k, at) VALUES (?, ?)', k, now);
    const id = random(); const code = sixDigits(); // the code only works together with this id, which only the asking device gets
    this.sql.exec('INSERT INTO codes (id, email, hash, exp) VALUES (?, ?, ?, ?)', id, email, await this.keyed(id + ':' + code), now + CODE_TTL);
    if (!(await this.sendCode(email, code))) {
      this.sql.exec('DELETE FROM codes WHERE id = ?', id);
      this.sql.exec('DELETE FROM hits WHERE k = ? AND at = ?', who, now);
      return fail(502, 'mail', "We couldn't send the email. Try again in a moment.");
    }
    return json({ request: id, email, exp: now + CODE_TTL });
  }
  async sendCode(email, code) {
    try {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST', headers: { 'api-key': this.env.BREVO_API_KEY, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          sender: { name: 'Qist Budget', email: this.env.MAIL_FROM }, to: [{ email }],
          subject: `${code} is your Qist Budget code`,
          textContent: `Your Qist Budget code is ${code}\n\nType it in the app to finish signing in. It works for 10 minutes, once.\n\nNever share this code. If you didn't ask for it, ignore this email: nobody can get in without it.`,
          htmlContent: `<div style="font-family:Arial,sans-serif;max-width:440px;margin:auto;padding:24px;color:#0d1714"><p style="font-size:18px;font-weight:bold;color:#0f766e;margin:0 0 20px">Qist Budget</p><p style="margin:0 0 8px">Your sign-in code is</p><p style="font-size:34px;font-weight:bold;letter-spacing:6px;margin:0 0 20px">${code}</p><p style="margin:0 0 12px">Type it in the app to finish signing in. It works for 10 minutes, once.</p><p style="color:#57655f;font-size:14px;margin:0">Never share this code. If you didn't ask for it, ignore this email: nobody can get in without it.</p></div>`
        })
      });
      if (!res.ok) console.error('brevo', res.status, (await res.text()).slice(0, 300));
      return res.ok;
    } catch (e) { console.error('brevo', e && e.message); return false; }
  }
  async emailVerify(body) {
    const id = String(body.request || ''); const code = String(body.code || '').replace(/\D/g, '');
    if (!TOKEN.test(id) || code.length !== 6) return fail(400, 'code', 'Enter the 6 digits from the email.');
    const hash = await this.keyed(id + ':' + code);
    // Count the try before comparing, in one step, so parallel guesses can't slip past the limit.
    const row = this.one('UPDATE codes SET tries = tries + 1 WHERE id = ? AND tries < ? AND exp > ? RETURNING email, hash, tries', id, MAX_TRIES, Date.now());
    if (!row) return fail(410, 'expired', 'That code has expired. Ask for a new one.');
    if (row.hash !== hash) {
      const left = MAX_TRIES - row.tries;
      return left ? fail(400, 'code', `That code isn't right. ${left} ${left === 1 ? 'try' : 'tries'} left.`) : fail(410, 'expired', 'Too many wrong tries. Ask for a new code.');
    }
    this.sql.exec('DELETE FROM codes WHERE id = ?', id);
    return this.signIn(row.email);
  }

  // ---------- Google (authorization code + PKCE) ----------
  // The app keeps a random verifier and sends only its hash. The sign-in result that comes back in
  // the address bar is useless without that verifier, so it can't be replayed on another device.
  async googleStart(url) {
    const back = url.searchParams.get('return') || ''; const challenge = url.searchParams.get('challenge') || '';
    const allowed = String(this.env.APP_URLS || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!allowed.includes(back)) return fail(400, 'return', 'This app address is not allowed to use Google sign-in.');
    if (!methods(this.env).google) return Response.redirect(back + '#auth_error=off', 302);
    if (!TOKEN.test(challenge)) return fail(400, 'challenge', 'bad request');
    const state = random(), nonce = random(), verifier = random();
    this.sql.exec('INSERT INTO flows (state, back, challenge, verifier, nonce, exp) VALUES (?, ?, ?, ?, ?, ?)', state, back, challenge, verifier, nonce, Date.now() + FLOW_TTL);
    const q = new URLSearchParams({
      client_id: this.env.GOOGLE_CLIENT_ID, redirect_uri: url.searchParams.get('callback'), response_type: 'code', scope: 'openid email',
      state, nonce, code_challenge: await sha(verifier), code_challenge_method: 'S256', prompt: 'select_account'
    });
    return Response.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q, 302);
  }
  async googleCallback(url) {
    const flow = this.one('DELETE FROM flows WHERE state = ? AND exp > ? RETURNING *', url.searchParams.get('state') || '', Date.now());
    if (!flow) return new Response('This sign-in link has expired. Go back to Qist Budget and try again.', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    const back = (h) => Response.redirect(flow.back + '#' + h, 302);
    const code = url.searchParams.get('code');
    if (!code) return back('auth_error=cancelled');
    let email = null;
    try {
      const { status, data } = await this.googleToken({ code, redirect_uri: url.searchParams.get('callback'), code_verifier: flow.verifier });
      if (!data.id_token) throw new Error(`${status} ${data.error}: ${data.error_description}`);
      // The token comes straight from Google over HTTPS, so its claims can be read without checking the signature.
      const c = JSON.parse(new TextDecoder().decode(unb64u(data.id_token.split('.')[1])));
      const ok = /^(https:\/\/)?accounts\.google\.com$/.test(c.iss) && c.aud === this.env.GOOGLE_CLIENT_ID && c.nonce === flow.nonce && c.exp * 1000 > Date.now();
      if (ok && c.email_verified === true) email = cleanEmail(c.email);
    } catch (e) { console.error('google', e && e.message); }
    if (!email) return back('auth_error=google');
    const grant = random();
    this.sql.exec('INSERT INTO grants (hash, email, challenge, exp) VALUES (?, ?, ?, ?)', await sha(grant), email, flow.challenge, Date.now() + GRANT_TTL);
    return back('auth=' + grant);
  }
  async googleToken(fields) {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.env.GOOGLE_CLIENT_ID, client_secret: this.env.GOOGLE_CLIENT_SECRET, grant_type: 'authorization_code', ...fields })
    });
    return { status: res.status, data: await res.json() };
  }
  async googleFinish(body) {
    const [hash, challenge] = await Promise.all([sha(String(body.grant || '')), sha(String(body.verifier || ''))]);
    const g = this.one('DELETE FROM grants WHERE hash = ? AND challenge = ? AND exp > ? RETURNING email', hash, challenge, Date.now());
    return g ? this.signIn(g.email) : fail(400, 'expired', 'That sign-in has expired. Try again.');
  }
}
