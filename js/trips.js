// Umrah & Hajj planner. A trip is a savings goal with a `trip` field, so it is saved, synced and
// backed up like any other goal, and older versions of the app still show it as a normal goal.
// Payments are ordinary transactions tagged with tripId and tripItem.
import {
  S, VIEWS, ACTIONS, catMap, periodFor, planned, setPlanned, shiftPeriod, isIncomeCat, goalStats,
  saveRec, delRec, toast, openModal, closeModal, modalHead, txModal, go, rerender, snapshot
} from './app.js';
import { $, $$, uid, money, toCents, centsInput, esc, today, addDays, addMonths, daysBetween, fmtDate, hijri, clone } from './utils.js';
import { icon } from './icons.js';
import { num } from './motion.js';

// 8 Dhul-Hijjah on the Umm al-Qura calendar. Moon sighting can move it by a day.
const HAJJ_START = {
  2027: '2027-05-14', 2028: '2028-05-03', 2029: '2029-04-22', 2030: '2030-04-11', 2031: '2031-03-31', 2032: '2032-03-20'
};
// Package prices (cents per person) are typical Australian advertised prices from December 2026.
// The other lines are rough allowances. All of them are only a starting point for the person to edit.
const KINDS = {
  umrah: {
    label: 'Umrah', payBefore: 30,
    packages: [['Most of the year', 490000], ['Ramadan', 590000]],
    extras: [['Food & spending money', 80000], ['Vaccinations & health', 15000], ['Travel insurance', 15000], ['Ihram & travel items', 15000], ['Gifts', 20000, true]]
  },
  hajj: {
    label: 'Hajj', payBefore: 90,
    packages: [['Economy', 1350000], ['Standard', 1750000], ['Premium', 2400000]],
    extras: [['Hady (sacrifice)', 30000], ['Food & spending money', 100000], ['Vaccinations & health', 15000], ['Travel insurance', 20000], ['Ihram & travel items', 20000], ['Gifts', 30000, true]]
  }
};
const PACKAGE = 'Package (flights, visa, hotels)';
const EACH = { monthly: 'month', fortnightly: 'fortnight', weekly: 'week' };
const ARC = 'M24 124Q300 -56 576 124';

const kindOf = (g) => KINDS[g.trip.kind] || KINDS.umrah;
export const trips = () => S.goals.filter((g) => g.trip).sort((a, b) => (a.trip.date < b.trip.date ? -1 : 1));
const byId = (id) => S.goals.find((g) => g.id === id && g.trip);
const nowPeriod = () => periodFor(S.settings.periodType, today());

// ---------- Sums ----------
const itemCost = (g, it) => it.amount * (it.shared ? 1 : g.trip.people);
export const tripCost = (g) => g.trip.items.reduce((s, it) => s + itemCost(g, it), 0);

// Paid so far for the whole trip, or for one cost. Refunds (income) count against it.
// Later payments wait until their period arrives, the same way fund balances treat them.
export function tripPaid(g, itemId) {
  const end = nowPeriod().end;
  return S.transactions.reduce((s, t) => (t.tripId !== g.id || t.date > end || (itemId && t.tripItem !== itemId) ? s
    : s + (t.type === 'income' ? -t.amount : t.amount)), 0);
}

// What to set aside each pay period, counting this one, so the full cost is ready in time.
export function tripPace(g) {
  const s = goalStats(g); const p = nowPeriod(); const already = s.cat ? planned(p, s.cat.id) : 0;
  let left = 0; for (let q = p; q.start <= g.targetDate && left < 1000; q = shiftPeriod(q, 1)) left++;
  // Take this period's plan out of what is saved, so the figure holds still once it is planned.
  const need = Math.max(0, tripCost(g) - (s.current - already));
  return { p, already, left, each: left ? Math.ceil(need / left) : 0 };
}

