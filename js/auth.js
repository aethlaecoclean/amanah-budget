// Sign-up gate. Nothing in the app opens until someone has signed in with Google or an emailed code.
// After that the app works offline: the sign-in is kept on the device and re-checked when online.
//
// Budgets stay on the device. The first account to sign in here takes over the budget already saved
// in this browser; any other account gets its own separate, empty one.
import { $, esc } from './utils.js';
import { icon } from './icons.js';
import { DEFAULT_URL } from './sync.js';

const URL_ = DEFAULT_URL + '/v1/auth';
const LS = {
  get: (k) => { try { return JSON.parse(localStorage.getItem('amanah-auth-' + k)); } catch (e) { return null; } },
  set: (k, v) => { try { if (v === null) localStorage.removeItem('amanah-auth-' + k); else localStorage.setItem('amanah-auth-' + k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
};
// amanah-auth-session  { token, account: { id, email }, exp }
// amanah-auth-server   last known { required, methods }
// amanah-auth-owner    { id, email } of the account that owns the original budget on this device
// amanah-auth-known    account ids that already have a budget on this device
// amanah-auth-pending  { request, email, exp } while a code is on its way

export const account = () => LS.get('session')?.account || null;
export const headersFor = (url) => { const s = LS.get('session'); return s && url === DEFAULT_URL ? { 'X-Qist-Session': s.token } : {}; };

// '' for the original budget on this device, '-<account id>' for any other account's.
export function scope() {
  const a = account(); const o = LS.get('owner');
  return a && o && o.id !== a.id ? '-' + a.id : '';
}

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const mask = (e) => e.replace(/^(.{1,2})[^@]*/, '$1•••');

async function call(path, body, method = body ? 'POST' : 'GET') {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 15000);
  let res;
  try {
    res = await fetch(URL_ + path, {
      method, signal: ctl.signal, cache: 'no-store', headers: { ...headersFor(DEFAULT_URL), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) { throw Object.assign(new Error("Can't connect. Check your internet and try again."), { offline: true }); } finally { clearTimeout(t); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Try again.'), { status: res.status, code: data.code });
  return data;
}

// ---------- Gate ----------
// Resolves once the app may open. hasSavedBudget() says whether this browser already holds a budget.
export async function gate(hasSavedBudget) {
  window.addEventListener('storage', (e) => { if (e.key === 'amanah-auth-session') location.reload(); }); // signed in or out in another tab
  const back = new URLSearchParams(location.hash.slice(1)); let note = '';
  if (back.has('auth') || back.has('auth_error')) {
    history.replaceState(null, '', location.pathname + location.search);
    note = await finishGoogle(back);
  }
  const s = LS.get('session');
  if (s && s.exp > Date.now()) { recheck(); return enter(); }
  LS.set('session', null);

  view('<div class="loading">Connecting…</div>');
  for (;;) {
    const server = await serverState();
    if (server.required === false) return enter();
    if (server.required) break;
    // Offline and never told that sign-in is on: don't shut someone out of a budget they already have.
    if (!LS.get('owner') && await hasSavedBudget()) return enter();
    await offlineScreen();
  }
  await signInScreen(LS.get('server').methods, note);
  return enter();
}
function enter() { document.body.classList.remove('locked'); }

async function serverState() {
  try { const c = await call('/config'); LS.set('server', c); return c; }
  catch (e) {
    const last = LS.get('server');
    if (last) return last;
    return e.status === 401 || e.status === 404 ? { required: false } : {}; // a sync server from before accounts existed
  }
}

// Runs in the background so opening the app never waits for the network.
async function recheck() {
  try { const r = await call('/me'); LS.set('session', { ...LS.get('session'), ...r }); }
  catch (e) { if (e.status === 401 && e.code === 'signin') expired(); }
}
export function expired() { if (LS.get('session')) { LS.set('session', null); location.reload(); } }

// ---------- Google ----------
async function startGoogle() {
  const verifier = b64u(crypto.getRandomValues(new Uint8Array(32)));
  LS.set('verifier', verifier);
  const challenge = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const here = location.origin + location.pathname.replace(/index\.html$/, '');
  location.assign(`${URL_}/google/start?${new URLSearchParams({ challenge, return: here })}`);
}
async function finishGoogle(back) {
  const verifier = LS.get('verifier'); LS.set('verifier', null);
  const err = back.get('auth_error');
  if (err) return err === 'cancelled' ? 'Google sign-in was cancelled.' : "Google sign-in didn't work. Try again, or use your email.";
  if (!verifier) return 'That sign-in was started somewhere else. Try again here, or use your email.';
  try { await accept(await call('/google/finish', { grant: back.get('auth'), verifier })); return ''; }
  catch (e) { return e.message; }
}

// ---------- Screens ----------
function view(html) { $('#view').innerHTML = html; }
const frame = (inner) => `<section class="gate"><div class="gate-card">${inner}</div></section>`;
const GOOGLE_G = '<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';

const offlineScreen = () => new Promise((resolve) => {
  view(frame(`<h1>Connect to sign in</h1><p>Qist Budget needs the internet once to sign you in. After that it works offline.</p>
    <button class="btn block" id="g-retry">Try again</button>`));
  const go = () => { window.removeEventListener('online', go); view('<div class="loading">Connecting…</div>'); resolve(); };
  $('#g-retry').onclick = go; window.addEventListener('online', go);
});

function signInScreen(methods, note) {
  return new Promise((resolve) => {
    const done = async (s, name) => { if (await accept(s, name)) resolve(); else start(); };
    const busy = (btn, text) => { const was = btn.innerHTML; btn.disabled = true; btn.textContent = text; return () => { btn.disabled = false; btn.innerHTML = was; }; };
    const problem = (msg) => { const el = $('#g-err'); if (el) { el.textContent = msg; el.hidden = !msg; } };

    function start(msg = '') {
      view(frame(`<h1>Give every dollar its fair share</h1>
        <p>Sign up or sign in to open your budget.</p>
        <div class="notice" id="g-err" role="alert" ${msg ? '' : 'hidden'}>${esc(msg)}</div>
        ${methods.google ? `<button class="btn block ghost" id="g-google">${GOOGLE_G} Continue with Google</button>` : ''}
        ${methods.google && methods.email ? '<div class="gate-or"><span>or</span></div>' : ''}
        ${methods.email ? `<form id="g-form" novalidate>
          <label class="field"><span>Your name</span><input id="g-name" type="text" autocomplete="given-name" maxlength="60"></label>
          <label class="field"><span>Email</span><input id="g-email" type="email" autocomplete="email" autocapitalize="off" spellcheck="false" required></label>
          <button class="btn block" id="g-send">Email me a code</button></form>` : ''}
        <p class="hint">${icon('lock', 14)} We keep only your email. Your budget stays on this device unless you turn on encrypted sync.</p>
        <p class="gate-links"><a href="about.html">About</a><a href="privacy.html">Privacy</a><a href="terms.html">Terms</a></p>`));
      if (methods.google) $('#g-google').onclick = async (e) => { busy(e.currentTarget, 'Opening Google…'); try { await startGoogle(); } catch (x) { start('Google sign-in needs a secure (https) connection.'); } };
      if (methods.email) $('#g-form').onsubmit = async (e) => {
        e.preventDefault(); problem('');
        const email = $('#g-email').value.trim(); const name = $('#g-name').value.trim();
        if (!/^\S+@\S+\.\S+$/.test(email)) { problem('Enter your email address.'); return $('#g-email').focus(); }
        const free = busy($('#g-send'), 'Sending…');
        try { const p = { ...await call('/email/start', { email }), name }; LS.set('pending', p); codeStep(p); }
        catch (x) { free(); problem(x.message); }
      };
    }

    function codeStep(p, msg = '') {
      view(frame(`<h1>Check your email</h1>
        <p>We sent a 6-digit code to <b>${esc(p.email)}</b>. It works for 10 minutes. If you can't see it, look in spam.</p>
        <div class="notice" id="g-err" role="alert" ${msg ? '' : 'hidden'}>${esc(msg)}</div>
        <form id="g-form" novalidate>
          <label class="field"><span>Code</span><input id="g-code" class="gate-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7"></label>
          <button class="btn block" id="g-check">Open my budget</button></form>
        <div class="gate-alt"><button class="link-btn" id="g-again">Send a new code</button><button class="link-btn" id="g-other">Use a different email</button></div>`));
      const input = $('#g-code'); input.focus();
      let checking = false;
      const check = async () => {
        const code = input.value.replace(/\D/g, ''); if (checking) return;
        if (code.length !== 6) return problem('Enter the 6 digits from the email.');
        checking = true; problem(''); const free = busy($('#g-check'), 'Checking…');
        try {
          const s = await call('/email/verify', { request: p.request, code });
          await done(s, p.name);
        } catch (x) { checking = false; free(); problem(x.message); input.select(); }
      };
      input.oninput = () => { if (input.value.replace(/\D/g, '').length === 6) check(); };
      $('#g-form').onsubmit = (e) => { e.preventDefault(); check(); };
      $('#g-other').onclick = () => { LS.set('pending', null); start(); };
      $('#g-again').onclick = async () => {
        try { const n = { ...await call('/email/start', { email: p.email }), name: p.name }; LS.set('pending', n); codeStep(n, 'A new code is on its way. The old one still works until it expires.'); }
        catch (x) { problem(x.message); }
      };
    }

    // Reading the email can make a phone close the app, so pick up where it stopped.
    const p = LS.get('pending');
    if (p && p.exp > Date.now() && methods.email && !note) codeStep(p); else start(note);
  });
}

// ---------- Whose budget is on this device ----------
// Every way of signing in ends here. Resolves false if the person backs out to use another email.
async function accept(s, name) {
  if (!(await confirmNewBudget(s.account))) return false;
  LS.set('session', s); LS.set('pending', null); claim(s.account, name);
  return true;
}
function claim(a, name) {
  if (!LS.get('owner')) LS.set('owner', { id: a.id, email: mask(a.email) });
  const known = LS.get('known') || []; if (!known.includes(a.id)) LS.set('known', [...known, a.id]);
  try { const k = 'amanah-name' + scope(); if (name && !localStorage.getItem(k)) localStorage.setItem(k, name); } catch (e) { /* ignore */ }
}
// A second account must not see the first one's budget, and someone who mistyped their email
// shouldn't think their budget is gone.
function confirmNewBudget(a) {
  const o = LS.get('owner');
  if (!o || o.id === a.id || (LS.get('known') || []).includes(a.id)) return true;
  return new Promise((resolve) => {
    view(frame(`<h1>Start a separate budget?</h1>
      <p>The budget on this device belongs to <b>${esc(o.email)}</b>. You signed in as <b>${esc(a.email)}</b>, so you'd start with an empty one. The other budget stays saved.</p>
      <div class="stack"><button class="btn block" id="g-back">Use a different email</button><button class="btn block ghost" id="g-new">Start a new budget</button></div>`));
    $('#g-back').onclick = () => { LS.set('pending', null); resolve(false); }; // back to the sign-in screen
    $('#g-new').onclick = () => resolve(true);
  });
}

// ---------- Settings ----------
export function cardHtml() {
  const a = account(); if (!a) return '';
  return `<div class="card">
    <div class="card-head"><h3>Your account</h3></div>
    <p style="margin-top:0;overflow-wrap:anywhere">Signed in as <b>${esc(a.email)}</b></p>
    <div class="row wrap"><button class="btn sm ghost" data-act="auth-out">Sign out</button><button class="btn sm ghost" data-act="auth-out-all">Sign out everywhere</button><button class="btn sm danger" data-act="auth-delete">Delete account</button></div>
    <p class="hint">Signing out locks the app and keeps your budget saved on this device. Notifications here turn off until you switch them on again.</p>
  </div>`;
}
export async function signOut(all) {
  if (all) await call('/signout-all', {}); // must reach the server, or other devices stay signed in
  else await call('/signout', {}).catch(() => {});
  LS.set('session', null); location.reload();
}
export const deleteAccount = () => call('/delete', {});
// After the account is deleted and its budget erased from this device.
export function forget() {
  const a = account();
  try { localStorage.removeItem('amanah-name' + scope()); } catch (e) { /* ignore */ }
  if (LS.get('owner')?.id === a?.id) LS.set('owner', null);
  LS.set('known', (LS.get('known') || []).filter((id) => id !== a?.id));
  LS.set('session', null); location.reload();
}
