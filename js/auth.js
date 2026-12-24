// Setting up, unlocking and getting back into Qist.
//
// Main way in: a passkey (Face ID, fingerprint or device PIN). Fallbacks: an emailed code, and the
// recovery code. The recovery code is the sync code: it is what encrypts the online backup.
//
// New people start straight away, as guests. Once they have saved something real, join() asks them to
// sign up to carry on, and what they entered becomes their account's budget.
//
// Budgets stay on the device. The first account set up here takes over the budget already saved in
// this browser; any other account gets its own separate one.
import { $, esc, download } from './utils.js';
import { icon } from './icons.js';
import * as Sync from './sync.js';
import * as Passkey from './passkey.js';

const { DEFAULT_URL } = Sync;
const RELOCK_AFTER = 5 * 60e3; // away from the app this long: ask for the passkey again
const LS = {
  get: (k) => { try { return JSON.parse(localStorage.getItem('amanah-auth-' + k)); } catch (e) { return null; } },
  set: (k, v) => { try { if (v === null) localStorage.removeItem('amanah-auth-' + k); else localStorage.setItem('amanah-auth-' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
};
// amanah-auth-session  { token, account: { id, email }, exp }
// amanah-auth-gate     last known { required, methods } from the server
// amanah-auth-owner    { id, email } of the account that owns the original budget on this device
// amanah-auth-known    account ids that already have a budget on this device
// amanah-auth-pending  { request, email, exp } while an emailed code is on its way
// Per account (these end in its scope):
// amanah-auth-pass     { id } of the passkey that unlocks it here
// amanah-auth-todo     { act: 'create' | 'join', code, url } backup still to be started or fetched
// amanah-auth-wrapped  the recovery code its passkey can already open

export const account = () => LS.get('session')?.account || null;
// Using the app without an account, on a device no account has claimed, while the server asks for one.
export const guest = () => !account() && !LS.get('owner') && LS.get('gate')?.required === true;
// An account already owns the budget on this device.
export const claimed = () => !!LS.get('owner');
// An emailed code is still waiting to be typed in.
export const midway = () => (LS.get('pending')?.exp || 0) > Date.now();
const headersFor = (url) => { const s = LS.get('session'); return s && url === DEFAULT_URL ? { 'X-Qist-Session': s.token } : {}; };
Sync.setHeaders(headersFor);

// '' for the original budget on this device, '-<account id>' for any other account's.
const scopeOf = (id) => { const o = LS.get('owner'); return id && o && o.id !== id ? '-' + id : ''; };
export const scope = () => scopeOf(account()?.id);

const mask = (e) => (e ? e.replace(/^(.{1,2})[^@]*/, '$1•••') : null);
const cancelled = (e) => e && (e.name === 'NotAllowedError' || e.name === 'AbortError');

async function call(path, body) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  let res;
  try {
    res = await fetch(DEFAULT_URL + '/v1/auth' + path, {
      method: body ? 'POST' : 'GET', signal: ctl.signal, cache: 'no-store', headers: { ...headersFor(DEFAULT_URL), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) { throw Object.assign(new Error("Can't connect. Check your internet and try again."), { offline: true }); } finally { clearTimeout(t); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: res.status, code: data.code });
  return data;
}

// iPhones only show the passkey sheet straight after a tap, so the server's challenge is fetched ahead.
let ahead = null;
function prefetch() { const p = call('/passkey/challenge', {}).then((r) => r.challenge); p.catch(() => {}); ahead = { p, at: Date.now() }; }
async function challenge() {
  if (!ahead || Date.now() - ahead.at > 4 * 60e3) prefetch();
  const { p } = ahead; ahead = null;
  return p;
}

// ---------- The cover shown over the app ----------
const root = () => $('#gate');
function show(inner) {
  const g = root(); g.hidden = false;
  document.body.classList.add('locked');
  for (const el of document.body.children) if (el !== g && el.tagName !== 'SCRIPT') el.inert = true;
  g.innerHTML = `<div class="gate-top"><img src="icons/icon.svg" alt="" width="32" height="32"><span>Qist <small>Budget</small></span></div><section class="gate"><div class="gate-card">${inner}</div></section>`;
  g.scrollTop = 0;
}
const wait = (text) => show(`<p class="gate-wait" role="status">${esc(text)}</p>`);
export function open() {
  const g = root(); g.hidden = true; g.innerHTML = '';
  document.body.classList.remove('locked');
  for (const el of document.body.children) el.inert = false;
}
const problemBox = (msg = '') => `<div class="notice" id="g-err" role="alert" ${msg ? '' : 'hidden'}>${esc(msg)}</div>`;
const problem = (msg) => { const el = $('#g-err'); if (el) { el.textContent = msg; el.hidden = !msg; } };
const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
// Runs a button's work once at a time, with a busy label, and shows what went wrong.
function act(id, label, fn, explain = (e) => e.message) {
  const btn = $('#' + id); if (!btn) return;
  btn.onclick = async () => {
    if (btn.disabled) return;
    const was = btn.innerHTML; btn.disabled = true; btn.textContent = label; problem('');
    try { await fn(); } catch (e) { btn.disabled = false; btn.innerHTML = was; prefetch(); problem(explain(e)); }
  };
}
const passkeyProblem = (e) => (cancelled(e) ? "Your device didn't finish that. Try again, and check that a screen lock is switched on in its settings." : e.message);

// ---------- Opening the app ----------
// Resolves once the person may go in. The cover stays up until open() is called.
export async function gate() {
  window.addEventListener('storage', (e) => { if (e.key === 'amanah-auth-session') location.reload(); }); // changed in another tab
  const s = LS.get('session');
  if (s && s.exp > Date.now()) {
    recheck();
    if (LS.get('pass' + scope())) await lockScreen();
    return;
  }
  LS.set('session', null);
  if (!LS.get('owner')) return; // new here: start as a guest
  wait('Connecting…');
  for (;;) {
    const server = await serverState();
    if (server.required === false) return;
    if (server.required) { await welcome(server.methods); return; }
    await offlineScreen();
  }
}

// Asks a guest to sign up or log in, over the running app. Resolves to true once they have.
//   saved: they have entered something, so a restored backup must not replace it without asking
//   view: 'login' opens on getting an existing budget back
//   asked: the person tapped a button to get here, so they can always go back
export async function join({ saved = false, view = '', asked = false } = {}) {
  const running = root().hidden; // already in the app: use what's known, so the cover doesn't turn up late
  if (!running) wait('Connecting…');
  const server = running ? LS.get('gate') || {} : await serverState();
  if (!server.required || server.offline) { open(); return false; } // offline: leave them to it, and ask another time
  await welcome(server.methods, { saved, view, asked });
  await finishRestore();
  open();
  return !!account();
}
// Learns in the background whether sign-up is on. Resolves to true if that changed who counts as a guest.
export async function refresh() { const was = guest(); const p = serverState(); checked = Promise.race([p, new Promise((r) => setTimeout(r, 2000))]); await p; return guest() !== was; }
export let checked = Promise.resolve(); // settles once that's known, or after 2 seconds

async function serverState() {
  try { const c = await call('/methods'); LS.set('gate', c); return c; }
  catch (e) { if (e.offline) return { ...LS.get('gate'), offline: true }; return LS.get('gate') || (e.status === 401 || e.status === 404 ? { required: false } : {}); } // 401/404: a sync server without accounts
}
// Runs in the background so opening the app never waits for the network.
async function recheck() {
  try { const r = await call('/me'); LS.set('session', { ...LS.get('session'), ...r }); }
  catch (e) { if (e.status === 401 && e.code === 'signin') expired(); }
}
export function expired() { if (LS.get('session')) { LS.set('session', null); location.reload(); } }

// ---------- Unlocking on a device that is already set up ----------
let locked = false;
function lockScreen() {
  locked = true;
  const pass = LS.get('pass' + scope()); const code = Sync.stored(scope())?.code; const email = account()?.email;
  let name = ''; try { name = localStorage.getItem('amanah-name' + scope()) || ''; } catch (e) { /* ignore */ }
  return new Promise((resolve) => {
    const done = () => { locked = false; resolve(); };
    const main = (msg) => {
      show(`<h1>${name ? `Welcome back, ${esc(name)}` : 'Welcome back'}</h1><p>Use Face ID, your fingerprint or your device PIN.</p>${problemBox(msg)}
        <button class="btn block" id="g-unlock">${icon('lock', 18)} Unlock</button>
        <div class="gate-alt">${code ? '<button class="link-btn" id="g-code">Use recovery code</button>' : ''}${email ? '<button class="link-btn" id="g-mail">Email me a code</button>' : ''}</div>`);
      act('g-unlock', 'Unlocking…', async () => { await Passkey.use(Passkey.localChallenge(), pass.id); done(); }, passkeyProblem);
      on('g-code', async () => { if (await askCode((c) => { if (Sync.normCode(c) !== Sync.normCode(code)) throw new Error("That isn't this budget's recovery code."); })) done(); else main(); });
      on('g-mail', async () => {
        const s = await emailFlow({ email });
        if (!s) return main();
        if (s.account.id !== account().id) return main('That email belongs to a different budget.');
        LS.set('session', s); done();
      });
    };
    main();
    // If sign-in has been switched off on the server, never leave anyone stuck here.
    call('/methods').then((c) => { LS.set('gate', c); if (c.required === false && locked) done(); }).catch(() => {});
  });
}
// Locks again after a while away. The app stays as it was underneath, so nothing being typed is lost.
export function watch() {
  let left = 0;
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') { left = Date.now(); return; }
    if (left && Date.now() - left > RELOCK_AFTER) await lock();
  });
}
export async function lock() { if (locked || !LS.get('pass' + scope())) return; await lockScreen(); open(); }

// ---------- First time on this device, or signed out ----------
const offlineScreen = () => new Promise((resolve) => {
  show(`<h1>Connect to set up</h1><p>Qist Budget needs the internet once to set up. After that it works offline.</p><button class="btn block" id="g-retry">Try again</button>`);
  const go = () => { window.removeEventListener('online', go); wait('Connecting…'); resolve(); };
  on('g-retry', go); window.addEventListener('online', go);
});

function welcome(methods, { saved = false, view = '', asked = false } = {}) {
  return new Promise((resolve) => {
    const can = Passkey.supported(); const owner = LS.get('owner'); const returning = !!owner;
    const links = '<p class="gate-links"><a href="about.html">About</a><a href="privacy.html">Privacy</a><a href="terms.html">Terms</a></p>';

    function start(msg = '') {
      if (can) prefetch();
      if (returning) {
        show(`<h1>Welcome back</h1><p>Sign in to open your budget on this device.</p>${problemBox(msg)}
          ${can ? `<button class="btn block" id="g-use">${icon('lock', 18)} Sign in with your passkey</button>` : ''}
          <div class="gate-alt">${methods.email ? '<button class="link-btn" id="g-mail">Email me a code</button>' : ''}<button class="link-btn" id="g-code">Use recovery code</button>${can ? '<button class="link-btn" id="g-other">Start a separate budget</button>' : ''}</div>${links}`);
      } else {
        const stuck = !can && !methods.email;
        show(`<h1>${saved ? 'Sign up to carry on' : 'Give every dollar its fair share'}</h1>
          <p>${stuck ? "This browser can't use Face ID, a fingerprint or a device PIN. Open Qist in an up-to-date Safari or Chrome to set it up." : `${saved ? "What you've entered is saved and stays with you. " : ''}Use Face ID, your fingerprint or your device PIN. There's no password to remember, and an encrypted backup brings your budget back if you lose your device.`}</p>${problemBox(msg)}
          ${can ? `<button class="btn block" id="g-new">${icon('lock', 18)} Sign up</button>` : ''}
          <div class="stack">${stuck ? '' : '<span></span><button class="btn block ghost" id="g-back">Log in</button>'}</div>
          <div class="gate-alt">${methods.email ? '<button class="link-btn" id="g-mail">Use an emailed code instead</button>' : ''}${asked || (saved && (msg || stuck)) ? '<button class="link-btn" id="g-later">Not now</button>' : ''}</div>${links}`);
      }
      act('g-new', 'Follow your device…', () => signUp(), (e) => { setTimeout(() => start(passkeyProblem(e))); return ''; });
      act('g-use', 'Follow your device…', signIn, passkeyProblem);
      on('g-back', back); on('g-later', resolve);
      on('g-mail', async () => { const s = await emailFlow(); if (s) await landed(s); else start(); });
      on('g-code', byCode);
      on('g-other', async () => { if (await confirmSeparate()) { prefetch(); separate(); } else start(); });
    }
    function separate() {
      show(`<h1>Start a separate budget</h1><p>This makes a new passkey for the new budget.</p>${problemBox()}<button class="btn block" id="g-new">${icon('lock', 18)} Set up a new budget</button><div class="gate-alt"><button class="link-btn" id="g-home">Go back</button></div>`);
      act('g-new', 'Follow your device…', () => signUp(), passkeyProblem); on('g-home', () => start());
    }
    function back() {
      if (can) prefetch();
      show(`<h1>Log in</h1><p>Your passkey works here if this device uses the same Apple, Google or password manager account as before.</p>${problemBox()}
        ${can ? `<button class="btn block" id="g-use">${icon('lock', 18)} Use my passkey</button>` : ''}
        <div class="stack"><span></span><button class="btn block ghost" id="g-code">Use my recovery code</button>${methods.email ? '<button class="btn block ghost" id="g-mail">Email me a code</button>' : ''}</div>
        <div class="gate-alt"><button class="link-btn" id="g-home">Go back</button></div>`);
      act('g-use', 'Follow your device…', signIn, (e) => (cancelled(e) ? 'No Qist passkey was used. If this device has none, use your recovery code.' : e.message));
      on('g-home', () => (view === 'login' ? resolve() : start())); on('g-code', byCode);
      on('g-mail', async () => { const s = await emailFlow(); if (s) await landed(s); else back(); });
    }

    // Brand new passkey, and so a new account. With a code, it opens the budget that code belongs to.
    async function signUp(code) {
      const pass = await Passkey.create(await challenge());
      const s = await call('/passkey/register', pass.proof);
      if (code) { LS.set('session', s); return restore(s, pass, { code, url: DEFAULT_URL }); }
      accept(s, pass);
      await startBackup(pass); resolve();
    }
    async function signIn() {
      const pass = await Passkey.use(await challenge());
      const s = await call('/passkey/login', pass.proof);
      if ((LS.get('known') || []).includes(s.account.id)) { accept(s, pass); return resolve(); }
      let kept = null;
      if (s.wrapped && pass.secret) try { kept = await Passkey.unwrap(pass.secret, s.wrapped); } catch (e) { /* ask for the code instead */ }
      if (kept) return restore(s, pass, kept);
      await landed(s, pass);
    }
    // Signed in, but the backup needs the recovery code (or there is none yet).
    async function landed(s, pass) {
      if ((LS.get('known') || []).includes(s.account.id)) { accept(s, pass); return resolve(); }
      if (s.isNew) {
        if (owner && !(await confirmSeparate())) return start();
        accept(s, pass); await startBackup(pass); return resolve();
      }
      const got = await askCode((c) => probe(s, { code: c, url: DEFAULT_URL }), "You're signed in. Your backup is encrypted, so enter your recovery code to open it.", 'Start a new budget instead');
      if (got) return restore(s, pass, { code: got, url: DEFAULT_URL }, true);
      if (owner && !(await confirmSeparate())) return start();
      accept(s, pass); await startBackup(pass); resolve();
    }
    async function byCode() {
      const code = await askCode();
      if (!code) return start();
      // The code of the budget already on this device opens it, even offline.
      if (owner && Sync.normCode(Sync.stored('')?.code || '') === Sync.normCode(code)) return resolve();
      if (!can) { if (!methods.email) return start("This browser can't use a passkey. Open Qist in an up-to-date Safari or Chrome."); const s = await emailFlow(); return s ? restore(s, null, { code, url: DEFAULT_URL }) : start(); }
      prefetch();
      show(`<h1>Set up this device</h1><p>Next time, open Qist with Face ID, your fingerprint or your device PIN.</p>${problemBox()}<button class="btn block" id="g-new">${icon('lock', 18)} Continue</button><div class="gate-alt"><button class="link-btn" id="g-home">Go back</button></div>`);
      act('g-new', 'Follow your device…', () => signUp(code), passkeyProblem); on('g-home', () => start());
    }
    // Checks the backup can be opened before anything on this device is touched.
    async function restore(s, pass, kept, checked) {
      wait('Finding your backup…');
      for (;;) {
        try { if (!checked) await probe(s, kept); break; }
        catch (e) {
          const got = await askCode((c) => probe(s, { code: c, url: DEFAULT_URL }), e.offline ? e.message : "We couldn't open a backup with that. Check your recovery code.", 'Start a new budget instead');
          if (!got) { if (owner && !(await confirmSeparate())) { LS.set('session', null); return start(); } accept(s, pass); await startBackup(pass); return resolve(); }
          kept = { code: got, url: DEFAULT_URL }; break;
        }
      }
      if (saved && !(await confirmReplace())) { LS.set('session', null); return start(); }
      accept(s, pass);
      LS.set('todo' + scope(), { act: 'join', ...kept });
      await keepCode(pass, kept);
      resolve();
    }
    if (view === 'login') back(); else start();
    const p = LS.get('pending'); // reading the email can make a phone close the app, so pick up where it stopped
    if (p && p.exp > Date.now() && methods.email) emailFlow({ resume: p }).then((s) => (s ? landed(s) : start()));
  });
}

// ---------- Shared steps ----------
function accept(s, pass) {
  const { wrapped, isNew, ...session } = s; LS.set('session', session); LS.set('pending', null);
  const a = s.account;
  if (!LS.get('owner')) LS.set('owner', { id: a.id, email: mask(a.email) });
  const known = LS.get('known') || []; if (!known.includes(a.id)) LS.set('known', [...known, a.id]);
  if (pass) LS.set('pass' + scope(), { id: pass.id });
}
async function probe(s, kept) {
  const was = LS.get('session'); LS.set('session', s);
  try { await Sync.check(kept.url, kept.code); } catch (e) { LS.set('session', was); throw e; }
}
// Starts the encrypted backup, or keeps the one already running here, and shows its recovery code.
async function startBackup(pass) {
  const now = Sync.stored(scope()); const kept = now ? { code: now.code, url: now.url } : { code: Sync.newCode(), url: DEFAULT_URL };
  if (!now) LS.set('todo' + scope(), { act: 'create', ...kept });
  await keepCode(pass, kept);
  await showCode(kept.code);
}
// Leaves a locked copy of the recovery code with the passkey, so a new device won't need it typed.
async function keepCode(pass, kept) {
  if (!pass) return;
  const save = async (secret) => { await call('/passkey/wrap', { id: pass.id, wrapped: await Passkey.wrap(secret, kept) }); LS.set('wrapped' + scope(), kept.code); };
  if (pass.secret) { try { await save(pass.secret); } catch (e) { /* Settings offers it again */ } return; }
  await new Promise((resolve) => {
    show(`<h1>Link your backup</h1><p>Confirm once more, so this passkey can bring your budget back on a new device.</p>${problemBox()}<button class="btn block" id="g-link">Continue</button><div class="gate-alt"><button class="link-btn" id="g-skip">Skip, I'll use my recovery code</button></div>`);
    act('g-link', 'Follow your device…', async () => {
      const r = await Passkey.use(Passkey.localChallenge(), pass.id);
      if (!r.secret) throw new Error("This passkey can't bring back a backup. Skip this, and keep your recovery code safe.");
      await save(r.secret); resolve();
    }, passkeyProblem);
    on('g-skip', resolve);
  });
}
function showCode(code) {
  return new Promise((resolve) => {
    show(`<h1>Save your recovery code</h1><p>If you lose your device and your passkey, only this code can bring your budget back. We don't have a copy.</p>
      <div class="gate-codebox">${esc(code)}</div>${problemBox()}
      <div class="row wrap"><button class="btn sm ghost" id="g-copy">${icon('copy', 16)} Copy</button><button class="btn sm ghost" id="g-file">${icon('save', 16)} Save as a file</button></div>
      <button class="btn block gate-gap" id="g-saved">I've saved it</button><p class="hint">You can see it again in Settings.</p>`);
    on('g-copy', () => navigator.clipboard?.writeText(code).then(() => { $('#g-copy').textContent = 'Copied'; }).catch(() => problem("Copying isn't available here. Write it down.")));
    on('g-file', () => download('qist-recovery-code.txt', `Qist Budget recovery code\n\n${code}\n\nKeep this private. Anyone with it can open your budget backup.\nTo use it: open Qist on a new device, tap "Log in", then "Use my recovery code".\n`, 'text/plain'));
    on('g-saved', resolve);
  });
}
// Resolves to the code, or null if the person goes back. test() may throw with the reason it's wrong.
function askCode(test, text = 'It has 25 letters and numbers.', backLabel = 'Go back') {
  return new Promise((resolve) => {
    show(`<h1>Enter your recovery code</h1><p>${esc(text)}</p>${problemBox()}<form id="g-form" novalidate><label class="field"><span>Recovery code</span><input id="g-in" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40"></label><button class="btn block" id="g-go">Continue</button></form>
      <div class="gate-alt"><button type="button" class="link-btn" id="g-home">${esc(backLabel)}</button></div>`);
    $('#g-in').focus(); on('g-home', () => resolve(null));
    $('#g-go').type = 'button';
    act('g-go', 'Checking…', async () => {
      const c = $('#g-in').value; if (Sync.normCode(c).length !== 25) throw new Error('The recovery code has 25 letters and numbers.');
      if (test) await test(c); resolve(Sync.fmtCode(c));
    });
    $('#g-form').onsubmit = (e) => { e.preventDefault(); $('#g-go').click(); };
  });
}
const ask = (html, yes, no) => new Promise((resolve) => { show(html); on(yes, () => resolve(true)); on(no, () => resolve(false)); });
// A second person on this device must not see the first one's budget, and nobody should think theirs is gone.
function confirmSeparate() {
  const o = LS.get('owner');
  return ask(`<h1>Start a separate budget?</h1><p>This device already has a budget${o?.email ? ` for <b>${esc(o.email)}</b>` : ''}. It stays saved, and you'd start with an empty one.</p>
    <div class="stack"><button class="btn block" id="g-no">Go back</button><button class="btn block ghost" id="g-yes">Start a separate budget</button></div>`, 'g-yes', 'g-no');
}
const confirmReplace = () => ask(`<h1>Replace what's on this device?</h1><p>You've already entered a budget here. Your backup would replace it, and that can't be undone.</p>
  <div class="stack"><button class="btn block" id="g-no">Go back</button><button class="btn block danger" id="g-yes">Replace it with my backup</button></div>`, 'g-yes', 'g-no');

// ---------- Emailed codes ----------
// Resolves to the server's answer, or null if the person goes back.
function emailFlow({ email = '', resume = null, link = false } = {}) {
  return new Promise((resolve) => {
    const quit = () => { LS.set('pending', null); resolve(null); };
    const send = async (to) => { const p = { ...await call('/email/start', { email: to }) }; if (!link) LS.set('pending', p); codeStep(p); };
    function addressStep() {
      show(`<h1>${link ? 'Add a fallback email' : 'Use your email'}</h1><p>${link ? "If you can't use your passkey, we'll email a code to this address." : "We'll send you a 6-digit code."}</p>${problemBox()}
        <form id="g-form" novalidate><label class="field"><span>Email</span><input id="g-email" type="email" autocomplete="email" autocapitalize="off" spellcheck="false" value="${esc(email)}"></label><button type="button" class="btn block" id="g-send">Email me a code</button></form>
        <div class="gate-alt"><button class="link-btn" id="g-home">Go back</button></div>`);
      act('g-send', 'Sending…', async () => { const to = $('#g-email').value.trim(); if (!/^\S+@\S+\.\S+$/.test(to)) throw new Error('Enter your email address.'); await send(to); });
      $('#g-form').onsubmit = (e) => { e.preventDefault(); $('#g-send').click(); }; on('g-home', quit);
    }
    function codeStep(p, msg = '') {
      show(`<h1>Check your email</h1><p>We sent a 6-digit code to <b>${esc(p.email)}</b>. It works for 10 minutes. If you can't see it, look in spam.</p>${problemBox(msg)}
        <form id="g-form" novalidate><label class="field"><span>Code</span><input id="g-digits" class="gate-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7"></label><button type="button" class="btn block" id="g-check">Continue</button></form>
        <div class="gate-alt"><button class="link-btn" id="g-again">Send a new code</button><button class="link-btn" id="g-home">Go back</button></div>`);
      const input = $('#g-digits'); input.focus();
      act('g-check', 'Checking…', async () => {
        const code = input.value.replace(/\D/g, ''); if (code.length !== 6) throw new Error('Enter the 6 digits from the email.');
        try { const s = await call('/email/verify', { request: p.request, code, link }); LS.set('pending', null); resolve(s); } catch (e) { input.select(); throw e; }
      });
      input.oninput = () => { if (input.value.replace(/\D/g, '').length === 6) $('#g-check').click(); };
      $('#g-form').onsubmit = (e) => { e.preventDefault(); $('#g-check').click(); };
      on('g-home', quit);
      on('g-again', async () => { try { const n = await call('/email/start', { email: p.email }); if (!link) LS.set('pending', n); codeStep(n, 'A new code is on its way.'); } catch (e) { problem(e.message); } });
    }
    if (resume) codeStep(resume); else addressStep();
  });
}

// ---------- After the app has loaded ----------
// Fetches a backup being restored before the app opens. Asks again rather than showing an empty budget.
export async function finishRestore() {
  const k = 'todo' + scope(); const t = LS.get(k); if (!t || t.act !== 'join') return;
  for (;;) {
    wait('Getting your budget back…');
    try { await Sync.join(t.url, t.code); LS.set(k, null); return; }
    catch (e) { await new Promise((r) => { show(`<h1>Almost there</h1><p>${esc(e.message)}</p><button class="btn block" id="g-retry">Try again</button>`); on('g-retry', r); }); }
  }
}
// Starts a new backup in the background. If it can't connect, it is tried again on the next sync.
export async function continueBackup() {
  const k = 'todo' + scope(); const t = LS.get(k); if (!t || t.act !== 'create') return;
  if (!Sync.isOn()) await Sync.create(t.url, t.code).catch(() => {});
  if (Sync.isOn()) LS.set(k, null);
}

// ---------- Settings ----------
export function cardHtml() {
  const a = account();
  if (guest()) return `<div class="card">
    <div class="card-head"><h3>Your account</h3></div>
    <p style="margin-top:0">You haven't signed up yet, so your budget is only on this device.</p>
    <div class="row wrap"><button class="btn sm" data-act="auth-join">Sign up</button><button class="btn sm ghost" data-act="auth-login">Log in</button></div>
  </div>`;
  if (!a) return '';
  const pass = LS.get('pass' + scope()); const code = Sync.isOn() ? Sync.config().code : null; const mail = LS.get('gate')?.methods?.email;
  const waiting = LS.get('todo' + scope());
  const backup = !code ? (waiting ? 'Your backup starts when you next connect.' : 'Your online backup is off. Turn it on under Sync below, or a lost device means a lost budget.')
    : pass && LS.get('wrapped' + scope()) !== code ? "Your passkey can't bring back this backup yet. You'd need your recovery code." : '';
  return `<div class="card">
    <div class="card-head"><h3>Your account</h3></div>
    <p style="margin-top:0;overflow-wrap:anywhere">${pass ? 'Locked with your passkey.' : 'No passkey on this device yet.'} ${a.email ? `Fallback email: <b>${esc(a.email)}</b>` : 'No fallback email.'}</p>
    ${backup ? `<div class="notice">${backup}</div>` : ''}
    <div class="row wrap">${!pass && Passkey.supported() ? '<button class="btn sm" data-act="auth-add">Add a passkey</button>' : ''}${pass && backup && code ? '<button class="btn sm" data-act="auth-link">Link my passkey</button>' : ''}${pass ? '<button class="btn sm ghost" data-act="auth-lock">Lock now</button>' : ''}${mail && !a.email ? '<button class="btn sm ghost" data-act="auth-email">Add a fallback email</button>' : ''}<button class="btn sm ghost" data-act="auth-out">Sign out</button><button class="btn sm ghost" data-act="auth-out-all">Sign out everywhere</button><button class="btn sm danger" data-act="auth-delete">Delete account</button></div>
    <p class="hint">Qist locks when you close it or leave it for 5 minutes. Signing out keeps your budget saved on this device, and turns notifications off here.</p>
  </div>`;
}
export async function addPasskey() {
  const pass = await Passkey.create(await challenge());
  LS.set('session', { ...LS.get('session'), ...await call('/passkey/register', pass.proof) });
  LS.set('pass' + scope(), { id: pass.id });
  await linkBackup(pass);
}
export async function linkBackup(pass = { ...LS.get('pass' + scope()), secret: null }) {
  if (Sync.isOn()) await keepCode(pass, { code: Sync.config().code, url: Sync.config().url });
  open();
}
export const ready = prefetch;
export async function addEmail() {
  const r = await emailFlow({ link: true }); open();
  if (r) LS.set('session', { ...LS.get('session'), ...r });
  return !!r;
}
export async function signOut(all) {
  if (all) await call('/signout-all', {}); // must reach the server, or other devices stay signed in
  else await call('/signout', {}).catch(() => {});
  LS.set('session', null); location.reload();
}
export const deleteAccount = () => call('/delete', {});
// After the account is deleted and its budget erased from this device.
export function forget() {
  const a = account(); const sc = scope();
  try { localStorage.removeItem('amanah-name' + sc); } catch (e) { /* ignore */ }
  for (const k of ['pass', 'todo', 'wrapped']) LS.set(k + sc, null);
  if (LS.get('owner')?.id === a?.id) LS.set('owner', null);
  LS.set('known', (LS.get('known') || []).filter((id) => id !== a?.id));
  LS.set('session', null); location.reload();
}
