// The app's main features, always shown on Home, and the questions that put them in the user's order.
// Only the order is stored (settings.priorities, a list of ids), so a feature can never be lost.
import {
  S, ACTIONS, sumsInRange, periodFor, catState, fundBalance, zakatOwed, goalStats, simulateDebts, debtCurrent,
  dueSoon, saveSettings, closeModal, go, isIncomeCat
} from './app.js';
import { $, money, esc, today, addMonths, fmtDate } from './utils.js';
import { icon } from './icons.js';
import { trips, tripCost } from './trips.js';
import { openAssistant, pushMsg, renderMsgs, btn, kv, buzz, chat, extractAmount, rerenderSoft } from './engage.js';

const STARTER_FUND = 100000; // Ramsey's Baby Step 1: $1,000 before the snowball starts
const findCat = (re) => S.categories.find((c) => !isIncomeCat(c) && re.test(c.name));
const nowPeriod = () => periodFor(S.settings.periodType, today());
const openDebts = () => S.debts.map((d) => ({ d, owed: debtCurrent(d) })).filter((x) => x.owed > 0).sort((a, b) => a.owed - b.owed);
const houseGoal = () => S.goals.find((g) => !g.trip && /house|home|deposit/i.test(g.name));
const emergencyCat = () => findCat(/emergency/i);
const emergencySaved = () => { const c = emergencyCat(); return c ? Math.max(0, fundBalance(c, nowPeriod())) : 0; };

const scrollTo = (sel) => document.querySelector(sel)?.scrollIntoView({ block: 'start' });
const openCat = (c) => { go('budget'); if (c) scrollTo(`.group[data-group="${c.groupId}"]`); };