// ---------- Screens ----------
function journeyHtml(g) {
  const s = goalStats(g); const cost = tripCost(g); const days = daysBetween(today(), g.trip.date);
  const when = days > 0 ? `${days} day${days === 1 ? '' : 's'} to go` : days === 0 ? 'Today' : 'Trip date has passed';
  const pct = Math.max(0, s.pct).toFixed(1);
  return `<div class="trip-top"><div><h3>${esc(g.name)}</h3><div class="hero-date">${fmtDate(g.trip.date)} · ${esc(hijri(g.trip.date))}</div></div><span class="trip-days">${when}</span></div>
    <svg class="journey" viewBox="0 0 600 146" style="--p:${pct}" role="img" aria-label="${Math.round(s.pct)}% of the cost is covered">
      <path class="j-way" d="${ARC}"/><path class="j-done" d="${ARC}" pathLength="100"/>
      <circle class="j-home" cx="24" cy="124" r="8"/>
      <g class="j-end"><rect x="562" y="110" width="28" height="28" rx="3"/><path d="M562 119h28"/></g>
      <circle class="j-dot" r="11"/>
    </svg>
    <div class="trip-fig"><span class="trip-amt">${num(`trip-${g.id}`, s.current)}</span><span>saved or paid of ${money(cost)}</span></div>`;
}

function paceHtml(g) {
  const s = goalStats(g); const each = EACH[S.settings.periodType];
  if (s.remaining <= 0) return '<p class="trip-note">The full cost is covered, alhamdulillah.</p>';
  const pace = tripPace(g);
  if (!pace.left) return `<p class="trip-note">The date to have everything paid has passed, with ${money(s.remaining)} still to find. Edit the trip to choose a new date.</p>`;
  const done = s.cat && pace.already >= pace.each;
  return `<div class="trip-pace"><div><b>${money(pace.each)} a ${each}</b><small>covers it by ${fmtDate(g.targetDate)}</small></div>
    ${done ? `<span class="trip-ok">${icon('check', 18)} Planned this ${each}</span>` : s.cat ? `<button class="btn lime" data-act="trip-plan" data-id="${g.id}">Plan it this ${each}</button>` : ''}</div>`;
}

export function tripsHtml() {
  const list = trips();
  const add = (kind, cls) => `<button class="btn ${cls}" data-act="add-trip" data-kind="${kind}">Plan ${KINDS[kind].label}</button>`;
  if (!list.length) {
    return `<div class="trip trip-new"><div><h2>Umrah &amp; Hajj</h2><p>Work out what the journey will cost, then save towards it a little each payday.</p></div>
      <div class="row wrap">${add('umrah', 'lime')}${add('hajj', 'lime')}</div></div>`;
  }
  return `<div class="row between wrap" style="margin-bottom:10px"><h2>Umrah &amp; Hajj</h2><div class="row">${Object.keys(KINDS).map((k) => `<button class="btn sm soft" data-act="add-trip" data-kind="${k}">+ ${KINDS[k].label}</button>`).join('')}</div></div>
    <div class="goals trips">${list.map((g) => `<div class="trip">${journeyHtml(g)}${paceHtml(g)}
      <button class="hero-link" data-act="open-trip" data-id="${g.id}">Costs and payments ${icon('right', 16)}</button></div>`).join('')}</div>`;
}

function costRow(g, it) {
  const cost = itemCost(g, it); const paid = tripPaid(g, it.id); const full = cost > 0 && paid >= cost;
  const each = it.shared || g.trip.people === 1 ? '' : `${money(it.amount)} × ${g.trip.people}`;
  return `<div class="cost"><button class="cat-name" data-act="edit-cost" data-id="${g.id}" data-item="${it.id}"><span class="nm">${esc(it.name)}</span>
      <small>${[each, paid ? `${money(paid)} paid` : ''].filter(Boolean).join(' · ') || (it.shared ? 'For everyone' : 'Not paid yet')}</small></button>
    <b class="num">${money(cost)}</b>
    ${full ? `<span class="pill new">Paid</span>` : `<button class="btn sm soft" data-act="pay-cost" data-id="${g.id}" data-item="${it.id}" aria-label="Record a payment for ${esc(it.name)}">Pay</button>`}
    ${paid > 0 ? `<div class="bar"><span style="width:${cost ? Math.min(100, (paid / cost) * 100).toFixed(1) : 0}%" data-bar="cost-${it.id}"></span></div>` : ''}</div>`;
}

