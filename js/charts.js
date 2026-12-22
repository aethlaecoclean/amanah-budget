// Tiny dependency-free charts. HTML bars, SVG rings, and line charts drawn at their real pixel size.
import { esc, money, moneyShort } from './utils.js';
import { reduceMotion } from './motion.js';

export function ring(pctValue, { size = 120, thickness = 12, center = '', sub = '', color = 'var(--primary)', key = '' } = {}) {
  const r = (size - thickness) / 2, c = size / 2, C = 2 * Math.PI * r; const v = Math.max(0, Math.min(100, pctValue));
  return `<svg class="ring" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${esc(center)} ${esc(sub)}">
    <circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="var(--track)" stroke-width="${thickness}"/>
    ${v > 0 ? `<circle class="ring-arc" data-k="${key}" cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${color}" stroke-width="${thickness}" stroke-linecap="round"
      stroke-dasharray="${((v / 100) * C).toFixed(1)} ${C.toFixed(1)}" style="--len:${((v / 100) * C).toFixed(1)}" transform="rotate(-90 ${c} ${c})"/>` : ''}
    <text x="${c}" y="${c + (sub ? 2 : 6)}" text-anchor="middle" class="ring-big">${esc(center)}</text>
    ${sub ? `<text x="${c}" y="${c + 18}" text-anchor="middle" class="ring-small">${esc(sub)}</text>` : ''}
  </svg>`;
}

// Ranked bars, one hue: the length carries the amount. items: [{id, label, value}]
export function ranked(items) {
  const total = items.reduce((s, i) => s + i.value, 0) || 1; const max = Math.max(1, ...items.map((i) => i.value));
  return `<ol class="ranked">${items.map((it) => `<li class="${it.muted ? 'other' : ''}">
    <span class="rk-l">${esc(it.label)}</span><span class="rk-v">${money(it.value)} <small>${Math.round((it.value / total) * 100)}%</small></span>
    <span class="rk-b"><i data-bar="rk-${esc(it.id)}" style="width:${((it.value / max) * 100).toFixed(1)}%"></i></span></li>`).join('')}</ol>`;
}

// One track per row: pale = planned, solid = actual, coral = the part over plan. rows: [{id, label, planned, actual}]
export function plannedVsActual(rows) {
  const max = Math.max(1, ...rows.flatMap((r) => [r.planned, r.actual])); const w = (v) => `${((Math.max(0, v) / max) * 100).toFixed(1)}%`;
  return `<div class="pva">${rows.map((r) => { const over = Math.max(0, r.actual - r.planned); return `
    <div class="pva-row">
      <div class="pva-label"><span>${esc(r.label)}</span><small>${money(r.actual)} of ${money(r.planned)}${over ? ` · <b class="over">${money(over)} over</b>` : ''}</small></div>
      <div class="pva-track"><i class="planned" style="width:${w(r.planned)}"></i><i class="actual" data-bar="pva-${esc(r.id)}" style="width:${w(Math.min(r.actual, r.planned))}"></i>${over ? `<i class="over" style="left:${w(r.planned)};width:${w(over)}"></i>` : ''}</div>
    </div>`; }).join('')}
    <div class="key"><span><i class="planned"></i>Planned</span><span><i class="actual"></i>Actual</span><span><i class="over"></i>Over plan</span></div>
  </div>`;
}

// ---------- Line charts ----------
// spec: { label, series: [{ name, color, area, dash, points: [{ x: number, y: cents }] }], xLabel: (x) => text, height }
const specs = new Map();
const drawn = new Set(); // animate a chart in once, not on every refresh
export function lineChart(id, spec) {
  specs.set(id, spec);
  return `<div class="lc" data-chart="${id}"><svg role="img" aria-label="${esc(spec.label)}"></svg><div class="lc-tip" hidden></div></div>
    <div class="key">${spec.series.map((s) => `<span><i class="line ${s.dash ? 'dash' : ''}" style="--c:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
}

function niceStep(span, n) {
  const raw = span / n; const mag = Math.pow(10, Math.floor(Math.log10(raw))); const k = raw / mag;
  return (k <= 1 ? 1 : k <= 2 ? 2 : k <= 5 ? 5 : 10) * mag;
}