// want: how the choice reads as an answer. match: the same answer typed. card(): what the tile shows now.
const FEATURES = [
  {
    id: 'debt', icon: 'dove', name: 'Debt free', want: 'Become debt free', match: /\bdebts?\b|debt.?free|\bloans?\b|credit card|snowball/,
    open: () => { go('goals'); scrollTo('.debts'); },
    card: () => {
      const list = openDebts();
      if (!list.length) return S.debts.length ? { big: 'All paid off', sub: 'Every debt you added is cleared' } : { big: 'Plan your payoff', sub: 'Add what you owe' };
      return { big: `${money(list.reduce((s, x) => s + x.owed, 0))} owed`, sub: `Smallest: ${list[0].d.name}, ${money(list[0].owed)}` };
    }
  },
  {
    id: 'house', icon: 'home', name: 'House', want: 'Buy a house', match: /\bhouse\b|\bhome\b|deposit|\bproperty\b/,
    open: () => { const g = houseGoal(); go('goals'); scrollTo(g ? `[data-goal="${g.id}"]` : '.savings'); },
    card: () => {
      const g = houseGoal(); if (!g) return { big: 'Set a target', sub: 'Save towards a deposit' };
      const s = goalStats(g); return { big: `${money(s.current)} saved`, sub: `of ${money(g.target)}`, pct: s.pct };
    }
  },
  {
    id: 'trip', icon: 'mosque', name: 'Umrah & Hajj', want: 'Go on Umrah or Hajj', match: /umrah|hajj|pilgrimage/,
    open: () => { go('goals'); scrollTo('.trip-sec'); },
    card: () => {
      const g = [...trips()].sort((a, b) => (a.trip.date < b.trip.date ? -1 : 1)).find((x) => x.trip.date >= today()) || trips()[0];
      if (!g) return { big: 'Plan your trip', sub: 'Work out the full cost' };
      const s = goalStats(g); return { big: `${money(s.current)} covered`, sub: `of ${money(tripCost(g))} for ${g.name}`, pct: s.pct };
    }
  },
  {
    id: 'groceries', icon: 'tag', name: 'Groceries', want: 'Spend less on groceries', match: /grocer|\bfood\b|supermarket|everyday|spend less/,
    open: () => openCat(findCat(/grocer/i)),
    card: () => {
      const c = findCat(/grocer/i); if (!c) return { big: 'Set a budget', sub: 'Add a groceries category' };
      const p = nowPeriod(); const s = catState(c, p, sumsInRange(p.start, p.end));
      if (s.pl <= 0) return { big: 'Set a budget', sub: s.actual > 0 ? `${money(s.actual)} spent so far` : `Plan it for ${p.label}` };
      return s.remaining < 0 ? { big: `${money(-s.remaining)} over`, sub: `${money(s.actual)} spent`, pct: 100, over: true }
        : { big: `${money(s.remaining)} left`, sub: `${money(s.actual)} spent`, pct: (s.actual / (s.actual + s.remaining || 1)) * 100 };
    }
  },
  {
    id: 'emergency', icon: 'lifebuoy', name: 'Emergency fund', want: 'Build an emergency fund', match: /emergenc|rainy day|safety net/,
    open: () => openCat(emergencyCat()),
    card: () => {
      const v = emergencySaved();
      return v >= STARTER_FUND ? { big: `${money(v)} saved`, sub: `${money(STARTER_FUND)} starter reached`, pct: 100 }
        : { big: `${money(v)} saved`, sub: `of a ${money(STARTER_FUND)} starter`, pct: (v / STARTER_FUND) * 100 };
    }
  },
  {
    id: 'zakat', icon: 'zakat', name: 'Zakat', want: 'Pay my Zakat', match: /zakat|sadaqah|charity|giving/,
    open: () => go('zakat'),
    card: () => {
      const o = zakatOwed();
      if (!o.z.nisab) return { big: 'Set the Nisab', sub: 'Then Qist tracks your Hawl' };
      if (!o.h.start) return { big: 'Start your Hawl', sub: o.z.above ? 'Your wealth is above the Nisab' : 'Your wealth is below the Nisab' };
      if (o.h.daysLeft > 0) return { big: `${o.h.daysLeft} day${o.h.daysLeft === 1 ? '' : 's'} to go`, sub: `Due ${fmtDate(o.h.due)}`, pct: o.h.pct };
      return o.remaining > 0 ? { big: `${money(o.remaining)} to pay`, sub: `Due since ${fmtDate(o.h.due)}` } : { big: 'Nothing to pay', sub: 'For this Hawl' };
    }
  },
  {
    id: 'bills', icon: 'receipt', name: 'Bills', want: 'Stay on top of bills', match: /\bbills?\b|\brent\b|subscriptions?/,
    open: () => go('bills'),
    card: () => {
      const list = dueSoon(30).filter((x) => x.s.type !== 'income');
      if (!list.length) return S.schedules.some((s) => s.active && s.type !== 'income') ? { big: 'All clear', sub: 'Nothing due in 30 days' } : { big: 'Add your bills', sub: 'Get a reminder before each one' };
      const n = list[0]; const when = n.days < 0 ? 'overdue' : n.days === 0 ? 'today' : n.days === 1 ? 'tomorrow' : `in ${n.days} days`;
      return { big: `${money(n.s.amount)} ${when}`, sub: n.s.name };
    }
  }
];
const byId = new Map(FEATURES.map((f) => [f.id, f]));
const chosen = () => (S.settings.priorities || []).filter((id) => byId.has(id));

// Position in the user's order. Everything they didn't choose shares the last place.
export const rank = (id) => { const i = chosen().indexOf(id); return i < 0 ? FEATURES.length : i; };
const ordered = () => [...FEATURES].sort((a, b) => rank(a.id) - rank(b.id));

