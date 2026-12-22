// Motion helpers: figures roll and bars slide from their last value to the new one, even though
// each screen is re-rendered from scratch. Everything is skipped when reduced motion is on.
import { money } from './utils.js';

export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const lastNum = new Map();
const lastBar = new Map();
const easeOut = (k) => 1 - Math.pow(1 - k, 4);

// Attributes for a figure that rolls to its new value. Key must be unique per figure, not per value.
export const num = (key, cents) => `<span data-num="${key}" data-cents="${Math.round(cents)}">${money(cents)}</span>`;

export function applyMotion(root) {
  const still = reduceMotion() || document.hidden;

  for (const el of root.querySelectorAll('[data-num]')) {
    const key = el.dataset.num; const end = +el.dataset.cents; const start = lastNum.get(key) ?? 0;
    if (still || start === end) { lastNum.set(key, end); continue; }
    const t0 = performance.now(); const dur = 750;
    const step = (t) => {
      if (!el.isConnected) return; // replaced by a newer render, which carries on from lastNum
      const k = Math.min(1, Math.max(0, (t - t0) / dur)); const v = k === 1 ? end : Math.round(start + (end - start) * easeOut(k));
      lastNum.set(key, v); el.textContent = money(v);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  const moves = [];
  for (const el of root.querySelectorAll('[data-bar]')) {
    const key = el.dataset.bar; const to = el.style.width; const from = lastBar.get(key) ?? '0%';
    lastBar.set(key, to);
    if (still || from === to) continue;
    el.style.transition = 'none'; el.style.width = from; moves.push([el, to]);
  }
  if (moves.length) {
    void root.offsetWidth; // one reflow for the whole batch
    for (const [el, to] of moves) { el.style.transition = ''; el.style.width = to; }
  }
}

// Let a closing sheet slide away. The live modal is already gone; this animates an inert copy.
export function ghostOut(root) {
  const live = root.firstElementChild;
  if (!live || reduceMotion() || document.hidden) return;
  const g = live.cloneNode(true);
  g.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  g.classList.add('leaving'); g.inert = true; g.setAttribute('aria-hidden', 'true');
  g.style.transform = '';
  document.body.appendChild(g);
  const m = g.querySelector('.modal'); const src = live.querySelector('.modal'); if (m && src) m.scrollTop = src.scrollTop;
  setTimeout(() => g.remove(), 260);
}

// Drag a bottom sheet down by its header to dismiss it (phones only).
export function dragToClose(modal, close) {
  const head = modal.querySelector('.modal-head, .a-head'); if (!head) return;
  let y0 = null, dy = 0;
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || matchMedia('(min-width: 640px)').matches) return;
    y0 = e.clientY; dy = 0; head.setPointerCapture(e.pointerId); modal.style.transition = 'none'; modal.style.animation = 'none';
  });
  head.addEventListener('pointermove', (e) => { if (y0 === null) return; dy = Math.max(0, e.clientY - y0); modal.style.transform = `translateY(${dy}px)`; });
  const end = () => {
    if (y0 === null) return; y0 = null; modal.style.transition = '';
    if (dy > 110) close(); else modal.style.transform = '';
  };
  head.addEventListener('pointerup', end); head.addEventListener('pointercancel', end);
}