function drawLine(box, id) {
  const spec = specs.get(id); const svg = box.querySelector('svg'); const tip = box.querySelector('.lc-tip');
  const W = box.clientWidth, H = spec.height || (W < 480 ? 210 : 260); if (!W) return;
  const P = { l: 46, r: 10, t: 12, b: 26 };
  const pts = spec.series.flatMap((s) => s.points); const xs = pts.map((p) => p.x); const ys = pts.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs, x0 + 1); const lo = Math.min(0, ...ys), hi = Math.max(100, ...ys);
  const step = niceStep(hi - lo, 4); const y0 = Math.floor(lo / step) * step, y1 = Math.ceil(hi / step) * step;
  const X = (v) => P.l + ((v - x0) / (x1 - x0)) * (W - P.l - P.r); const Y = (v) => H - P.b - ((v - y0) / (y1 - y0)) * (H - P.t - P.b);
  let g = '';
  for (let v = y0; v <= y1 + 1; v += step) g += `<line class="grid ${v === 0 ? 'zero' : ''}" x1="${P.l}" x2="${W - P.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${P.l - 8}" y="${Y(v) + 4}" text-anchor="end">${moneyShort(v)}</text>`;
  const n = W < 480 ? 2 : 4;
  for (let i = 0; i <= n; i++) { const v = Math.round(x0 + ((x1 - x0) * i) / n); g += `<text class="axis" x="${X(v)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === n ? 'end' : 'middle'}">${esc(spec.xLabel(v))}</text>`; }
  const lines = spec.series.map((s) => {
    if (!s.points.length) return '';
    const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(''); const last = s.points[s.points.length - 1];
    return `${s.area ? `<path class="area" d="${d}L${X(last.x)},${Y(0)}L${X(s.points[0].x)},${Y(0)}Z" fill="${s.color}"/>` : ''}
      <path class="ln ${s.dash ? 'dash' : ''}" ${s.dash ? '' : 'pathLength="1"'} d="${d}" stroke="${s.color}"/>
      ${s.dash ? '' : `<circle class="end" cx="${X(last.x)}" cy="${Y(last.y)}" r="4.5" fill="${s.color}"/>`}`;
  }).join('');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', W); svg.setAttribute('height', H);
  svg.innerHTML = `${g}${lines}<g class="cross" visibility="hidden"><line y1="${P.t}" y2="${H - P.b}"/>${spec.series.map((s) => `<circle r="5" fill="${s.color}"/>`).join('')}</g>`;
  box.classList.toggle('draw', !drawn.has(id) && !reduceMotion()); drawn.add(id);

  const cross = svg.querySelector('.cross'); const allX = [...new Set(xs)].sort((a, b) => a - b); let cur = allX.length - 1;
  const show = (i) => {
    cur = Math.max(0, Math.min(allX.length - 1, i)); const x = allX[cur]; const px = X(x);
    cross.setAttribute('visibility', 'visible'); cross.firstElementChild.setAttribute('x1', px); cross.firstElementChild.setAttribute('x2', px);
    const rows = spec.series.map((s, k) => {
      const p = s.points.find((q) => q.x === x); const c = cross.children[k + 1]; c.setAttribute('visibility', p ? 'visible' : 'hidden');
      if (p) { c.setAttribute('cx', px); c.setAttribute('cy', Y(p.y)); }
      return p ? `<div><i style="background:${s.color}"></i><span>${esc(s.name)}</span><b>${money(p.y)}</b></div>` : '';
    }).join('');
    tip.innerHTML = `<small>${esc(spec.xLabel(x))}</small>${rows}`; tip.hidden = false;
    const w = tip.offsetWidth; tip.style.transform = `translate(${Math.max(0, Math.min(W - w, px > W / 2 ? px - w - 14 : px + 14))}px, ${P.t}px)`;
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  const at = (e) => { const x = e.clientX - svg.getBoundingClientRect().left; let b = 0; allX.forEach((v, i) => { if (Math.abs(X(v) - x) < Math.abs(X(allX[b]) - x)) b = i; }); show(b); };
  svg.onpointermove = at; svg.onpointerdown = at; svg.onpointerleave = hide; svg.tabIndex = 0; svg.onblur = hide;
  svg.onfocus = () => { if (svg.matches(':focus-visible')) show(cur); };
  svg.onkeydown = (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); show(cur + (e.key === 'ArrowRight' ? 1 : -1)); } };
}

let watcher = null;
export function mount(root) {
  watcher?.disconnect(); watcher = null;
  const boxes = [...root.querySelectorAll('[data-chart]')]; if (!boxes.length) return;
  const widths = new WeakMap();
  watcher = new ResizeObserver((es) => es.forEach(({ target }) => { if (widths.get(target) === target.clientWidth) return; widths.set(target, target.clientWidth); drawLine(target, target.dataset.chart); }));
  boxes.forEach((b) => watcher.observe(b));
}