// ---------- Home ----------
export function featuresHtml() {
  const picks = chosen();
  const intro = picks.length ? '' : `<div class="feat-ask"><span class="ask-spark">${icon('spark', 18)}</span><p><b>What's your priority?</b>Answer a few questions and Qist will put these in your order.</p><button class="btn sm" data-act="arrange">Arrange</button></div>`;
  return `<section class="features"><div class="row between"><h2 class="section-title">Your priorities</h2>${picks.length ? `<button class="link-btn" data-act="arrange">Arrange ${icon('right', 16)}</button>` : ''}</div>${intro}
    <div class="feats">${ordered().map((f, i) => {
      const c = f.card(); const lead = i === 0 && picks.length;
      return `<button class="feat ${lead ? 'lead' : ''}" data-act="open-feature" data-id="${f.id}"><span class="feat-top">${icon(f.icon, 20)}<span>${esc(f.name)}</span>${i < picks.length ? `<i aria-label="Priority ${i + 1}">${i + 1}</i>` : ''}</span>
        <b>${esc(c.big)}</b><small>${esc(c.sub)}</small>${c.pct === undefined ? '' : `<span class="bar"><span class="${c.over ? 'over' : ''}" data-bar="feat-${f.id}" style="width:${Math.min(100, Math.max(0, c.pct)).toFixed(1)}%"></span></span>`}</button>`;
    }).join('')}</div></section>`;
}

// ---------- The questions ----------
const MAX = 3;
const ASKS = ["What's your main priority right now?", 'What comes next?', 'And after that?'];
let muted = false;  // true while a typed answer is handled: its words are already in the chat
let pending = null; // { type: 'pick' | 'extra', msg } while a question is waiting

function question(text, buttons) {
  return { who: 'bot', html: `${text}<div class="asks">${buttons.join('')}</div>`, text };
}
// Once answered, a question keeps its words and loses its buttons, so an old answer can't be tapped.
function settle(answer) {
  if (pending) { pending.msg.html = pending.msg.text; pending = null; }
  if (answer && !muted) pushMsg('me', esc(answer));
}
function show(msg, type) { pending = { type, msg }; chat.msgs.push(msg); renderMsgs(); }

function askPick(picks) {
  const left = FEATURES.filter((f) => !picks.includes(f.id));
  const buttons = left.map((f) => btn(f.want, () => { settle(f.want); return pick(f.id, picks); }));
  if (picks.length) buttons.push(btn("That's all", () => { settle("That's all"); return finish(picks); }, 'ghost'));
  const msg = question(ASKS[picks.length], buttons); msg.picks = picks;
  show(msg, 'pick');
}
async function pick(id, picks) {
  const next = [...picks, id];
  S.settings.priorities = next; await saveSettings(); buzz(); rerenderSoft();
  if (next.length >= MAX) return finish(next);
  askPick(next); return null;
}
function finish(picks) {
  pushMsg('bot', `Done. Home now starts with these, and everything else stays right below them.<div class="a-card">${picks.map((id, i) => kv(`${i + 1}. ${esc(byId.get(id).name)}`, esc(byId.get(id).card().big))).join('')}</div>`);
  if (picks.includes('debt')) { snowball(); return null; }
  const f = byId.get(picks[0]);
  return `Want to start with ${esc(f.name)}? ${btn(`Open ${f.name}`, () => { closeModal(); f.open(); return null; })}`;
}

export function startPriorities() {
  if (!$('#a-msgs')) openAssistant();
  settle(); askPick([]);
}