function tripView() {
  const g = byId(S.tripId); if (!g) return VIEWS.goals();
  const s = goalStats(g); const cost = tripCost(g); const paid = tripPaid(g); const k = kindOf(g); const n = g.trip.people;
  const other = paid - g.trip.items.reduce((sum, it) => sum + tripPaid(g, it.id), 0);
  return `<div class="row between" style="margin-bottom:10px">
      <div class="row"><button class="icon-btn" data-act="go-goals" aria-label="Back to goals">${icon('left')}</button><h2>Trip budget</h2></div>
      <button class="btn sm soft" data-act="edit-trip" data-id="${g.id}">${icon('edit', 16)} Edit trip</button></div>
    <div class="trip-split"><div><div class="trip">${journeyHtml(g)}${paceHtml(g)}</div>
      <div class="card"><div class="zk-line"><span>Paid</span><b>${money(paid)}</b></div>
        <div class="zk-line"><span>Saved, not spent</span><b>${money(s.current - paid)}</b></div>
        <div class="zk-line"><span>Still to find</span><b>${money(s.remaining)}</b></div></div></div>
    <div><div class="card"><div class="card-head"><h3>Costs for ${n} traveller${n === 1 ? '' : 's'}</h3><button class="btn sm soft" data-act="add-cost" data-id="${g.id}">+ Add cost</button></div>
      ${g.trip.items.map((it) => costRow(g, it)).join('') || '<p class="empty">No costs yet. Add one to start your budget.</p>'}
      ${other ? `<div class="zk-line"><span>Paid for costs you removed</span><span>${money(other)}</span></div>` : ''}
      <div class="zk-line total"><span>Total</span><span>${money(cost)}</span></div></div>
      <p class="hint">The starting amounts are estimates. Tap a cost to put in your own quote. ${s.cat ? `Savings come from <b>${esc(s.cat.name)}</b> in your budget, and payments are taken from it.` : 'Update the amount saved in Edit trip.'}</p>
      ${k === KINDS.hajj ? '<p class="hint">Hajj dates follow the Umm al-Qura calendar and can move by a day with the moon sighting. Hajj from Australia is booked through Nusuk, so check its payment deadlines.</p>' : ''}</div></div>`;
}

// ---------- Editing ----------
const seasonStart = (date) => Object.values(HAJJ_START).includes(date);
// Leave at least eight months to save when suggesting a Hajj season.
const defaultDate = (kind) => (kind === 'hajj' ? Object.values(HAJJ_START).find((d) => daysBetween(today(), d) >= 240) || addMonths(today(), 12) : addMonths(today(), 12));
function payByFor(kind, date) { const d = addDays(date, -KINDS[kind].payBefore); return d > today() ? d : date; }

// The new fund joins the savings group, or the first spending group if that was renamed or removed.
async function createFund(name, opening) {
  let group = S.groups.find((x) => !x.isIncome && /saving/i.test(x.name)) || S.groups.find((x) => !x.isIncome);
  if (!group) { group = { id: uid(), name: 'Savings', order: S.groups.length, isIncome: false }; await saveRec('groups', group); }
  const c = {
    id: uid(), groupId: group.id, name, order: S.categories.filter((x) => x.groupId === group.id).length,
    rollover: true, zakatable: true, opening, openingDate: today()
  };
  await saveRec('categories', c);
  return c.id;
}

