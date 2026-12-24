// Qist Budget accounts: a passkey (Face ID, fingerprint or device PIN), with a 6-digit emailed code as the fallback.
//
// What is stored: passkey public keys, an email address if the person adds one, and hashes of sign-in
// tokens and codes. Budgets are encrypted with a recovery code this server never sees. Each passkey can
// keep a copy of that code here, locked with a secret only the passkey can produce.
//
// SIGN_IN in wrangler.toml: "passkey,email", "passkey", or "off" (the app then opens without sign-in).
// Emailed codes also need two Secrets in Cloudflare, BREVO_API_KEY and MAIL_FROM, and are offered
// only while Brevo accepts both.

import { b64u, unb64u, json } from './util.js';
import { checkClient, checkAssertion, importKey } from './passkey.js';

const enc = new TextEncoder();
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const CODE_TTL = 10 * MIN, CHALLENGE_TTL = 5 * MIN;
const SESSION_TTL = 90 * DAY;
const MAX_TRIES = 5;           // wrong guesses allowed per code
const RESEND_WAIT = MIN;       // between two codes to the same address
const PER_ADDRESS_HOUR = 5;
const PER_IP_HOUR = 20;
const CHALLENGES_IP_HOUR = 120;
const MAX_PASSKEYS = 20;       // per account
const PER_DAY_TOTAL = 280;     // stay inside Brevo's free 300 emails a day

