// Qist Budget v2 — Home, insights, streaks & badges, reminders, and the offline assistant.
// Everything here runs on the device. Nothing typed into the assistant leaves the phone.
import { scope, guest, checked } from './auth.js';
import {
  S, VIEWS, ACTIONS, CHANGES, HOOKS, catMap, periodFor, planned, setPlanned, sumsInRange, catState, budgetTotals,
  isIncomeCat, catName, fundBalance, zakatCalc, zakatOwed, hawlInfo, goalStats, simulateDebts, debtCurrent,
  dueSoon, nextDue, remindersHtml, saveRec, saveSettings, toast, openModal, closeModal, modalHead, txModal,
  paymentModal, go, rerender, matchRule, switchHtml, uploadRemindersNow, shiftPeriod, exportICS
} from './app.js';
import { $, $$, uid, money, toCents, esc, parseISO, today, addDays, addMonths, daysBetween, fmtDate, hijri, debounce } from './utils.js';
import * as CSV from './csv.js';
import { icon } from './icons.js';
import { num, reduceMotion } from './motion.js';
import { flowHtml, mountFlow, pulse } from './flow.js';
import { trips, tripCost, tripPace } from './trips.js';
import { featuresHtml, rank, reply, startPriorities, install as installFeatures } from './features.js';

// ====================================================================
// Small helpers
// ====================================================================
const NAME_KEY = () => 'amanah-name' + scope();
const getName = () => { try { return localStorage.getItem(NAME_KEY()) || ''; } catch (e) { return ''; } };
const setName = (n) => { try { localStorage.setItem(NAME_KEY(), n); } catch (e) { /* ignore */ } };
const buzz = (ms = 12) => { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) { /* ignore */ } };
const nowPeriod = () => periodFor(S.settings.periodType, today());
const expenseCats = () => S.categories.filter((c) => !isIncomeCat(c));
const billCats = () => new Set(S.schedules.filter((s) => s.active && s.type !== 'income').map((s) => s.categoryId));
const titleCase = (s) => s.replace(/\b([a-z])/g, (m) => m.toUpperCase());
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);

function hijriMonth(dateStr) {
  try {
    const f = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { month: 'numeric' });
    if (!f.resolvedOptions().calendar.startsWith('islamic')) return 0;
    return +f.formatToParts(parseISO(dateStr)).find((p) => p.type === 'month').value;
  } catch (e) { return 0; }
}

function greeting() {
  const h = new Date().getHours();
  const icon = h < 5 ? 'zakat' : h < 12 ? 'sunrise' : h < 17 ? 'sun' : h < 20 ? 'sunset' : 'zakat';
  return { icon, text: 'Assalamu alaikum' };
}

// ====================================================================
// Safe-to-spend: what's left in everyday (non-bill, non-fund) categories ÷ days left
// ====================================================================
export function safeToSpend() {
  const p = nowPeriod(); const sums = sumsInRange(p.start, p.end); const bills = billCats();
  let pool = 0, pl = 0, spent = 0;
  for (const c of expenseCats()) {
    if (c.rollover || bills.has(c.id)) continue;
    const st = catState(c, p, sums);
    if (st.pl <= 0 && st.actual <= 0) continue;
    pl += st.pl; spent += st.actual; pool += Math.max(0, st.remaining);
  }
  const days = daysBetween(p.start, p.end) + 1;
  const daysLeft = Math.max(1, daysBetween(today(), p.end) + 1);
  const elapsedPct = Math.min(100, ((days - daysLeft + 1) / days) * 100);
  return { p, pool, perDay: Math.floor(pool / daysLeft), daysLeft, pl, spent, spentPct: pl > 0 ? (spent / pl) * 100 : 0, elapsedPct };
}

// ====================================================================
// Insights engine
// ====================================================================
function detectSubscriptions() {
  const groups = new Map();
  for (const t of S.transactions) {
    if (t.type === 'income' || t.scheduleId) continue;
    const k = CSV.normKey(t.merchant); if (!k || k.length < 3) continue;
    (groups.get(k) || groups.set(k, []).get(k)).push(t);
  }
  const known = S.schedules.map((s) => CSV.normKey(s.name));
  const out = [];
  for (const [k, list] of groups) {
    if (list.length < 3 || known.some((n) => n && (k.includes(n) || n.includes(k)))) continue;
    const sorted = [...list].sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-4);
    const gaps = sorted.slice(1).map((t, i) => daysBetween(sorted[i].date, t.date));
    const amts = sorted.map((t) => t.amount); const avg = amts.reduce((a, b) => a + b, 0) / amts.length;
    const monthly = gaps.every((g) => g >= 26 && g <= 35);
    const steady = amts.every((a) => Math.abs(a - avg) <= avg * 0.1);
    const recent = daysBetween(sorted[sorted.length - 1].date, today()) <= 40;
    if (monthly && steady && recent) out.push({ key: k, last: sorted[sorted.length - 1], amount: Math.round(avg) });
  }
  return out.slice(0, 2);
}

export function insights() {
  const out = []; const st = S.settings; const p = nowPeriod(); const sums = sumsInRange(p.start, p.end);
  const t = budgetTotals(p, sums); const sts = safeToSpend(); const add = (o) => out.push(o);

  if (!t.plIncome) add({ id: `noinc-${p.key}`, icon: 'income', tone: 'info', title: 'Start with your income', text: `Plan what you expect to earn in ${p.label}, then give every dollar a job.`, actions: [['Plan income', 'go-budget']] });
  else if (t.left > 0) add({ id: `left-${p.key}`, icon: 'puzzle', tone: 'info', title: `${money(t.left)} still needs a job`, text: 'Assign it to savings, Sadaqah, a sinking fund or a goal until Left to Budget hits $0.', actions: [['Assign it', 'go-budget']] });
  else if (t.left < 0) add({ id: `over-${p.key}`, icon: 'scale', tone: 'warn', title: `Planned ${money(-t.left)} more than income`, text: 'Trim a category or two so your plan balances.', actions: [['Fix plan', 'go-budget']] });
  else add({ id: `zero-${p.key}`, icon: 'spark', tone: 'good', title: 'Every dollar has a job', text: `Your ${p.label} plan is perfectly zero-based. MashaAllah!` });

  // Pace alerts
  const elapsed = sts.elapsedPct / 100; let warned = 0;
  for (const c of expenseCats()) {
    if (c.rollover) continue;
    const s = catState(c, p, sums); if (s.pl <= 0) continue;
    const used = s.actual / s.pl; const daysLeft = sts.daysLeft;
    if (s.remaining < 0) { add({ id: `catover-${p.key}-${c.id}`, about: c.name, icon: 'alert', tone: 'bad', title: `${c.name} is over by ${money(-s.remaining)}`, text: 'Move money in from another category to cover it.', actions: [['Ask Qist', 'ask', `move ${(-s.remaining / 100).toFixed(2)} to ${c.name}`]] }); warned++; }
    else if (used >= 0.85 && elapsed < 0.75 && s.remaining > 0) { add({ id: `catpace-${p.key}-${c.id}`, about: c.name, icon: 'warn', tone: 'warn', title: `${c.name}: ${Math.round(used * 100)}% used`, text: `${money(s.remaining)} left with ${daysLeft} day${daysLeft === 1 ? '' : 's'} to go — about ${money(Math.floor(s.remaining / daysLeft))} a day.` }); warned++; }
    if (warned >= 3) break;
  }
  if (!warned && sts.pl > 0 && elapsed > 0.25) {
    const diff = sts.elapsedPct - sts.spentPct;
    if (diff > 5) add({ id: `pace-${p.key}-${today()}`, icon: 'leaf', tone: 'good', title: "You're ahead of pace", text: `${Math.round(sts.elapsedPct)}% of ${p.label} has passed but you've only used ${Math.round(sts.spentPct)}% of everyday spending.` });
  }

  // Unusual spending vs previous 3 periods
  let prev = p; const hist = [];
  for (let i = 0; i < 3; i++) { prev = shiftPeriod(prev, -1); hist.push(sumsInRange(prev.start, prev.end)); }
  for (const c of expenseCats()) {
    const cur = (sums.get(c.id)?.spent || 0); if (cur < 5000) continue;
    const avg = hist.reduce((a, m) => a + (m.get(c.id)?.spent || 0), 0) / 3;
    if (avg > 0 && cur > avg * 1.4) { add({ id: `unusual-${p.key}-${c.id}`, about: c.name, icon: 'up', tone: 'warn', title: `${c.name} is up ${pct(cur - avg, avg)}%`, text: `${money(cur)} so far vs a usual ${money(Math.round(avg))}.` }); break; }
  }

  // Subscriptions hiding in transactions
  for (const sub of detectSubscriptions()) {
    add({ id: `sub-${sub.key}`, icon: 'repeat', tone: 'info', title: `Looks like a monthly bill: ${sub.last.merchant}`, text: `About ${money(sub.amount)} every month. Track it as a bill to get reminders.`, actions: [['Add as bill', 'add-sub', sub.key], ['Not a bill', 'not-a-bill', sub.key]] });
  }

  // Uncategorised
  const unc = S.transactions.filter((x) => x.splits.some((s) => !s.categoryId)).length;
  if (unc) add({ id: `unc-${unc}`, icon: 'tag', tone: 'info', title: `${unc} transaction${unc === 1 ? ' needs' : 's need'} a category`, text: 'Categorise them so your budget and reports stay accurate.', actions: [['Review', 'review-unc']] });

  // Zakat
  const z = zakatCalc(); const h = hawlInfo();
  if (!z.nisab) add({ id: 'nisab', icon: 'zakat', tone: 'info', title: 'Set the Nisab to track Zakat', text: "Enter today's gold or silver price once and Qist will watch your Hawl for you.", actions: [['Set Nisab', 'go-zakat']] });
  else if (z.above && !h.start) add({ id: `hawlstart-${today().slice(0, 7)}`, icon: 'zakat', tone: 'good', title: 'Your wealth has reached the Nisab', text: `Net zakatable wealth is ${money(z.net)}. Start your Hawl today to know exactly when Zakat is due.`, actions: [['Start Hawl today', 'start-hawl']] });
  const o = zakatOwed();
  if (h.start && h.daysLeft <= 0 && o.remaining > 0) add({ id: `zrem-${h.cycle}`, icon: 'giving', tone: 'warn', title: `${money(o.remaining)} Zakat still to pay`, text: `Your Hawl completed on ${fmtDate(h.due)}.`, actions: [['Record payment', 'add-payment-z']] });

  // Goals
  for (const g of S.goals) {
    const gs = goalStats(g); if (!gs.cat || gs.remaining <= 0 || gs.days <= 0) continue;
    const plannedNow = planned(p, gs.cat.id) * ({ monthly: 1, fortnightly: 26 / 12, weekly: 52 / 12 }[p.type]);
    if (plannedNow + 100 < gs.perMonth) add({ id: `goal-${g.id}-${p.key}`, about: g.trip ? 'trip' : g.name, icon: 'home', tone: 'warn', title: `${g.name} needs ${money(gs.perMonth)}/month`, text: `You're putting in about ${money(Math.round(plannedNow))}/month — at this rate you'll miss ${fmtDate(g.targetDate, { month: 'short', year: 'numeric' })}.`, actions: [['Adjust', 'go-goals']] });
    else if (gs.pct >= 50 && gs.pct < 100) add({ id: `goalhalf-${g.id}`, about: g.trip ? 'trip' : g.name, icon: 'goals', tone: 'good', title: `${g.name} is ${Math.round(gs.pct)}% there`, text: `${money(gs.current)} saved of ${money(g.target)}. Keep going!` });
  }

  // Plan next period near the end
  if (daysBetween(today(), p.end) <= 3) {
    const next = shiftPeriod(p, 1);
    if (!S.categories.some((c) => planned(next, c.id))) add({ id: `plannext-${next.key}`, icon: 'planned', tone: 'info', title: `Plan ${next.label} before it starts`, text: 'Copy this plan forward in one tap, then tweak it.', actions: [['Copy plan forward', 'plan-next']] });
  }

  // Islamic calendar touches
  const dow = new Date().getDay();
  if (dow === 5) add({ id: `jumuah-${today()}`, icon: 'mosque', tone: 'good', title: "Jumu'ah Mubarak", text: 'Friday is a blessed day for Sadaqah — even a small amount counts.', actions: [['Log Sadaqah', 'add-payment-s']] });
  if (hijriMonth(today()) === 9) add({ id: `ramadan-${today().slice(0, 4)}`, icon: 'zakat', tone: 'good', title: 'Ramadan Mubarak', text: 'Many pay Zakat in Ramadan. Check what you owe and log your Sadaqah as you give.', actions: [['Open Zakat', 'go-zakat']] });

  // Only a bill the user said isn't one stays hidden. Every other card leaves when it no longer applies.
  const dismissed = st.dismissed || {}; const order = (i) => (i.tone === 'bad' ? -1 : rank(topic(i)));
  return out.filter((i) => !(i.id.startsWith('sub-') && dismissed[i.id])).sort((a, b) => order(a) - order(b));
}
// Which feature a card belongs to, so cards follow the user's priorities.
function topic({ id, about = '' }) {
  if (/^(nisab|hawlstart|zrem|ramadan|jumuah)/.test(id)) return 'zakat';
  if (id.startsWith('sub-')) return 'bills';
  return /umrah|hajj|^trip$/i.test(about) ? 'trip' : /grocer/i.test(about) ? 'groceries' : /emergency/i.test(about) ? 'emergency' : /house|home|deposit/i.test(about) ? 'house' : '';
}