function tripModal(g, kind) {
  const isNew = !g; kind = g ? g.trip.kind : kind; const k = KINDS[kind] || KINDS.umrah; const isHajj = kind === 'hajj';
  g = g ? clone(g) : { id: uid(), name: k.label, target: 0, targetDate: '', categoryId: 'new', manualCurrent: 0, trip: { kind, date: defaultDate(kind), people: 1, items: [] } };
  if (isNew) g.targetDate = payByFor(kind, g.trip.date);
  const funds = S.categories.filter((c) => c.rollover && !isIncomeCat(c));
  const seasons = Object.entries(HAJJ_START).filter(([, d]) => d > today() || d === g.trip.date);
  const packs = isNew ? k.packages : [];
  openModal(`${modalHead(isNew ? `Plan ${k.label}` : 'Edit trip')}
    <label class="field"><span>Name</span><input id="tr-name" value="${esc(g.name)}" placeholder="e.g. Umrah with Mum"></label>
    <div class="grid2">
      <label class="field"><span>Travellers</span><input id="tr-people" type="number" inputmode="numeric" min="1" max="50" value="${g.trip.people}"></label>
      ${isHajj ? `<label class="field"><span>Hajj season</span><select id="tr-season">${seasons.map(([y, d]) => `<option value="${d}" ${d === g.trip.date ? 'selected' : ''}>${y} (${fmtDate(d, { day: 'numeric', month: 'short' })})</option>`).join('')}<option value="" ${seasonStart(g.trip.date) ? '' : 'selected'}>Another date</option></select></label>`
        : `<label class="field"><span>Departure date</span><input id="tr-date" type="date" value="${g.trip.date}"></label>`}
    </div>
    ${isHajj ? `<label class="field" id="tr-date-wrap" ${seasonStart(g.trip.date) ? 'hidden' : ''}><span>Hajj date</span><input id="tr-date" type="date" value="${g.trip.date}"></label>` : ''}
    <label class="field"><span>Have it all paid by</span><input id="tr-by" type="date" value="${g.targetDate}"></label>
    ${isNew ? `<div class="field-title">Package price per person</div>
      <div class="seg full" id="tr-packs">${packs.map(([label, c], i) => `<button type="button" data-c="${c}" class="${i === (isHajj ? 1 : 0) ? 'active' : ''}">${label}</button>`).join('')}</div>
      <label class="field" style="margin-top:8px"><input id="tr-pack" aria-label="Package price per person" inputmode="decimal" value="${centsInput(packs[isHajj ? 1 : 0][1])}"></label>
      <p class="hint" style="margin:-4px 0 12px">An estimate from Australian prices in December 2026. Put in your own quote if you have one. You can change every cost after this.</p>` : ''}
    <label class="field"><span>Save in</span><select id="tr-cat">
      <option value="new" ${g.categoryId === 'new' ? 'selected' : ''}>A new fund in my budget</option>
      ${funds.map((c) => `<option value="${c.id}" ${c.id === g.categoryId ? 'selected' : ''}>${esc(c.name)} fund</option>`).join('')}
      <option value="" ${g.categoryId ? '' : 'selected'}>Outside this budget</option></select></label>
    <label class="field" id="tr-saved-wrap"><span id="tr-saved-lbl"></span><input id="tr-saved" inputmode="decimal" value="${centsInput(g.manualCurrent)}" placeholder="0.00"></label>
    <div class="modal-actions">${isNew ? '' : '<button class="btn danger" id="tr-del">Delete</button>'}<button class="btn" id="tr-save">${isNew ? 'Create budget' : 'Save'}</button></div>`, {
    onMount(m) {
      const dateEl = $('#tr-date', m); const byEl = $('#tr-by', m); let byTouched = !isNew;
      const syncBy = () => { if (!byTouched && dateEl.value) byEl.value = payByFor(kind, dateEl.value); };
      byEl.onchange = () => { byTouched = true; };
      dateEl.onchange = syncBy;
      if (isHajj) $('#tr-season', m).onchange = (e) => { $('#tr-date-wrap', m).hidden = !!e.target.value; if (e.target.value) { dateEl.value = e.target.value; syncBy(); } };
      const syncFund = () => {
        const v = $('#tr-cat', m).value; $('#tr-saved-wrap', m).hidden = !!v && v !== 'new';
        $('#tr-saved-lbl', m).textContent = v === 'new' ? 'Already saved' : 'Saved so far, including anything already paid';
      };
      $('#tr-cat', m).onchange = syncFund; syncFund();
      $$('#tr-packs button', m).forEach((b) => (b.onclick = () => {
        $$('#tr-packs button', m).forEach((x) => x.classList.toggle('active', x === b)); $('#tr-pack', m).value = centsInput(+b.dataset.c);
      }));
      $('#tr-save', m).onclick = async (e) => {
        const name = $('#tr-name', m).value.trim() || k.label; const people = Math.round(+$('#tr-people', m).value);
        const date = dateEl.value; const by = byEl.value; const saved = Math.max(0, toCents($('#tr-saved', m).value)); let cat = $('#tr-cat', m).value;
        if (!(people >= 1 && people <= 50)) return toast('Enter how many people are going');
        if (!date) return toast('Choose a date');
        if (!by || by > date) return toast('Choose a paid-by date on or before the trip');
        if (isNew) {
          const pack = toCents($('#tr-pack', m).value); if (pack <= 0) return toast('Enter a package price');
          g.trip.items = [[PACKAGE, pack], ...k.extras].map(([n, amount, shared]) => ({ id: uid(), name: n, amount, shared: !!shared }));
        }
        e.target.disabled = true; // a second tap would create a second fund
        if (cat === 'new') cat = await createFund(`${name} fund`, saved);
        Object.assign(g, { name, targetDate: by, categoryId: cat, manualCurrent: cat ? 0 : saved });
        Object.assign(g.trip, { people, date });
        g.target = tripCost(g);
        await saveRec('goals', g); closeModal(); snapshot();
        if (isNew) { S.tripId = g.id; go('trip'); } else rerender();
      };
      $('#tr-del', m) && ($('#tr-del', m).onclick = async () => {
        if (!confirm('Delete this trip? Its fund and payments stay in your budget.')) return;
        await delRec('goals', g.id); closeModal(); go('goals');
      });
    }
  });
}