// ---------- Debt snowball ----------
export function snowball() {
  settle();
  const list = openDebts(); const saved = emergencySaved();
  const steps = `To get debt free, I suggest the <b>debt snowball</b>, the method Dave Ramsey recommends.<div class="a-card"><ol class="steps">
    <li>Save a ${money(STARTER_FUND)} starter emergency fund first.${saved ? ` You have ${money(saved)}.` : ''}</li>
    <li>List your debts from smallest to largest, leaving out a home loan.</li>
    <li>Pay the minimum on all of them, and put every spare dollar on the smallest.</li>
    <li>When it's gone, roll its payment onto the next one, until they're all paid.</li></ol></div>
    <small class="muted">Clearing small debts first gives you quick wins. Paying the highest interest rate first (avalanche) can cost less, and you can switch to it in Goals.</small>`;
  if (!list.length) {
    pushMsg('bot', `${steps}<br>${btn('Add my first debt', () => { closeModal(); go('goals'); ACTIONS['add-debt'](); return null; }, '')}`);
    renderMsgs(); return;
  }
  pushMsg('bot', `${steps}<div class="a-card"><div class="a-card-title">Your snowball order</div>${list.map((x, i) => kv(`${i + 1}. ${esc(x.d.name)}`, money(x.owed))).join('')}</div>`);
  const cur = S.settings.debtExtra || 0; const amounts = [...new Set([cur, 5000, 10000, 20000])].filter(Boolean).sort((a, b) => a - b);
  show(question(`How much extra can you put on <b>${esc(list[0].d.name)}</b> each month, on top of the minimums? Tap one or type an amount.`,
    [...amounts.map((v) => btn(money(v), () => setExtra(v))), btn('Nothing extra yet', () => setExtra(0), 'ghost')]), 'extra');
}
async function setExtra(v) {
  settle(v ? money(v) : 'Nothing extra yet');
  S.settings.debtStrategy = 'snowball'; S.settings.debtExtra = v; await saveSettings(); rerenderSoft();
  const plan = simulateDebts('snowball', v); const base = v ? simulateDebts('snowball', 0) : null;
  const see = btn('See my plan', () => { closeModal(); byId.get('debt').open(); return null; });
  if (!plan) return 'All your debts are paid off, alhamdulillah.';
  if (plan.stuck) return `Your snowball is set, but at these payments the debts don't clear. Check each minimum payment, or add a bit extra. ${see}`;
  const sooner = base && !base.stuck ? base.months - plan.months : 0; const first = plan.order[0];
  return `Your snowball is set. <b>${esc(first.name)}</b> is gone by ${fmtDate(addMonths(today(), first.month), { month: 'long', year: 'numeric' })}, and you're debt free by <b>${fmtDate(plan.date, { month: 'long', year: 'numeric' })}</b>${sooner > 0 ? `, ${sooner} month${sooner === 1 ? '' : 's'} sooner than with minimums alone` : ''}. ${see}`;
}

// Typed messages: an answer to the waiting question, or a request to start one.
// Returns undefined when the message is about something else.
export function reply(text, t) {
  const amt = extractAmount(text);
  if (pending?.type === 'extra') {
    if (/^\W*(no|none|nothing|zero|0)\b/.test(t)) return replyAs(() => setExtra(0));
    if (amt && /^[\s$\d.,k]+(extra|a month|per month|each month|dollars|\/month|\/mo)?\W*$/.test(t)) return replyAs(() => setExtra(Math.max(0, amt.v)));
  }
  if (pending?.type === 'pick' && !amt && !/\?|^(how|when|what|can|undo|help|move|remind)\b/.test(t)) {
    const { picks } = pending.msg;
    if (picks.length && /^(that'?s all|done|no|none|nothing|finish|stop)\b/.test(t)) return replyAs(() => finish(picks));
    const f = FEATURES.find((x) => !picks.includes(x.id) && x.match.test(t));
    if (f) return replyAs(() => pick(f.id, picks));
  }
  if (amt) return undefined;
  if (/\bpriorit|\b(re)?arrange\b/.test(t)) { startPriorities(); return null; }
  if (/snowball|\b(be|become|get|getting|go|want|out of)\b.*\bdebts?\b|\bpay(ing)? off\b.*\b(debts?|loans?|cards?)\b/.test(t) && !/\bwhen\b|\bdate\b/.test(t)) { snowball(); return null; }
  return undefined;
}
function replyAs(fn) { settle(); muted = true; try { return fn(); } finally { muted = false; } }

export function install() {
  ACTIONS.arrange = startPriorities;
  ACTIONS['open-feature'] = (el) => byId.get(el.dataset.id)?.open();
}