function insightCard(i) {
  return `<div class="insight ${i.tone}" data-iid="${esc(i.id)}">
    <div class="insight-icon">${icon(i.icon, 20)}</div>
    <b>${esc(i.title)}</b><p>${esc(i.text)}</p>
    ${(i.actions || []).map(([label, act, arg]) => `<button class="btn sm soft" data-act="${act}" ${arg ? `data-arg="${esc(arg)}"` : ''}>${esc(label)}</button>`).join('')}
  </div>`;
}

// ====================================================================
// Streaks
// ====================================================================
function streak() {
  const s = S.settings.streak || { count: 0, last: '', best: 0 };
  const alive = s.last === today() || s.last === addDays(today(), -1);
  return { ...s, count: alive ? s.count : 0, today: s.last === today() };
}
export function checkIn(silent) {
  const s = S.settings.streak || { count: 0, last: '', best: 0 };
  if (s.last === today()) return false;
  s.count = s.last === addDays(today(), -1) ? s.count + 1 : 1;
  s.best = Math.max(s.best || 0, s.count); s.last = today();
  S.settings.streak = s; saveSettings(); uploadRemindersNow(true);
  if (!silent) { buzz(20); toast(s.count > 1 ? `${s.count}-day streak! Keep it up` : 'Checked in — streak started'); }
  checkBadgesSoon();
  return true;
}

// ====================================================================
// Badges
// ====================================================================
const BADGES = [
  { id: 'first', icon: 'sprout', name: 'First step', desc: 'Logged your first transaction', test: () => S.transactions.length > 0 },
  { id: 'zero', icon: 'spark', name: 'Every dollar has a job', desc: 'Made a zero-based plan', test: () => { const p = nowPeriod(); const t = budgetTotals(p, sumsInRange(p.start, p.end)); return t.plIncome > 0 && t.left === 0; } },
  { id: 'streak7', icon: 'flame', name: 'One week strong', desc: '7-day check-in streak', test: () => (S.settings.streak?.best || 0) >= 7 },
  { id: 'streak30', icon: 'trophy', name: 'Month of consistency', desc: '30-day check-in streak', test: () => (S.settings.streak?.best || 0) >= 30 },
  { id: 'efund', icon: 'lifebuoy', name: 'Starter emergency fund', desc: '$1,000 in your Emergency Fund', test: () => { const c = S.categories.find((x) => /emergency/i.test(x.name)); return !!c && fundBalance(c, nowPeriod()) >= 100000; } },
  { id: 'bills', icon: 'receipt', name: 'Bills on autopilot', desc: 'Set up 3 bills or recurring items', test: () => S.schedules.length >= 3 },
  { id: 'import', icon: 'mosque', name: 'Bank importer', desc: 'Imported a bank statement', test: () => S.transactions.some((t) => t.importHash) },
  { id: 'nisab', icon: 'zakat', name: 'Zakat ready', desc: 'Set your Nisab and Hawl date', test: () => !!(zakatCalc().nisab && S.settings.hawlStart) },
  { id: 'zakat', icon: 'giving', name: 'Zakat fulfilled', desc: 'Paid your Zakat in full for a Hawl', test: () => { const o = zakatOwed(); return o.due > 0 && o.remaining === 0; } },
  { id: 'sadaqah', icon: 'heart', name: 'Generous heart', desc: 'Logged 10 Sadaqah gifts', test: () => S.zakatPayments.filter((x) => x.kind === 'sadaqah').length >= 10 },
  { id: 'goal', icon: 'goals', name: 'Goal getter', desc: 'Reached a savings goal', test: () => S.goals.some((g) => goalStats(g).remaining <= 0 && g.target > 0) },
  { id: 'debtfree', icon: 'dove', name: 'Debt-free', desc: 'Paid off every debt you tracked', test: () => S.debts.length > 0 && S.debts.every((d) => debtCurrent(d) <= 0) },
  { id: 'backup', icon: 'lock', name: 'Safe keeper', desc: 'Made a backup', test: () => !!S.settings.lastBackup },
  { id: 'habit', icon: 'calendar', name: 'Budgeting habit', desc: 'Planned 3 budget periods', test: () => new Set([...S.budgets.values()].filter((b) => b.planned > 0).map((b) => b.key)).size >= 3 }
];

function checkBadges() {
  const got = S.settings.badges || {}; const fresh = [];
  for (const b of BADGES) { try { if (!got[b.id] && b.test()) { got[b.id] = today(); fresh.push(b); } } catch (e) { /* ignore */ } }
  if (!fresh.length) return;
  S.settings.badges = got; saveSettings();
  confetti();
  toast(fresh.length === 1 ? `New badge: ${fresh[0].name}` : `${fresh.length} new badges earned!`);
  if (S.tab === 'home') setTimeout(rerender, 900);
}
const checkBadgesSoon = debounce(checkBadges, 900);

function badgesModal() {
  const got = S.settings.badges || {};
  openModal(`${modalHead('Badges')}
    <p class="muted" style="margin-top:0">${Object.keys(got).length} of ${BADGES.length} earned</p>
    <div class="badge-grid">${BADGES.map((b) => `<div class="badge-tile ${got[b.id] ? 'on' : ''}"><div class="bt-icon">${icon(got[b.id] ? b.icon : 'lock', 26)}</div><b>${esc(b.name)}</b><small>${esc(b.desc)}</small>${got[b.id] ? `<small class="bt-date">${fmtDate(got[b.id])}</small>` : ''}</div>`).join('')}</div>`);
}