function costModal(g, item) {
  const isNew = !item; const it = item ? clone(item) : { id: uid(), name: '', amount: 0, shared: false };
  const save = async (items) => { const next = clone(g); next.trip.items = items; next.target = tripCost(next); await saveRec('goals', next); closeModal(); rerender(); };
  openModal(`${modalHead(isNew ? 'Add cost' : 'Edit cost')}
    <label class="field"><span>What is it for?</span><input id="ci-name" value="${esc(it.name)}" placeholder="e.g. Hotel in Madinah"></label>
    <div class="seg full" style="margin-bottom:12px"><button type="button" data-s="" class="${it.shared ? '' : 'active'}">Per person</button><button type="button" data-s="1" class="${it.shared ? 'active' : ''}">For everyone</button></div>
    <label class="field"><span>Amount (AUD)</span><input id="ci-amt" inputmode="decimal" value="${centsInput(it.amount)}" placeholder="0.00"></label>
    <div class="modal-actions">${isNew ? '' : '<button class="btn danger" id="ci-del">Remove</button>'}<button class="btn" id="ci-save">Save</button></div>`, {
    onMount(m) {
      $$('.seg button', m).forEach((b) => (b.onclick = () => { it.shared = !!b.dataset.s; $$('.seg button', m).forEach((x) => x.classList.toggle('active', x === b)); }));
      $('#ci-save', m).onclick = () => {
        const name = $('#ci-name', m).value.trim(); const amount = toCents($('#ci-amt', m).value);
        if (!name || amount <= 0) return toast('Enter a name and amount');
        Object.assign(it, { name, amount });
        save(isNew ? [...g.trip.items, it] : g.trip.items.map((x) => (x.id === it.id ? it : x)));
      };
      $('#ci-del', m) && ($('#ci-del', m).onclick = () => {
        const paid = tripPaid(g, it.id);
        if (paid && !confirm(`${money(paid)} has been paid for this. Remove the cost? The payments stay in your transactions.`)) return;
        save(g.trip.items.filter((x) => x.id !== it.id));
      });
    }
  });
}

export function install() {
  VIEWS.trip = tripView;
  Object.assign(ACTIONS, {
    'add-trip': (el) => tripModal(null, el.dataset.kind),
    'edit-trip': (el) => tripModal(byId(el.dataset.id)),
    'open-trip': (el) => { S.tripId = el.dataset.id; go('trip'); },
    'add-cost': (el) => costModal(byId(el.dataset.id)),
    'edit-cost': (el) => { const g = byId(el.dataset.id); costModal(g, g.trip.items.find((x) => x.id === el.dataset.item)); },
    'pay-cost': (el) => {
      const g = byId(el.dataset.id); const it = g.trip.items.find((x) => x.id === el.dataset.item);
      const amount = Math.max(0, itemCost(g, it) - tripPaid(g, it.id));
      txModal(null, { amount, merchant: it.name, notes: g.name, splits: [{ categoryId: catMap.has(g.categoryId) ? g.categoryId : '', amount }], tripId: g.id, tripItem: it.id });
    },
    'trip-plan': async (el) => {
      const g = byId(el.dataset.id); const { p, each } = tripPace(g);
      await setPlanned(p, g.categoryId, each); toast(`${money(each)} planned for ${p.label}`); rerender(); snapshot();
    }
  });
}
