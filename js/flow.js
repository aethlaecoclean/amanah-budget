// The share flow: this period's income as a stream that divides into the shares you planned.
// Pipe thickness = planned share. The liquid inside shows how much has been spent or set aside.
import { esc, money } from './utils.js';
import { reduceMotion } from './motion.js';

const lastFill = new Map();
const pulses = new Set();
let stop = null;

export const pulse = (id) => pulses.add(id);

export function flowHtml(rows, total) {
  return `<div class="flow" id="flow" role="group" aria-label="How your income is shared">
    <canvas aria-hidden="true"></canvas>
    <ul class="flow-out">${rows.map((r, i) => `<li style="flex-grow:${Math.max(0.02, r.planned / (total || 1)).toFixed(4)}">
      <button data-i="${i}" ${r.group ? `data-act="go-group" data-group="${esc(r.group)}"` : 'data-act="go-budget"'}><b>${esc(r.label)}</b><small>${r.free ? money(r.planned) : `${money(r.used)} of ${money(r.planned)}`}</small></button></li>`).join('')}</ul>
  </div>`;
}

export function mountFlow(rows, total) {
  stop?.(); stop = null;
  const box = document.getElementById('flow'); if (!box) return;
  const cv = box.querySelector('canvas'); const ctx = cv.getContext('2d'); const btns = [...box.querySelectorAll('button')];
  const still = reduceMotion();
  let W = 0, H = 0, geo = [], hot = -1, raf = 0, seen = true, t0 = performance.now(), prev = t0;

  const items = rows.map((r) => {
    const target = r.free ? 0 : Math.min(1, r.planned > 0 ? Math.max(0, r.used) / r.planned : 1);
    const from = still ? target : lastFill.get(r.id) ?? 0;
    lastFill.set(r.id, target);
    const n = 3 + Math.round((r.planned / (total || 1)) * 26);
    return { r, target, fill: from, glow: pulses.delete(r.id) ? 1 : 0, heat: 0,
      dots: Array.from({ length: n }, () => ({ t: Math.random(), v: Math.random() - 0.5, s: 0.7 + Math.random() * 0.7 })) };
  });

  function layout() {
    const dpr = Math.min(2, devicePixelRatio || 1);
    W = box.clientWidth; H = box.clientHeight; cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { top, left } = box.getBoundingClientRect();
    const rects = btns.map((b) => b.getBoundingClientRect()); const x1 = rects.length ? rects[0].left - left - 6 : W;
    const shares = rows.map((r) => r.planned / (total || 1));
    const scale = Math.min(H * 0.86, ...rects.map((q, i) => (shares[i] > 0 ? (q.height - 3) / shares[i] : Infinity)));
    let y = (H - scale * shares.reduce((a, b) => a + b, 0)) / 2;
    geo = rects.map((q, i) => { const th = Math.max(2, shares[i] * scale); const g = { a: y + (shares[i] * scale) / 2, b: q.top - top + q.height / 2, th, x1 }; y += shares[i] * scale; return g; });
  }

  // y of a pipe at position t (0 = income, 1 = share), offset v across its thickness.
  const yAt = (g, t, v, now, i) => {
    const s = t * t * (3 - 2 * t);
    const sway = still ? 0 : Math.sin(now / 1100 + i * 1.3 + t * 5) * 1.6 * Math.sin(t * Math.PI);
    return g.a + (g.b - g.a) * s + v * (g.th - 1.5) + sway;
  };
  function ribbon(g, to, now, i) {
    const n = Math.max(2, Math.ceil(34 * to));
    ctx.beginPath();
    for (let k = 0; k <= n; k++) { const t = (k / n) * to; ctx.lineTo(t * g.x1, yAt(g, t, -0.5, now, i)); }
    if (to < 1 && g.th > 4) { const xe = to * g.x1; ctx.quadraticCurveTo(xe + Math.min(9, g.th * 0.35), yAt(g, to, 0, now, i), xe, yAt(g, to, 0.5, now, i)); }
    for (let k = n; k >= 0; k--) { const t = (k / n) * to; ctx.lineTo(t * g.x1, yAt(g, t, 0.5, now, i)); }
    ctx.closePath();
  }

  function draw(now) {
    const dt = Math.min(50, now - prev); prev = now;
    const intro = still ? 1 : Math.min(1, (now - t0) / 900); const open = 1 - Math.pow(1 - intro, 3);
    ctx.clearRect(0, 0, W, H);
    items.forEach((it, i) => {
      const g = geo[i]; if (!g) return;
      it.fill += (it.target - it.fill) * (still ? 1 : Math.min(1, dt / 420));
      it.heat += ((hot === i ? 1 : 0) - it.heat) * (still ? 1 : Math.min(1, dt / 110));
      it.glow = Math.max(0, it.glow - dt / 1600);
      ribbon(g, open, now, i);
      if (it.r.free) { ctx.setLineDash([4, 5]); ctx.lineDashOffset = still ? 0 : -now / 60; ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.lineWidth = 1.2; ctx.stroke(); ctx.setLineDash([]); return; }
      ctx.fillStyle = `rgba(255,255,255,${0.15 + it.heat * 0.14})`; ctx.fill();
      const f = Math.min(it.fill, open); if (f < 0.012) return;
      const over = it.r.used > it.r.planned;
      ribbon(g, f, now, i);
      ctx.fillStyle = over ? '#ff8a73' : '#d4ff3a'; ctx.globalAlpha = hot >= 0 && hot !== i ? 0.5 : 1; ctx.fill();
      if (it.glow > 0) { ctx.fillStyle = `rgba(255,255,255,${it.glow * 0.8})`; ctx.fill(); }
      ctx.lineCap = 'round'; ctx.lineWidth = Math.min(2.2, g.th * 0.3); ctx.strokeStyle = 'rgba(16,28,140,.55)';
      for (const d of it.dots) {
        if (!still) { d.t = (d.t + (dt / 5200 / f) * d.s * (1 + it.heat * 1.6 + it.glow * 4)) % 1; }
        const t = d.t * f; const len = 9 / g.x1; if (t + len > f) continue;
        ctx.beginPath(); ctx.moveTo(t * g.x1, yAt(g, t, d.v * 0.78, now, i)); ctx.lineTo((t + len) * g.x1, yAt(g, t + len, d.v * 0.78, now, i)); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    });
  }
  const loop = (now) => { raf = 0; if (!box.isConnected) return stop?.(); draw(now); if (!still && seen && !document.hidden) raf = requestAnimationFrame(loop); };
  const kick = () => { if (!raf) { prev = performance.now(); raf = requestAnimationFrame(loop); } };

  const ro = new ResizeObserver(() => { layout(); kick(); }); ro.observe(box);
  const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) kick(); }); io.observe(box);
  const heat = (i) => { hot = i; btns.forEach((b, k) => b.classList.toggle('dim', i >= 0 && k !== i)); kick(); };
  btns.forEach((b, i) => {
    b.addEventListener('pointerenter', () => heat(i)); b.addEventListener('pointerleave', () => heat(-1));
    b.addEventListener('focus', () => heat(i)); b.addEventListener('blur', () => heat(-1));
  });
  // Hovering a pipe highlights its share too.
  cv.addEventListener('pointermove', (e) => {
    const r = cv.getBoundingClientRect(); const x = e.clientX - r.left; const y = e.clientY - r.top; const now = performance.now();
    heat(geo.findIndex((g, i) => x <= g.x1 && Math.abs(yAt(g, x / g.x1, 0, now, i) - y) <= g.th / 2 + 2));
  });
  cv.addEventListener('pointerleave', () => heat(-1));
  document.addEventListener('visibilitychange', kick);
  stop = () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); document.removeEventListener('visibilitychange', kick); };
}