const allows = (env, method) => String(env.SIGN_IN || 'off').split(',').map((x) => x.trim()).includes(method);
export const authOn = (env) => allows(env, 'passkey');
// Pasting a key often brings a stray space or line break with it, which Brevo rejects.
const tidy = (env) => ({ ...env, BREVO_API_KEY: String(env.BREVO_API_KEY || '').trim(), MAIL_FROM: String(env.MAIL_FROM || '').trim() });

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
    this.apps = String(env.APP_URLS || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => new URL(x));
    this.sql = ctx.storage.sql;
    for (const q of [
      'CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
// "accounts" is the first version's table, where every account had to have an email.
      'CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, email TEXT UNIQUE, created INTEGER NOT NULL)',
      'INSERT OR IGNORE INTO members (id, email, created) SELECT id, email, created FROM accounts',
      'DELETE FROM accounts',
      'CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, account TEXT NOT NULL, alg INTEGER NOT NULL, spki TEXT NOT NULL, wrapped TEXT, created INTEGER NOT NULL)',
      'CREATE INDEX IF NOT EXISTS passkeys_account ON passkeys(account)',
      'CREATE TABLE IF NOT EXISTS challenges (c TEXT PRIMARY KEY, exp INTEGER NOT NULL)',
      'CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, account TEXT NOT NULL, exp INTEGER NOT NULL)',
      'CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account)',
      'CREATE TABLE IF NOT EXISTS codes (id TEXT PRIMARY KEY, email TEXT NOT NULL, hash TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, exp INTEGER NOT NULL)',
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
    for (const t of ['sessions', 'codes', 'challenges']) this.sql.exec(`DELETE FROM ${t} WHERE exp <= ?`, now);
    this.sql.exec('DELETE FROM hits WHERE at <= ?', now - DAY);
  }
  hits(k, since) { return this.one('SELECT COUNT(*) AS n FROM hits WHERE k = ? AND at > ?', k, since).n; }

  // An email account's id comes from the email, so deleting it and signing up again gives the same id
  // and the budget saved on a person's devices is still theirs.
  async byEmail(email) {
    const m = this.one('SELECT id FROM members WHERE email = ?', email);
    return m ? { id: m.id, isNew: false } : { id: (await this.keyed('account:' + email)).slice(0, 22), isNew: true };
  }
  async signIn(id, extra = {}) {
    const now = Date.now(); const token = random(); const hash = await sha(token);
    this.sql.exec('INSERT INTO sessions (hash, account, exp) VALUES (?, ?, ?)', hash, id, now + SESSION_TTL);
    return json({ token, exp: now + SESSION_TTL, ...this.profile(id), ...extra });
  }
  profile(id) {
    const m = this.one('SELECT email FROM members WHERE id = ?', id);
    return { account: { id, email: (m && m.email) || null }, passkeys: this.one('SELECT COUNT(*) AS n FROM passkeys WHERE account = ?', id).n };
  }
  async session(token) {
    if (!TOKEN.test(token || '')) return null;
    const hash = await sha(token); const now = Date.now();
    const s = this.one('SELECT s.account, s.exp, a.email FROM sessions s JOIN members a ON a.id = s.account WHERE s.hash = ? AND s.exp > ?', hash, now);
    if (!s) return null;
    if (s.exp < now + SESSION_TTL - DAY) { s.exp = now + SESSION_TTL; this.sql.exec('UPDATE sessions SET exp = ? WHERE hash = ?', s.exp, hash); }
    return { hash, ...s };
  }

  async fetch(req) {
    const url = new URL(req.url); const path = url.pathname;
    this.purge(Date.now());
    // App versions before passkeys ask /config. Their sign-in screen no longer works, so let them open.
    if (path === '/config') return json({ required: false, methods: {} });
    if (path === '/methods') return json({ required: authOn(this.env), methods: { passkey: allows(this.env, 'passkey'), email: await this.emailOn() } });
    if (path === '/status') return json({ email: await this.emailStatus() });
    const s = await this.session(req.headers.get('X-Qist-Session'));
    if (path === '/check') return new Response(null, { status: s ? 204 : 401 });
    if (path === '/me' && req.method === 'GET') return s ? json({ ...this.profile(s.account), exp: s.exp }) : fail(401, 'signin', 'Please sign in again.');
    if (req.method !== 'POST') return fail(404, 'notfound', 'not found');
    const body = (await req.json().catch(() => null)) || {};
    const ip = req.headers.get('X-Client-IP') || '';
    if (path === '/email/start') return this.emailStart(body, ip);
    if (path === '/email/verify') return this.emailVerify(body, s);
    if (path === '/passkey/challenge') return this.challenge(ip);
    if (path === '/passkey/register') return this.passkeyRegister(body, s);
    if (path === '/passkey/login') return this.passkeyLogin(body);
    if (path === '/signout') { if (s) this.sql.exec('DELETE FROM sessions WHERE hash = ?', s.hash); return json({ ok: true }); }
    if (!s) return fail(401, 'signin', 'Please sign in again.');
    if (path === '/signout-all') { this.sql.exec('DELETE FROM sessions WHERE account = ?', s.account); return json({ ok: true }); }
    if (path === '/passkey/wrap') {
      const w = String(body.wrapped || '');
      if (!/^[A-Za-z0-9_.-]{20,1000}$/.test(w)) return fail(400, 'wrap', 'bad request');
      const n = this.sql.exec('UPDATE passkeys SET wrapped = ? WHERE id = ? AND account = ? RETURNING id', w, String(body.id || ''), s.account).toArray().length;
      return n ? json({ ok: true }) : fail(404, 'passkey', "That passkey isn't part of this account.");
    }
    if (path === '/delete') {
      this.sql.exec('DELETE FROM passkeys WHERE account = ?', s.account);
      this.sql.exec('DELETE FROM sessions WHERE account = ?', s.account);
      if (s.email) this.sql.exec('DELETE FROM codes WHERE email = ?', s.email);
      this.sql.exec('DELETE FROM members WHERE id = ?', s.account);
      return json({ ok: true });
    }
    return fail(404, 'notfound', 'not found');
  }

  // ---------- Passkeys ----------
  async challenge(ip) {
    const now = Date.now(); const from = 'pk:' + await this.keyed(ip);
    if (this.hits(from, now - HOUR) >= CHALLENGES_IP_HOUR) return fail(429, 'limit', 'Too many tries. Try again in an hour.');
    this.sql.exec('INSERT INTO hits (k, at) VALUES (?, ?)', from, now);
    const c = random();
    this.sql.exec('INSERT INTO challenges (c, exp) VALUES (?, ?)', c, now + CHALLENGE_TTL);
    return json({ challenge: c });
  }
  // Each challenge works once, so a captured answer can't be replayed.
  spend(c) { return !!this.one('DELETE FROM challenges WHERE c = ? AND exp > ? RETURNING c', String(c || ''), Date.now()); }

  // Signed in already: adds a passkey to that account. Otherwise this is a new account.
  async passkeyRegister(body, s) {
    const bad = () => fail(400, 'passkey', "That didn't work. Try again.");
    const client = checkClient(body.clientData, 'webauthn.create', this.apps);
    if (!client || !this.spend(client.challenge)) return bad();
    const id = String(body.id || ''); const alg = Number(body.alg); const spki = String(body.publicKey || '');
    if (!/^[A-Za-z0-9_-]{16,1400}$/.test(id) || spki.length > 2000) return bad();
    try { await importKey(alg, spki); } catch (e) { return bad(); }
    if (this.one('SELECT id FROM passkeys WHERE id = ?', id)) return bad();
    const account = s ? s.account : random(16); const now = Date.now();
    if (s && this.one('SELECT COUNT(*) AS n FROM passkeys WHERE account = ?', account).n >= MAX_PASSKEYS) return fail(400, 'passkey', 'This account already has the most passkeys allowed.');
    if (!s) this.sql.exec('INSERT INTO members (id, email, created) VALUES (?, NULL, ?)', account, now);
    this.sql.exec('INSERT INTO passkeys (id, account, alg, spki, created) VALUES (?, ?, ?, ?, ?)', id, account, alg, spki, now);
    return s ? json(this.profile(account)) : this.signIn(account, { isNew: true });
  }
  async passkeyLogin(body) {
    const client = checkClient(body.clientData, 'webauthn.get', this.apps);
    if (!client || !this.spend(client.challenge)) return fail(400, 'passkey', "That didn't work. Try again.");
    const k = this.one('SELECT id, account, alg, spki, wrapped FROM passkeys WHERE id = ?', String(body.id || ''));
    if (!k) return fail(404, 'unknown', "That passkey isn't linked to a Qist budget any more.");
    if (!(await checkAssertion(k, body, client))) return fail(400, 'passkey', "That didn't work. Try again.");
    return this.signIn(k.account, { wrapped: k.wrapped || null });
  }

  // ---------- Email codes ----------
  // Brevo accepts mail from an unknown sender and then quietly drops it, so ask about the sender too.
  // Says only what is wrong, never the key or address. Remembered for ten minutes, or one if broken.
  async emailStatus() {
    const now = Date.now(); const c = this.mail;
    if (c && now - c.at < (c.is === 'ok' ? 10 * MIN : MIN)) return c.is;
    const is = await this.askBrevo();
    this.mail = { at: now, is };
    return is;
  }
  async askBrevo() {
    if (!this.env.BREVO_API_KEY || !this.env.MAIL_FROM) return 'keys missing';
    try {
      const res = await fetch('https://api.brevo.com/v3/senders', { headers: { 'api-key': this.env.BREVO_API_KEY, Accept: 'application/json' } });
      if (res.status === 401 || res.status === 403) return 'Brevo rejects the API key';
      if (!res.ok) return `unexpected answer: ${res.status}`;
      const from = ((await res.json()).senders || []).find((x) => String(x.email).toLowerCase() === this.env.MAIL_FROM.toLowerCase());
      return from ? (from.active ? 'ok' : 'the MAIL_FROM sender is not verified in Brevo') : 'MAIL_FROM is not a sender in Brevo';
    } catch (e) { return 'could not reach Brevo'; }
  }
  async emailOn() { return allows(this.env, 'email') && (await this.emailStatus()) === 'ok'; }
  async emailStart(body, ip) {
    if (!(await this.emailOn())) return fail(404, 'off', "Emailed codes aren't available right now.");
    const email = cleanEmail(body.email);
    if (!email) return fail(400, 'email', "That email address doesn't look right. Check it and try again.");
    const who = 'to:' + await this.keyed(email); const from = 'ip:' + await this.keyed(ip);
    const now = Date.now();
    if (this.hits(who, now - RESEND_WAIT)) return fail(429, 'wait', 'A code was just sent. Wait a minute before asking for another.');
    if (this.hits(who, now - HOUR) >= PER_ADDRESS_HOUR || this.hits(from, now - HOUR) >= PER_IP_HOUR) return fail(429, 'limit', 'Too many codes requested. Try again in an hour.');
    if (this.hits('all', now - DAY) >= PER_DAY_TOTAL) return fail(429, 'limit', "We can't send more codes today. Try again tomorrow, or use your passkey.");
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
          textContent: `Your Qist Budget code is ${code}\n\nType it in the app to finish. It works for 10 minutes, once.\n\nNever share this code. If you didn't ask for it, ignore this email: nobody can get in without it.`,
          htmlContent: `<div style="font-family:Arial,sans-serif;max-width:440px;margin:auto;padding:24px;color:#0d1714"><p style="font-size:18px;font-weight:bold;color:#0f766e;margin:0 0 20px">Qist Budget</p><p style="margin:0 0 8px">Your code is</p><p style="font-size:34px;font-weight:bold;letter-spacing:6px;margin:0 0 20px">${code}</p><p style="margin:0 0 12px">Type it in the app to finish. It works for 10 minutes, once.</p><p style="color:#57655f;font-size:14px;margin:0">Never share this code. If you didn't ask for it, ignore this email: nobody can get in without it.</p></div>`
        })
      });
      if (!res.ok) console.error('brevo', res.status, (await res.text()).slice(0, 300));
      return res.ok;
    } catch (e) { console.error('brevo', e && e.message); return false; }
  }
  // With link: true, adds the email to the account that is signed in instead of signing in with it.
  async emailVerify(body, s) {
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
    const { id: account, isNew } = await this.byEmail(row.email);
    if (body.link) {
      if (!s) return fail(401, 'signin', 'Please sign in again.');
      if (!isNew && account !== s.account) return fail(409, 'taken', 'That email is already used by another Qist account.');
      this.sql.exec('UPDATE members SET email = ? WHERE id = ?', row.email, s.account);
      return json(this.profile(s.account));
    }
    if (isNew) this.sql.exec('INSERT INTO members (id, email, created) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', account, row.email, Date.now());
    return this.signIn(account, { isNew });
  }
}