// ====================================================================
// Confetti (tiny canvas, no library)
// ====================================================================
export function confetti() {
  if (reduceMotion()) return;
  const c = document.createElement('canvas'); c.className = 'confetti';
  const dpr = Math.min(2, devicePixelRatio || 1); c.width = innerWidth * dpr; c.height = innerHeight * dpr;
  document.body.appendChild(c); const ctx = c.getContext('2d'); ctx.scale(dpr, dpr);
  const colors = ['#0f766e', '#d4ff3a', '#ffc12e', '#ff6a55', '#2dd4bf', '#ffffff'];
  const parts = Array.from({ length: 110 }, () => ({ x: innerWidth / 2 + (Math.random() - 0.5) * 80, y: innerHeight * 0.35, vx: (Math.random() - 0.5) * 9, vy: -Math.random() * 10 - 4, s: 5 + Math.random() * 5, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, c: colors[(Math.random() * colors.length) | 0] }));
  const t0 = performance.now();
  (function frame(t) {
    const dt = t - t0; ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const p of parts) { p.vy += 0.32; p.x += p.vx; p.y += p.vy; p.r += p.vr; ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.globalAlpha = Math.max(0, 1 - dt / 1800); ctx.fillStyle = p.c; ctx.fillRect(-p.s / 2, -p.s / 3, p.s, p.s * 0.6); ctx.restore(); }
    if (dt < 1800) requestAnimationFrame(frame); else c.remove();
  })(t0);
}

// ====================================================================
// HOME VIEW
// ====================================================================
function homeHtml() {
  const g = greeting(); const name = getName(); const sts = safeToSpend(); const p = sts.p;
  const sums = sumsInRange(p.start, p.end); const t = budgetTotals(p, sums); const sk = streak();
  const ins = insights(); const badgeCount = Object.keys(S.settings.badges || {}).length;
  const top = expenseCats().filter((c) => !c.rollover).map((c) => ({ c, s: catState(c, p, sums) }))
    .filter((x) => x.s.pl > 0).sort((a, b) => b.s.actual / b.s.pl - a.s.actual / a.s.pl).slice(0, 5);
  const tone = sts.spentPct > 100 ? 'bad' : sts.spentPct > sts.elapsedPct + 10 ? 'warn' : 'good';
  const paceText = !sts.pl ? 'Plan your everyday categories to see your daily allowance.'
    : tone === 'bad' ? 'Everyday spending is over plan — ask Qist how to rebalance.'
      : tone === 'warn' ? `Spending a little fast: ${Math.round(sts.spentPct)}% used, ${Math.round(sts.elapsedPct)}% of the period gone.`
        : `On track — ${Math.round(sts.spentPct)}% used with ${Math.round(sts.elapsedPct)}% of the period gone.`;
  const flow = shareRows(p, sums, t);
  return `
  <section class="hero"><div class="hero-l">
    <div class="hero-top">
      <div>
        <div class="hero-greet">${icon(g.icon, 20)}<span>${g.text}${name ? `, <b>${esc(name)}</b>` : ''}</span></div>
        <div class="hero-date">${new Date().toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' })} · ${esc(hijri(today()))}</div>
        ${name ? '' : '<button class="hero-link" data-act="set-name">Add your name</button>'}
      </div>
      <button class="streak-pill ${sk.count ? 'lit' : ''}" data-act="badges" aria-label="Streak and badges">${icon('flame', 16)}${sk.count}${icon('award', 16)}${badgeCount}</button>
    </div>
    <div class="hero-main">
      <div>
        <div class="hero-label">Safe to spend today</div>
        <div class="hero-amt">${num('safe', sts.perDay)}</div>
        <div class="hero-sub">${money(sts.pool)} left for everyday spending, ${sts.daysLeft} day${sts.daysLeft === 1 ? '' : 's'} to go</div>
      </div>
    </div>
    <div class="hero-pace ${tone}">
      <div class="pace-bar" aria-hidden="true"><i data-bar="pace" style="width:${Math.min(100, sts.spentPct).toFixed(1)}%"></i><u style="left:${sts.elapsedPct.toFixed(1)}%"></u></div>
      <span>${esc(paceText)}</span></div>
    </div>
    ${flow.rows.some((r) => !r.free) ? `<div class="hero-r"><div class="flow-head"><b>${money(t.plIncome || t.plOut)}</b> ${t.plIncome ? 'income, shared' : 'planned'}<small>Filled = spent or set aside</small></div>${flowHtml(flow.rows, flow.total)}</div>`
    : `<div class="hero-r hero-empty"><p>${t.plIncome ? `Your ${money(t.plIncome)} is ready to share. Give it jobs and watch it divide here.` : 'Plan your income and watch it divide into its shares here.'}</p><button class="btn lime" data-act="go-budget">${t.plIncome ? 'Plan your shares' : 'Plan income'}</button></div>`}
  </section>

  ${guest() ? '<div class="login-bar"><span>Already use Qist?</span><button class="btn sm ghost" data-act="auth-login">Log in</button></div>' : ''}
  <div class="home-grid"><div class="col-a">
  <button class="ask-bar" data-act="ask" aria-label="Ask Qist">
    <span class="ask-spark">${icon('spark', 18)}</span><span class="ask-ph">Ask or tell Qist… “spent $40 at Woolies”</span><span class="ask-go">${icon('right')}</span>
  </button>
  <div class="chips">
    ${['How am I doing?', 'Can I afford $80 dinner?', 'Upcoming bills', 'When is Zakat due?', 'Left in groceries?'].map((q) => `<button class="chip" data-act="ask" data-arg="${esc(q)}">${esc(q)}</button>`).join('')}
  </div>

  ${featuresHtml()}

  ${ins.length ? `<div class="for-you"><h2 class="section-title">For you</h2><div class="insights">${ins.map(insightCard).join('')}</div></div>` : ''}

  <div class="card o-period">
    <div class="card-head"><h3>${esc(p.label)}</h3><button class="link-btn" style="padding:0" data-act="go-budget">Budget ${icon('right', 16)}</button></div>
    <div class="grid3" style="margin-bottom:10px">
      <div class="stat"><div class="lbl">Income in</div><div class="val">${num('h-in', t.actIncome)}</div></div>
      <div class="stat"><div class="lbl">Spent</div><div class="val">${num('h-out', t.actOut)}</div></div>
      <div class="stat"><div class="lbl">Left to budget</div><div class="val" style="color:${t.left < 0 ? 'var(--over)' : t.left === 0 ? 'var(--ok)' : 'inherit'}">${num('h-left', t.left)}</div></div>
    </div>
    ${top.map(({ c, s }) => { const u = Math.min(100, pct(s.actual, s.avail || s.pl)); const cls = s.remaining < 0 ? 'over' : u >= 90 ? 'warn' : 'ok'; return `
      <div class="mini-cat"><div class="row between"><span>${esc(c.name)}</span><span class="num muted">${money(Math.max(0, s.remaining))} left</span></div>
      <div class="bar"><span class="${cls}" data-bar="mini-${c.id}" style="width:${u}%"></span></div></div>`; }).join('') || '<p class="muted" style="margin:0">Plan some categories to see them here.</p>'}
  </div>

  </div><div class="col-b">
  ${checkinCard(sk)}
  <div class="o-bills">${remindersHtml()}</div>
  <button class="card report-link" data-act="go-reports">${icon('reports', 24)}<div><b>Reports</b><small>Spending by category, planned vs actual, net worth & Zakat</small></div>${icon('right')}</button>
  </div></div>`;
}

// Each category group as a share of this period's income. Small groups are folded together so labels fit.
function shareRows(p, sums, t) {
  let rows = S.groups.filter((g) => !g.isIncome).map((g) => {
    const cats = S.categories.filter((c) => c.groupId === g.id);
    return {
      id: g.id, group: g.id, label: g.name.replace(/\s*\(.*\)$/, ''),
      planned: cats.reduce((s, c) => s + planned(p, c.id), 0),
      used: cats.reduce((s, c) => { const e = sums.get(c.id) || { spent: 0, income: 0 }; return s + (c.rollover ? planned(p, c.id) : e.spent - e.income); }, 0)
    };
  }).filter((r) => r.planned > 0);
  if (rows.length > 7) {
    const keep = new Set([...rows].sort((a, b) => b.planned - a.planned).slice(0, 6)); const rest = rows.filter((r) => !keep.has(r));
    rows = [...rows.filter((r) => keep.has(r)), { id: 'rest', label: `${rest.length} smaller groups`, planned: rest.reduce((s, r) => s + r.planned, 0), used: rest.reduce((s, r) => s + r.used, 0) }];
  }
  if (t.left > 0) rows.push({ id: 'free', free: true, label: 'Still needs a job', planned: t.left, used: 0 });
  return { rows, total: rows.reduce((s, r) => s + r.planned, 0) };
}

function checkinCard(sk) {
  if (sk.today) return `<div class="card checkin done"><span class="ci-flame">${icon('flame', 26)}</span><div><b>${sk.count}-day streak</b><small>Checked in today — see you tomorrow, in shaa Allah. Best: ${S.settings.streak?.best || sk.count} day${(S.settings.streak?.best || sk.count) === 1 ? '' : 's'}.</small></div></div>`;
  return `<div class="card checkin"><span class="ci-flame off">${icon('flame', 26)}</span><div style="flex:1"><b>${sk.count ? `Keep your ${sk.count}-day streak` : 'Daily check-in'}</b><small>Logged everything you spent today?</small>
    <div class="row wrap" style="margin-top:8px"><button class="btn sm" data-act="checkin">✓ All logged</button><button class="btn sm ghost" data-act="checkin" data-arg="none">No spending today</button><button class="btn sm ghost" data-act="ask" data-arg="spent ">+ Log something</button></div></div></div>`;
}

// ====================================================================
// Reminders (daily check-in, weekly review, plan next period, Jumu'ah)
// ====================================================================
const defaultReminders = () => ({ daily: true, dailyAt: '20:00', weekly: true, plan: true, jumuah: false });
const rem = () => ({ ...defaultReminders(), ...(S.settings.reminders || {}) });

function extraReminders(now) {
  const r = rem(); const out = []; const sk = streak();
  const [hh, mm] = r.dailyAt.split(':').map(Number);
  const mk = (id, d, h, m, title, body) => { const [y, mo, dd] = d.split('-').map(Number); const at = new Date(y, mo - 1, dd, h, m).getTime(); if (at > now - 3600e3) out.push({ id, at, title, body }); };
  for (let i = 0; i < 30; i++) {
    const d = addDays(today(), i); const dow = parseISO(d).getDay();
    if (r.daily && !(i === 0 && sk.today)) mk(`d-${d}`, d, hh, mm, '🔥 Daily check-in', i === 0 && sk.count ? `Keep your ${sk.count}-day streak going — log today's spending` : "30 seconds to log today's spending");
    if (r.weekly && dow === 0) mk(`w-${d}`, d, 18, 0, '📊 Weekly money review', 'See how your week went and get ready for the next');
    if (r.jumuah && dow === 5) mk(`j-${d}`, d, 12, 0, "🕌 Jumu'ah Mubarak", 'A blessed day for Sadaqah — even a little counts');
  }
  if (r.plan) {
    let p = nowPeriod();
    for (let i = 0; i < 2; i++) { const d = addDays(p.end, -1); mk(`p-${p.key}`, d, 18, 0, '📝 Plan your next budget', `${shiftPeriod(p, 1).label} starts soon — copy your plan forward in one tap`); p = shiftPeriod(p, 1); }
  }
  return out;
}

function extraICS(stamp) {
  const r = rem(); const L = []; const t = today().replace(/-/g, ''); const [hh, mm] = r.dailyAt.split(':');
  const ev = (uid2, rule, time, title, desc) => L.push('BEGIN:VEVENT', `UID:${uid2}@amanah-budget`, `DTSTAMP:${stamp}`, `DTSTART:${t}T${time}00`, 'DURATION:PT10M', `RRULE:${rule}`, `SUMMARY:${title}`, `DESCRIPTION:${desc}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${title}`, 'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT');
  if (r.daily) ev('daily-checkin', 'FREQ=DAILY', `${hh}${mm}`, '🔥 Qist daily check-in', "Log today's spending in Qist Budget");
  if (r.weekly) ev('weekly-review', 'FREQ=WEEKLY;BYDAY=SU', '1800', '📊 Weekly money review', 'Review your week in Qist Budget');
  if (r.jumuah) ev('jumuah', 'FREQ=WEEKLY;BYDAY=FR', '1200', "🕌 Jumu'ah Sadaqah", 'A blessed day for Sadaqah');
  return L;
}

function remindersCardHtml() {
  const r = rem();
  const row = (k, title, sub) => `<div class="toggle"><div class="t-text"><b>${title}</b><small>${sub}</small></div>${switchHtml(`data-change="rem" data-k="${k}"`, r[k])}</div>`;
  return `<div class="card">
    <div class="card-head"><h3>Reminders</h3></div>
    ${row('daily', 'Daily check-in', 'A nudge to log the day\'s spending and keep your streak')}
    <label class="field" style="margin:6px 0 4px" ${r.daily ? '' : 'hidden'}><span>Time</span><select data-change="rem-time">${['18:00', '19:00', '20:00', '21:00', '22:00'].map((x) => `<option ${x === r.dailyAt ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
    ${row('weekly', 'Weekly review', 'Sundays at 6pm')}
    ${row('plan', 'Plan next budget', 'The day before each period ends')}
    ${row('jumuah', "Jumu'ah Sadaqah", 'Fridays at midday')}
    <p class="hint">Bill and Zakat reminders are set per bill. Reminders arrive as notifications when <b>Sync &amp; notifications</b> is on — or add them to your phone's Calendar instead.</p>
    <button class="btn sm ghost" data-act="export-ics">${icon('calendar', 16)} Add reminders to Calendar</button>
  </div>`;
}

// ====================================================================
// QIST ASSISTANT (offline natural-language helper)
// ====================================================================
const chat = { msgs: [], actions: new Map(), last: null };
const KEYWORDS = [
  [/\b(woolworths|woolies|coles|aldi|iga|grocer|groceries|supermarket|costco|harris farm|halal butcher|butcher)\b/, ['groceries']],
  [/\b(shell|bp|ampol|caltex|7.?eleven|petrol|fuel|diesel|united petroleum|metro petroleum)\b/, ['fuel']],
  [/\b(coffee|cafe|lunch|dinner|breakfast|brunch|restaurant|takeaway|take away|mcdonalds?|maccas|kfc|hungry jacks?|subway|uber ?eats|menulog|doordash|pizza|kebab|burger|eating out|snack)\b/, ['eating out']],
  [/\b(myki|opal|train|tram|bus|uber|didi|taxi|parking|toll|linkt)\b/, ['public transport', 'transport']],
  [/\b(rent)\b/, ['rent']],
  [/\b(electricity|electric|power bill|gas bill|agl|origin|energy australia)\b/, ['electricity']],
  [/\b(water bill|water)\b/, ['water']],
  [/\b(internet|nbn|phone|optus|telstra|vodafone|mobile)\b/, ['internet', 'phone']],
  [/\b(chemist|pharmacy|doctor|gp|dentist|medical|medicine|physio|hospital)\b/, ['health']],
  [/\b(kmart|target|big w|uniqlo|clothes|clothing|shoes|abaya|thobe)\b/, ['clothing']],
  [/\b(netflix|spotify|disney|stan|youtube|apple music|icloud|subscription|prime video|amazon prime|binge|chatgpt)\b/, ['subscriptions']],
  [/\b(barber|haircut|salon|toiletries|cosmetics)\b/, ['personal care']],
  [/\b(bunnings|ikea|household|cleaning|detergent)\b/, ['household']],
  [/\b(sadaqah|sadaqa|sadaka|charity|donation|donate|masjid|mosque|islamic relief|launchgood|penny appeal)\b/, ['sadaqah']],
  [/\b(zakat)\b/, ['zakat']],
  [/\b(rego|registration|car insurance|nrma|racv|aami|ctp)\b/, ['rego']],
  [/\b(mechanic|car service|tyres?|car repair)\b/, ['car maintenance']],
  [/\b(credit card)\b/, ['credit card']],
  [/\b(salary|wage|wages|pay ?day|got paid|paycheck|payslip)\b/, ['salary']]
];

function findCatByName(fragment) {
  const f = String(fragment || '').toLowerCase().trim(); if (!f) return null;
  let best = null, score = 0;
  for (const c of S.categories) {
    const n = c.name.toLowerCase();
    let sc = 0;
    if (f === n) sc = 1000;
    else if (f.includes(n)) sc = 500 + n.length;
    else if (n.includes(f) && f.length >= 3) sc = 300 + f.length;
    else for (const w of n.split(/[^a-z]+/)) if (w.length > 3 && new RegExp(`\\b${w}`).test(f)) sc = Math.max(sc, w.length * 10);
    if (sc > score) { score = sc; best = c; }
  }
  if (best) return best;
  for (const [re, names] of KEYWORDS) if (re.test(f)) { const c = S.categories.find((x) => names.some((n) => x.name.toLowerCase().includes(n))); if (c) return c; }
  return null;
}

function guessCategory(text, merchant, type) {
  const t = text.toLowerCase();
  const explicit = t.match(/\b(?:on|for|in|under|into)\s+([a-z &'/-]{3,40}?)(?=\s+(?:at|from|on|yesterday|today|last|this)\b|[,.!?]|$)/);
  if (explicit) { const c = findCatByName(explicit[1]); if (c && (!type || isIncomeCat(c) === (type === 'income'))) return c; }
  if (merchant) {
    const r = matchRule(merchant); if (r) return catMap.get(r.categoryId);
    const prev = [...S.transactions].reverse().find((x) => x.merchant && x.merchant.toLowerCase() === merchant.toLowerCase() && x.splits.length === 1 && x.splits[0].categoryId);
    if (prev) return catMap.get(prev.splits[0].categoryId);
  }
  for (const c of S.categories) if (c.name.length > 3 && t.includes(c.name.toLowerCase())) return c;
  for (const [re, names] of KEYWORDS) if (re.test(t)) { const c = S.categories.find((x) => names.some((n) => x.name.toLowerCase().includes(n))); if (c) return c; }
  if (type === 'income') return S.categories.find((c) => isIncomeCat(c)) || null;
  return null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function extractAmount(t) {
  const re = /(\$\s?)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?(k\b)?/gi; let m; const cands = [];
  while ((m = re.exec(t))) {
    const start = m.index, end = re.lastIndex;
    const after = t.slice(end, end + 12).toLowerCase(); const before = t.slice(Math.max(0, start - 6), start).toLowerCase();
    if (!m[1] && (/^\s*(st|nd|rd|th)\b/.test(after) || new RegExp(`^\\s*(${MONTHS.join('|')})`).test(after) || /^[/-]\d/.test(after) || /\d[/-]$/.test(before)
      || /^\s*(days?|weeks?|months?|years?|%|am|pm|h\b|hrs?)/.test(after) || new RegExp(`(${MONTHS.join('|')})[a-z]*\\.?\\s*$`).test(before) || /:$/.test(before))) continue;
    let v = toCents(m[2].replace(/,/g, '') + (m[3] || '')); if (m[4]) v *= 1000;
    cands.push({ v, dollar: !!m[1], start, end, raw: m[0] });
  }
  return cands.find((c) => c.dollar) || cands[0] || null;
}

function extractDate(text, dir = -1) {
  const t = text.toLowerCase();
  if (/\byesterday\b/.test(t)) return addDays(today(), -1);
  if (/\btoday\b|\btonight\b|\bthis morning\b/.test(t)) return today();
  if (/\btomorrow\b/.test(t)) return addDays(today(), 1);
  const wd = t.match(/\b(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|sday|urday|rsday)?\b/);
  const m1 = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS.join('|')})[a-z]*\\.?(?:\\s+(\\d{2,4}))?`));
  const m2 = t.match(new RegExp(`\\b(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{2,4}))?`));
  const m3 = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  const fix = (y, mo, d) => {
    const yy = y ? (+y < 100 ? 2000 + +y : +y) : null;
    const mk = (Y) => `${Y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (yy) return mk(yy);
    const Y = +today().slice(0, 4); const cand = mk(Y);
    if (dir < 0 && cand > today()) return mk(Y - 1);
    if (dir > 0 && cand < today()) return mk(Y + 1);
    return cand;
  };
  if (m1) return fix(m1[3], MONTHS.indexOf(m1[2]) + 1, +m1[1]);
  if (m2) return fix(m2[3], MONTHS.indexOf(m2[1]) + 1, +m2[2]);
  if (m3 && +m3[2] <= 12) return fix(m3[3], +m3[2], +m3[1]);
  const dom = t.match(/\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)\b/);
  if (dom && +dom[1] >= 1 && +dom[1] <= 31) {
    const d0 = new Date(); const day = +dom[1];
    const mk = (y, m) => { const last = new Date(y, m + 1, 0).getDate(); return `${y}-${String(m + 1).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`; };
    let c = mk(d0.getFullYear(), d0.getMonth());
    if (dir > 0 && c < today()) c = mk(d0.getFullYear(), d0.getMonth() + 1);
    if (dir < 0 && c > today()) c = mk(d0.getFullYear(), d0.getMonth() - 1);
    return c;
  }
  if (wd) {
    const idx = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(wd[1].slice(0, 3));
    const cur = new Date().getDay();
    let diff = dir < 0 ? -((cur - idx + 7) % 7) : (idx - cur + 7) % 7 || 7;
    if (dir < 0 && /\blast\b/.test(t) && diff === 0) diff = -7;
    return addDays(today(), diff);
  }
  return null;
}

function extractRange(t) {
  const p = nowPeriod(); const td = today();
  const monStart = addDays(td, -((new Date().getDay() + 6) % 7));
  const m = (off) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + off); const s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; return [s, addDays(addMonths(s, 1), -1)]; };
  if (/\btoday\b/.test(t)) return { from: td, to: td, label: 'today' };
  if (/\byesterday\b/.test(t)) return { from: addDays(td, -1), to: addDays(td, -1), label: 'yesterday' };
  if (/\blast week\b/.test(t)) return { from: addDays(monStart, -7), to: addDays(monStart, -1), label: 'last week' };
  if (/\bthis week\b|\bweek\b/.test(t)) return { from: monStart, to: td, label: 'this week' };
  if (/\blast month\b/.test(t)) { const [a, b] = m(-1); return { from: a, to: b, label: 'last month' }; }
  if (/\bthis month\b|\bmonth\b/.test(t)) { const [a, b] = m(0); return { from: a, to: b, label: 'this month' }; }
  if (/\bthis year\b|\byear\b/.test(t)) return { from: td.slice(0, 4) + '-01-01', to: td, label: 'this year' };
  const n = t.match(/\b(?:last|past)\s+(\d{1,3})\s+days?\b/); if (n) return { from: addDays(td, -(+n[1] - 1)), to: td, label: `the last ${n[1]} days` };
  if (/\blast (fortnight|period|pay ?cycle)\b/.test(t)) { const q = shiftPeriod(p, -1); return { from: q.start, to: q.end, label: q.label }; }
  return { from: p.start, to: p.end, label: p.label };
}

function cleanMerchant(text, amountRaw, cat) {
  const at = text.match(/\b(?:at|from|to)\s+([a-z0-9'&.\- ]{2,40}?)(?=\s+(?:on|for|in|yesterday|today|last|this|\$|\d)\b|[,.!?]|$)/i);
  if (at) return titleCase(at[1].trim().toLowerCase());
  let s = ` ${text.toLowerCase()} `;
  if (amountRaw) s = s.replace(amountRaw.toLowerCase(), ' ');
  s = s.replace(/\b(i|just|spent|spend|paid|pay|bought|buy|got|a|an|the|for|on|my|some|of|dollars?|bucks|aud|today|yesterday|tonight|this morning|last|and|it|was|cost|costs|expense|income|received|earned)\b/g, ' ')
    .replace(new RegExp(`\\b(\\d{1,2}(st|nd|rd|th)?|${MONTHS.join('|')}[a-z]*|mon|tue|wed|thu|fri|sat|sun)[a-z]*\\b`, 'g'), ' ')
    .replace(/[^a-z0-9'& ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s && cat) return cat.name;
  return titleCase(s.split(' ').slice(0, 4).join(' '));
}

const bar = (used, total, cls = '') => `<div class="bar"><span class="${cls || (used > total ? 'over' : used / (total || 1) >= 0.9 ? 'warn' : 'ok')}" style="width:${Math.min(100, pct(used, total))}%"></span></div>`;
const kv = (k, v, strong) => `<div class="zk-line ${strong ? 'total' : ''}"><span>${k}</span><span>${v}</span></div>`;

function addAction(fn) { const id = uid(); chat.actions.set(id, fn); return id; }
const btn = (label, fn, cls = 'soft') => `<button class="btn sm ${cls}" data-aid="${addAction(fn)}">${esc(label)}</button>`;

// ---------- intents ----------
function intentAdd(text, t) {
  const amt = extractAmount(text); if (!amt || amt.v <= 0) return null;
  const income = /\b(got paid|received|earned|income|salary|wage|wages|payday|refund|cashback|got \$?\d)\b/.test(t);
  const type = income ? 'income' : 'expense';
  const merchant = cleanMerchant(text, amt.raw, null);
  const cat = guessCategory(text, merchant, type);
  const date = extractDate(text, -1) || today();
  const tx = { id: uid(), date, type, amount: amt.v, merchant: merchant || (cat ? cat.name : ''), notes: '', splits: [{ categoryId: cat?.id || '', amount: amt.v }], created: Date.now() };
  const save = async () => {
    await saveRec('transactions', tx); chat.last = tx; buzz(); checkIn(true); checkBadgesSoon();
    const p = nowPeriod(); const c = catMap.get(tx.splits[0].categoryId);
    let after = '';
    if (c && !isIncomeCat(c)) { const s = catState(c, p, sumsInRange(p.start, p.end)); after = s.remaining >= 0 ? ` <b>${esc(c.name)}</b> has ${money(s.remaining)} left${c.rollover ? '' : ` for ${esc(p.label)}`}.` : ` <b>${esc(c.name)}</b> is now ${money(-s.remaining)} over — want me to cover it? ${btn('Cover it', () => ask(`move ${(-s.remaining / 100).toFixed(2)} to ${c.name}`))}`; }
    rerenderSoft();
    return `Saved ✓ ${type === 'income' ? 'Income' : 'Expense'} of ${money(tx.amount)}.${after} ${btn('Undo', undoLast, 'ghost')}`;
  };
  const edit = () => { closeAssistant(); txModal(null, { ...tx, id: uid() }); return null; };
  return `<div class="a-card">
    <div class="a-card-title">${type === 'income' ? '💰 Add income' : '🧾 Add expense'}</div>
    ${kv('Amount', `<b>${money(tx.amount)}</b>`)}${kv('Where', esc(tx.merchant || '—'))}${kv('Category', cat ? esc(cat.name) : '<span style="color:var(--warn)">Uncategorised</span>')}${kv('Date', date === today() ? 'Today' : fmtDate(date))}
    <div class="row wrap" style="margin-top:10px">${btn('✓ Save', save, '')}${btn('Change details', edit, 'ghost')}</div>
  </div>`;
}

async function undoLast() {
  if (!chat.last) return 'Nothing to undo.';
  const t = chat.last; chat.last = null;
  const { delRec } = await import('./app.js'); await delRec('transactions', t.id); rerenderSoft();
  return `Removed ${money(t.amount)} ${esc(t.merchant)}.`;
}

function intentSpent(t) {
  const r = extractRange(t);
  const frag = t.replace(/how much|did i|have i|i've|i have|spend|spent|spending|on|in|for|this|last|week|month|year|today|yesterday|period|fortnight|\?|so far|total/g, ' ').trim();
  const cat = frag.length >= 3 ? findCatByName(frag) : null;
  let total = 0; const merch = new Map();
  for (const x of S.transactions) {
    if (x.date < r.from || x.date > r.to || x.type === 'income') continue;
    for (const s of x.splits) {
      if (cat && s.categoryId !== cat.id) continue;
      if (!cat && catMap.get(s.categoryId)?.rollover) continue;
      total += s.amount; merch.set(x.merchant || 'Other', (merch.get(x.merchant || 'Other') || 0) + s.amount);
    }
  }
  const topM = [...merch].sort((a, b) => b[1] - a[1]).slice(0, 4);
  let extra = '';
  if (cat) { const p = nowPeriod(); if (r.from === p.start) { const s = catState(cat, p, sumsInRange(p.start, p.end)); extra = `${bar(s.actual, s.avail || s.pl)}<small class="muted">${money(s.actual)} of ${money(s.avail || s.pl)} planned · ${money(Math.max(0, s.remaining))} left</small>`; } }
  return `You spent <b>${money(total)}</b>${cat ? ` on <b>${esc(cat.name)}</b>` : ''} ${esc(r.label)}.${extra ? `<div class="a-card">${extra}</div>` : ''}${topM.length ? `<div class="a-card"><div class="a-card-title">Where it went</div>${topM.map(([m, v]) => kv(esc(m), money(v))).join('')}</div>` : ''}`;
}

function intentLeft(t) {
  const p = nowPeriod(); const sums = sumsInRange(p.start, p.end);
  if (/left to budget|unassigned|to assign/.test(t)) { const x = budgetTotals(p, sums); return x.left === 0 ? `Every dollar has a job in ${esc(p.label)} ✨` : x.left > 0 ? `You have <b>${money(x.left)}</b> left to assign in ${esc(p.label)}. ${btn('Open budget', () => { closeAssistant(); go('budget'); return null; })}` : `Your plan is <b>${money(-x.left)}</b> over your income. ${btn('Fix in budget', () => { closeAssistant(); go('budget'); return null; })}`; }
  const frag = t.replace(/how much|what's|what is|is|do i have|have i got|left|remaining|in|for|my|the|\?/g, ' ').trim();
  const cat = frag.length >= 3 ? findCatByName(frag) : null;
  if (!cat) { const s = safeToSpend(); return `You can safely spend about <b>${money(s.perDay)}</b> a day. That's ${money(s.pool)} left across everyday categories for ${s.daysLeft} more day${s.daysLeft === 1 ? '' : 's'}.`; }
  const s = catState(cat, p, sums);
  return `<b>${esc(cat.name)}</b>: ${s.remaining >= 0 ? `${money(s.remaining)} ${cat.rollover ? 'available' : 'left'}` : `<span style="color:var(--over)">${money(-s.remaining)} over</span>`}.<div class="a-card">${bar(s.actual, s.avail || s.pl)}<small class="muted">Spent ${money(s.actual)} of ${money(s.avail || s.pl)}${cat.rollover ? ' (incl. carried-over balance)' : ''}</small></div>`;
}

function donorFor(need, exclude) {
  const p = nowPeriod(); const sums = sumsInRange(p.start, p.end); const bills = billCats();
  return expenseCats().filter((c) => c.id !== exclude && !c.rollover && !bills.has(c.id)).map((c) => ({ c, s: catState(c, p, sums) }))
    .filter((x) => x.s.remaining >= need && x.s.pl >= need).sort((a, b) => b.s.remaining - a.s.remaining)[0] || null;
}

async function moveMoney(amount, from, to) {
  const p = nowPeriod();
  await setPlanned(p, from.id, Math.max(0, planned(p, from.id) - amount));
  await setPlanned(p, to.id, planned(p, to.id) + amount);
  buzz(); rerenderSoft();
  return `Moved ${money(amount)} from <b>${esc(from.name)}</b> to <b>${esc(to.name)}</b> in your ${esc(p.label)} plan ✓`;
}

function intentAfford(text, t) {
  const amt = extractAmount(text); if (!amt) return 'How much is it? Try “can I afford $80 for dinner?”';
  const cat = guessCategory(text.replace(/can i afford|afford|could i|is it ok to spend/gi, ''), '', 'expense');
  const p = nowPeriod(); const sums = sumsInRange(p.start, p.end); const sts = safeToSpend();
  if (cat && !isIncomeCat(cat)) {
    const s = catState(cat, p, sums);
    if (s.remaining >= amt.v) return `✅ Yes. <b>${esc(cat.name)}</b> has ${money(s.remaining)} left — after ${money(amt.v)} you'd still have ${money(s.remaining - amt.v)}.`;
    const short = amt.v - Math.max(0, s.remaining); const d = donorFor(short, cat.id);
    return `⚠️ Not from <b>${esc(cat.name)}</b> alone — it has ${money(Math.max(0, s.remaining))} left, so you're ${money(short)} short.${d ? `<br>You could move ${money(short)} from <b>${esc(d.c.name)}</b> (${money(d.s.remaining)} left). ${btn(`Move ${money(short)}`, () => moveMoney(short, d.c, cat))}` : ' No single category has enough spare — maybe wait until next period, in shaa Allah.'}`;
  }
  if (sts.pool >= amt.v) { const perDay = Math.floor((sts.pool - amt.v) / sts.daysLeft); return `✅ Yes, from your everyday money. You'd have ${money(sts.pool - amt.v)} left — about ${money(perDay)} a day for the rest of ${esc(p.label)}.`; }
  return `⚠️ That's more than your everyday money left (${money(sts.pool)}). Consider waiting, or using a sinking fund if it's planned for this.`;
}

async function intentMove(text, t) {
  const m = t.match(/move\s+\$?([\d,.]+)\s*(?:k\b)?\s*(?:from\s+(.+?)\s+)?(?:to|into)\s+(.+)$/);
  if (!m) return 'Try “move $50 from clothing to eating out”.';
  const amount = toCents(m[1].replace(/,/g, '')); const to = findCatByName(m[3]);
  if (!to) return `I couldn't find a category called “${esc(m[3])}”.`;
  const from = m[2] ? findCatByName(m[2]) : donorFor(amount, to.id)?.c;
  if (!from) return `Which category should it come from? Try “move ${money(amount)} from clothing to ${esc(to.name)}”.`;
  return `Move <b>${money(amount)}</b> from <b>${esc(from.name)}</b> to <b>${esc(to.name)}</b>? ${btn('✓ Move it', () => moveMoney(amount, from, to), '')}`;
}

function intentZakat() {
  const o = zakatOwed(); const z = o.z; const h = o.h;
  if (!z.nisab) return `You haven't set the Nisab yet. Enter today's gold or silver price on the Zakat tab and I'll track it. ${btn('Open Zakat', () => { closeAssistant(); go('zakat'); return null; })}`;
  let s = `Your net zakatable wealth is <b>${money(z.net)}</b> — ${z.above ? '<b>above</b>' : 'below'} the ${S.settings.nisabBasis} Nisab of ${money(z.nisab)}.`;
  if (h.start) s += `<div class="a-card">${kv('Hawl due', `${fmtDate(h.due)}<br><small class="muted">${esc(hijri(h.due))}</small>`)}${kv('Days left', h.daysLeft > 0 ? h.daysLeft : 'Due now')}${kv('Zakat due', money(o.due))}${kv('Paid', money(o.paid))}${kv('Remaining', `<b>${money(o.remaining)}</b>`, true)}</div>`;
  else if (z.above) s += ` Set your Hawl start date to know when it's due. ${btn('Start Hawl today', startHawl)}`;
  return s;
}

function intentBills() {
  const items = dueSoon(21);
  if (!items.length) return S.schedules.length ? 'Nothing due in the next 3 weeks 🎉' : `You haven't added bills yet. Try “remind me to pay rent $2100 every month on the 1st”.`;
  return `<div class="a-card"><div class="a-card-title">Next 3 weeks</div>${items.map(({ s, date, days }) => kv(`${esc(s.name)}<br><small class="muted">${days < 0 ? 'Overdue' : days === 0 ? 'Today' : fmtDate(date, { weekday: 'short', day: 'numeric', month: 'short' })}</small>`, `${s.type === 'income' ? '+' : ''}${money(s.amount)}`)).join('')}${kv('Total going out', money(items.filter((i) => i.s.type !== 'income').reduce((a, i) => a + i.s.amount, 0)), true)}</div>`;
}

function intentSummary() {
  const p = nowPeriod(); const sums = sumsInRange(p.start, p.end); const t = budgetTotals(p, sums); const sts = safeToSpend(); const ins = insights();
  const rate = t.actIncome > 0 ? Math.round(((t.actIncome - t.actOut) / t.actIncome) * 100) : null;
  const mood = sts.spentPct > 100 ? '😬 A bit over' : sts.spentPct > sts.elapsedPct + 10 ? '🙂 Slightly fast' : '😊 Going well';
  return `${mood} — here's ${esc(p.label)} so far:<div class="a-card">${kv('Income received', money(t.actIncome))}${kv('Spent', money(t.actOut))}${kv('Everyday money used', `${Math.round(sts.spentPct)}% (period ${Math.round(sts.elapsedPct)}% through)`)}${kv('Safe to spend today', money(sts.perDay))}${rate !== null ? kv('Savings rate', `${rate}%`, true) : ''}</div>${ins[0] ? `<b>${esc(ins[0].title)}</b><br><small>${esc(ins[0].text)}</small>` : ''}`;
}

function intentBiggest(t) {
  const r = extractRange(t);
  const list = S.transactions.filter((x) => x.type !== 'income' && x.date >= r.from && x.date <= r.to).sort((a, b) => b.amount - a.amount).slice(0, 5);
  if (!list.length) return `No spending recorded ${esc(r.label)}.`;
  return `<div class="a-card"><div class="a-card-title">Biggest expenses · ${esc(r.label)}</div>${list.map((x) => kv(`${esc(x.merchant || 'Expense')}<br><small class="muted">${fmtDate(x.date)} · ${esc(catName(x.splits[0]?.categoryId))}</small>`, money(x.amount))).join('')}</div>`;
}

function intentGoals() {
  if (!S.goals.length) return `No goals yet. ${btn('Create a goal', () => { closeAssistant(); go('goals'); return null; })}`;
  return S.goals.map((g) => { const s = goalStats(g); return `<div class="a-card"><div class="a-card-title">🎯 ${esc(g.name)}</div>${bar(s.current, g.target, 'info')}<small class="muted">${money(s.current)} of ${money(g.target)} · ${Math.round(s.pct)}%</small>${s.remaining > 0 && s.days > 0 ? kv('Needed per month', money(s.perMonth)) + kv('Target date', fmtDate(g.targetDate)) : ''}</div>`; }).join('');
}

function intentTrip(t) {
  const list = trips(); const named = list.filter((g) => t.includes(g.trip.kind)); const show = named.length ? named : list;
  const open = btn(show.length ? 'Open trips' : 'Plan a trip', () => { closeAssistant(); go('goals'); return null; });
  if (!show.length) return `You haven't planned Umrah or Hajj yet. I can help you work out the cost and save for it. ${open}`;
  return show.map((g) => {
    const s = goalStats(g); const pace = tripPace(g); const each = { monthly: 'month', fortnightly: 'fortnight', weekly: 'week' }[S.settings.periodType];
    return `<div class="a-card"><div class="a-card-title">${esc(g.name)}</div>${bar(s.current, tripCost(g), 'info')}<small class="muted">${money(s.current)} of ${money(tripCost(g))} saved or paid</small>${s.remaining > 0 && pace.left ? kv(`Needed each ${each}`, money(pace.each)) : ''}${kv('Trip date', fmtDate(g.trip.date))}</div>`;
  }).join('') + open;
}

function intentDebt() {
  if (!S.debts.length) return 'You have no debts tracked — alhamdulillah! Add any on the Goals tab if you have them.';
  const plan = simulateDebts(S.settings.debtStrategy || 'snowball', S.settings.debtExtra || 0);
  const total = S.debts.reduce((a, d) => a + debtCurrent(d), 0);
  if (!plan) return 'All your tracked debts are paid off — MashaAllah! 🕊️';
  return `You owe <b>${money(total)}</b> across ${S.debts.length} debt${S.debts.length === 1 ? '' : 's'}.${plan.stuck ? ' At current payments they won\'t be cleared — try adding an extra monthly amount.' : ` At your current plan you'll be debt-free by <b>${fmtDate(plan.date, { month: 'long', year: 'numeric' })}</b> (${plan.months} months).`}`;
}

function intentWorth() {
  const assets = S.accounts.filter((a) => a.type === 'asset').reduce((s, a) => s + a.balance, 0);
  const liab = S.accounts.filter((a) => a.type === 'liability').reduce((s, a) => s + a.balance, 0) + S.debts.reduce((a, d) => a + debtCurrent(d), 0);
  const p = nowPeriod(); const funds = expenseCats().filter((c) => c.rollover).map((c) => [c.name, fundBalance(c, p)]).filter(([, v]) => v > 0);
  return `<div class="a-card">${kv('Assets', money(assets))}${kv('Liabilities & debts', `−${money(liab)}`)}${kv('Net worth', `<b>${money(assets - liab)}</b>`, true)}</div>${funds.length ? `<div class="a-card"><div class="a-card-title">Sinking funds</div>${funds.map(([n, v]) => kv(esc(n), money(v))).join('')}</div>` : ''}`;
}

function intentRemind(text, t) {
  const body = text.replace(/^.*?\bremind me\b\s*(to\s+)?/i, '');
  const amt = extractAmount(body); const date = extractDate(body, 1) || addDays(today(), 1);
  const freq = /\b(every|each)\s+(week)\b|\bweekly\b/i.test(body) ? 'weekly' : /\bfortnight|every 2 weeks|biweekly\b/i.test(body) ? 'fortnightly' : /\bevery month|monthly|each month\b/i.test(body) ? 'monthly' : /\bquarterly|every 3 months\b/i.test(body) ? 'quarterly' : /\bevery year|yearly|annually|annual\b/i.test(body) ? 'yearly' : 'once';
  let name = body.replace(amt ? amt.raw : '', ' ')
    .replace(new RegExp(`\\b(on|by|at|the|every|each|weekly|monthly|yearly|annually|quarterly|fortnightly|tomorrow|today|next|of|${MONTHS.join('|')})[a-z]*\\b`, 'gi'), ' ')
    .replace(/\b\d{1,2}(st|nd|rd|th)?\b|\d{1,2}\/\d{1,2}(\/\d{2,4})?/gi, ' ').replace(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/gi, ' ')
    .replace(/[^a-z0-9'& ]/gi, ' ').replace(/\s+/g, ' ').trim();
  name = name.replace(/^(pay|paying|to pay)\s+/i, '');
  name = titleCase(name || 'Reminder');
  const income = /\b(salary|payday|get paid|income)\b/i.test(body);
  const cat = guessCategory(body, name, income ? 'income' : 'expense');
  const s = { id: uid(), name, type: income ? 'income' : 'expense', amount: amt ? amt.v : 0, categoryId: cat?.id || '', freq, startDate: date, count: 0, autoPost: false, remindDays: 1, endDate: '', notes: '', active: true };
  const save = async () => { await saveRec('schedules', s); uploadRemindersNow(true); buzz(); rerenderSoft(); checkBadgesSoon(); return `Done ✓ I'll remind you ${freq === 'once' ? `on ${fmtDate(addDays(date, -1))} (a day before)` : `a day before each ${freq} due date`}.${S.settings.notify ? '' : ' Turn on notifications in Settings → Sync & notifications (or add it to your Calendar) so it reaches you when the app is closed.'}`; };
  return `<div class="a-card"><div class="a-card-title">⏰ New reminder</div>${kv('What', esc(name))}${s.amount ? kv('Amount', money(s.amount)) : ''}${kv('When', `${fmtDate(date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}${freq !== 'once' ? ` · ${freq}` : ''}`)}${cat ? kv('Category', esc(cat.name)) : ''}
    <div class="row wrap" style="margin-top:10px">${btn('✓ Save reminder', save, '')}</div></div>`;
}

const HELP = `Here's what I can do — all offline, on your phone:<div class="a-card">
  ${kv('📝 Log spending', '“spent $42 at Coles”, “$6 coffee yesterday”')}
  ${kv('💰 Log income', '“got paid 2800”')}
  ${kv('🔎 Ask', '“how much on fuel this month?”, “left in groceries?”')}
  ${kv('🤔 Decide', '“can I afford $120 shoes?”')}
  ${kv('🔀 Rebalance', '“move $50 from clothing to eating out”')}
  ${kv('⏰ Remind', '“remind me to pay rego $850 on 15 Jan”')}
  ${kv('🎯 Arrange', '“set my priorities”, “I want to be debt free”')}
  ${kv('🌙 Zakat', '“when is Zakat due?”, “how much Zakat do I owe?”')}
  ${kv('📊 Overview', '“how am I doing?”, “biggest expenses this month”, “upcoming bills”, “net worth”, “debt-free date”')}
</div>`;

async function respond(input) {
  const text = input.trim(); const t = text.toLowerCase();
  if (!text) return '';
  if (/^(salaam|salam|assalam|as-?salamu|asalam|slm)/.test(t)) return `Wa alaikum assalam wa rahmatullah${getName() ? `, ${esc(getName())}` : ''}! 🌙 What can I help with?`;
  if (/^(hi|hello|hey|yo)\b/.test(t)) return `Hello${getName() ? ` ${esc(getName())}` : ''}! 👋 Tell me what you spent, or ask how your budget is going.`;
  if (/^(thanks|thank you|jazak|jzk|shukran|cheers)/.test(t)) return 'Wa iyyakum! Happy to help 🤍';
  if (/^(help|what can you do|\?|commands)/.test(t)) return HELP;
  if (/^undo\b/.test(t)) return undoLast();
  const guided = reply(text, t); if (guided !== undefined) return guided;
  if (/\bremind me\b/.test(t)) return intentRemind(text, t);
  if (/^move\b|\bmove \$?\d/.test(t)) return intentMove(text, t);
  if (/\b(can i afford|afford|is it ok to spend|should i buy)\b/.test(t)) return intentAfford(text, t);
  if (/\bzakat\b|\bnisab\b|\bhawl\b/.test(t) && !/\b(paid|gave|give)\s+\$?\d/.test(t)) return intentZakat();
  if (/\b(bills?|upcoming|due soon|what'?s due)\b/.test(t)) return intentBills();
  if (/\b(how am i doing|summary|overview|status|how'?s my budget|how is my budget|check ?in)\b/.test(t)) return intentSummary();
  if (/\b(biggest|largest|top)\b.*\b(expenses?|spend|purchases?|transactions?)\b/.test(t)) return intentBiggest(t);
  if (/\b(net worth|worth|assets)\b/.test(t)) return intentWorth();
  if (/\b(debt|owe|loans?|debt.?free)\b/.test(t) && !extractAmount(text)) return intentDebt();
  if (/\b(umrah|hajj|hajji)\b/.test(t) && !/\b(spent|paid|bought)\b/.test(t)) return intentTrip(t);
  if (/\b(goals?|house deposit|deposit)\b/.test(t) && !/\b(spent|paid|bought)\b/.test(t)) return intentGoals();
  if (/\b(left|remaining|left to budget|how much can i spend|safe to spend)\b/.test(t) && !/\b(spent|paid|bought)\b/.test(t)) return intentLeft(t);
  if (/\b(how much|what did i spend|spending on|spent on|total spent)\b/.test(t)) return intentSpent(t);
  const add = intentAdd(text, t); if (add) return add;
  return `I'm not sure what you mean yet. Try one of these:${chips(['How am I doing?', 'spent $25 at Woolworths', 'Upcoming bills', 'help'])}`;
}

const chips = (list) => `<div class="chips" style="margin-top:8px">${list.map((q) => `<button class="chip" data-ask="${esc(q)}">${esc(q)}</button>`).join('')}</div>`;

// ---------- chat UI ----------
function pushMsg(who, html) { chat.msgs.push({ who, html }); if (chat.msgs.length > 60) chat.msgs.shift(); }
function renderMsgs(scroll = true) {
  const box = $('#a-msgs'); if (!box) return;
  box.innerHTML = chat.msgs.map((m) => `<div class="msg ${m.who}">${m.who === 'bot' ? `<span class="msg-av">${icon('spark', 14)}</span>` : ''}<div class="bubble">${m.html}</div></div>`).join('');
  if (scroll) box.scrollTop = box.scrollHeight;
}
async function ask(q) {
  if (!$('#a-msgs')) openAssistant();
  pushMsg('me', esc(q)); renderMsgs();
  const box = $('#a-msgs'); const typing = document.createElement('div'); typing.className = 'msg bot'; typing.innerHTML = `<span class="msg-av">${icon('spark', 14)}</span><div class="bubble typing"><i></i><i></i><i></i></div>`;
  box.appendChild(typing); box.scrollTop = box.scrollHeight;
  await new Promise((r) => setTimeout(r, reduceMotion() ? 0 : 380 + Math.random() * 250));
  let html; try { html = await respond(q); } catch (e) { console.error(e); html = 'Sorry, something went wrong working that out.'; }
  if (html !== null) pushMsg('bot', html || '…'); renderMsgs();
}

function openAssistant(prefill = '') {
  if (!chat.msgs.length) {
    const n = getName();
    pushMsg('bot', `Assalamu alaikum${n ? `, ${esc(n)}` : ''}! I'm <b>Qist</b>, your budget helper. Tell me what you spend, or ask me anything about your money. I work completely offline — nothing you type leaves your phone.${chips(['How am I doing?', 'spent $12 on coffee', 'Can I afford $80 dinner?', 'Upcoming bills', 'When is Zakat due?', 'Set my priorities', 'help'])}`);
  }
  openModal(`<div class="a-head"><div class="a-title"><span class="a-logo">${icon('spark', 18)}</span><div><b>Qist</b><small>Offline budget assistant</small></div></div><button class="icon-btn" data-close aria-label="Close">${icon('close')}</button></div>
    <div id="a-msgs" class="a-msgs" aria-live="polite"></div>
    <form id="a-form" class="a-form"><input id="a-in" autocomplete="off" enterkeyhint="send" placeholder="Ask or tell Qist…" value="${esc(prefill)}"><button class="a-send" aria-label="Send">${icon('send')}</button></form>`, {
    onMount(m) {
      m.classList.add('assistant');
      renderMsgs();
      const input = $('#a-in', m);
      $('#a-form', m).onsubmit = (e) => { e.preventDefault(); const v = input.value; if (!v.trim()) return; input.value = ''; ask(v); };
      m.addEventListener('click', async (e) => {
        const a = e.target.closest('[data-aid]'); const c = e.target.closest('[data-ask]');
        if (c) { if (/\s$/.test(c.dataset.ask)) { input.value = c.dataset.ask; input.focus(); } else ask(c.dataset.ask); return; }
        if (!a) return;
        const fn = chat.actions.get(a.dataset.aid); if (!fn) return;
        a.disabled = true; chat.actions.delete(a.dataset.aid);
        const res = await fn(); if (res) { pushMsg('bot', res); renderMsgs(); }
      });
      if (prefill) { input.focus(); input.setSelectionRange(prefill.length, prefill.length); }
    }
  });
}
function closeAssistant() { closeModal(); }
const rerenderSoft = debounce(() => { if (!$('#modal-root').classList.contains('open')) rerender(); else HOOKS.pendingRender = true; }, 200);

// ====================================================================
// Name & onboarding
// ====================================================================
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function nameModal(first) {
  openModal(`${modalHead(first ? 'Welcome to Qist Budget' : 'Your name')}
    ${first ? '<p style="margin-top:0">Qist means a fair share. Give every dollar its share, with Zakat built in, and keep it all private on your phone. Set up takes 30 seconds.</p>' : ''}
    <label class="field"><span>What should I call you?</span><input id="n-name" value="${esc(getName())}" placeholder="Your first name" autocomplete="given-name"></label>
    ${first ? `<label class="field"><span>How often are you paid?</span><select id="n-cycle">${['monthly', 'fortnightly', 'weekly'].map((x) => `<option value="${x}" ${S.settings.periodType === x ? 'selected' : ''}>${x[0].toUpperCase() + x.slice(1)}</option>`).join('')}</select></label>
      <label class="field"><span>Take-home pay per pay period (optional)</span><input id="n-pay" inputmode="decimal" placeholder="e.g. 2800"></label>` : ''}
    <div class="modal-actions"><button class="btn" id="n-save">${first ? "Let's go" : 'Save'}</button></div>
    ${first && guest() ? '<div class="login-bar"><span>Already use Qist?</span><button class="btn sm ghost" id="n-login">Log in</button></div>' : ''}
    <p class="hint">Your name stays on this device only.</p>`, {
    onMount(m) {
      if ($('#n-login', m)) $('#n-login', m).onclick = () => { closeModal(); ACTIONS['auth-login'](); };
      $('#n-save', m).onclick = async () => {
        setName($('#n-name', m).value.trim());
        if (first) {
          S.settings.periodType = $('#n-cycle', m).value; S.settings.onboarded = true;
          const pay = toCents($('#n-pay', m).value);
          const sal = S.categories.find((c) => isIncomeCat(c));
          if (pay > 0 && sal) await setPlanned(nowPeriod(), sal.id, pay);
          await saveSettings();
        }
        closeModal(); rerender(); if (first) { confetti(); setTimeout(startPriorities, 700); }
      };
    }
  });
}

// ====================================================================
// Install into the app
// ====================================================================
export function install() {
  VIEWS.home = homeHtml; installFeatures();
  VIEWS.reports && (VIEWS.reportsAlias = VIEWS.reports);
  HOOKS.reminders.push(extraReminders);
  HOOKS.ics.push(extraICS);
  HOOKS.settingsCards.push(remindersCardHtml);
  HOOKS.afterRender.push(() => { if (S.tab === 'home') { const p = nowPeriod(); const sums = sumsInRange(p.start, p.end); const f = shareRows(p, sums, budgetTotals(p, sums)); mountFlow(f.rows, f.total); } checkBadgesSoon(); });
  HOOKS.onTxSaved.push((tx) => { tx.splits.forEach((s) => { const c = catMap.get(s.categoryId); if (c && !isIncomeCat(c)) pulse(c.groupId); }); checkIn(true); });
  HOOKS.onModalClosed.push(() => { if (HOOKS.pendingRender) { HOOKS.pendingRender = false; rerender(); } });
  HOOKS.afterBoot.push(() => {
    if (!S.settings.onboarded) {
      if (!S.transactions.length && !getName()) Promise.all([checked, wait(400)]).then(() => { if (!$('#modal-root').classList.contains('open') && $('#gate').hidden) nameModal(true); });
      else { S.settings.onboarded = true; saveSettings(); }
    }
  });

  Object.assign(ACTIONS, {
    ask: (el) => { const q = el?.dataset?.arg || ''; if (q && !/\s$/.test(q)) { openAssistant(); ask(q); } else openAssistant(q); },
    'go-reports': () => go('reports'),
    'go-goals': () => go('goals'),
    'go-group': (el) => { const id = el.dataset.group; go('budget'); $(`.group[data-group="${id}"]`)?.scrollIntoView({ block: 'center' }); },
    'set-name': () => nameModal(false),
    badges: badgesModal,
    checkin: (el) => { if (!checkIn()) toast('Already checked in today ✓'); rerender(); if (el.dataset.arg === 'none') toast('A no-spend day — nice!'); },
    'not-a-bill': async (el) => { S.settings.dismissed = { ...(S.settings.dismissed || {}), [`sub-${el.dataset.arg}`]: today() }; await saveSettings(); el.closest('.insight').classList.add('gone'); setTimeout(rerender, 250); },
    'start-hawl': async () => { await startHawl(); rerender(); },
    'add-payment-z': () => paymentModal(null, 'zakat'),
    'add-payment-s': () => paymentModal(null, 'sadaqah'),
    'review-unc': () => { S.filters = { q: '', cat: '__none', type: '', from: '', to: '' }; go('transactions'); },
    'plan-next': async () => { const p = nowPeriod(); const next = shiftPeriod(p, 1); for (const c of S.categories) await setPlanned(next, c.id, planned(p, c.id)); S.anchor = next.start; toast(`Plan copied to ${next.label}`); go('budget'); },
    'add-sub': (el) => {
      const sub = detectSubscriptions().find((x) => x.key === el.dataset.arg); if (!sub) return;
      const s = { id: uid(), name: sub.last.merchant, type: 'expense', amount: sub.amount, categoryId: sub.last.splits[0]?.categoryId || '', freq: 'monthly', startDate: addMonths(sub.last.date, 1), count: 0, autoPost: false, remindDays: 1, endDate: '', notes: '', active: true };
      saveRec('schedules', s).then(() => { toast(`${s.name} added to bills`); uploadRemindersNow(true); rerender(); });
    }
  });
  Object.assign(CHANGES, {
    rem: async (el) => { S.settings.reminders = { ...rem(), [el.dataset.k]: el.checked }; await saveSettings(); uploadRemindersNow(true); rerender(); },
    'rem-time': async (el) => { S.settings.reminders = { ...rem(), dailyAt: el.value }; await saveSettings(); uploadRemindersNow(true); toast('Saved'); }
  });
}

async function startHawl() {
  S.settings.hawlStart = today(); S.settings.lockedDue = null; await saveSettings(); uploadRemindersNow(true); checkBadgesSoon();
  return `Hawl started today ✓ Zakat will be due on <b>${fmtDate(addDays(today(), 354))}</b> (≈ ${esc(hijri(addDays(today(), 354)))}).`;
}

export { openAssistant, ask, pushMsg, renderMsgs, btn, kv, buzz, chat, extractAmount, rerenderSoft };
