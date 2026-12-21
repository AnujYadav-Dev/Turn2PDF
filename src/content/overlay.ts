import type { Rect } from '../types';
import { clickableFrom, describe, labelOf } from './controls';
import type { ContentEvent } from './messages';

const send = (e: ContentEvent) => void chrome.runtime.sendMessage(e).catch(() => {});
const viewport = () => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio });
let cleanup: (() => void) | null = null;

export function clearOverlay() { cleanup?.(); cleanup = null; }

const CSS_TEXT = `
:host{all:initial}
*{box-sizing:border-box;font:500 13px/1.4 system-ui,sans-serif}
.layer{position:fixed;inset:0;cursor:crosshair;touch-action:none;outline:none}
.box{position:absolute;outline:2px solid #4f56d3;box-shadow:0 0 0 100vmax rgba(15,23,42,.5);cursor:move}
.h{position:absolute;width:12px;height:12px;background:#fff;border:2px solid #4f56d3;border-radius:3px;transform:translate(-50%,-50%)}
.size{position:absolute;left:0;top:-28px;padding:2px 8px;border-radius:6px;background:#1e2340;color:#fff;white-space:nowrap;font-variant-numeric:tabular-nums}
.size.in{top:6px;left:6px}
.bar{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);display:flex;gap:8px;align-items:center;padding:8px 8px 8px 14px;border-radius:12px;background:#fff;color:#1e293b;box-shadow:0 8px 28px rgba(15,23,42,.3);cursor:default;max-width:95vw}
button{border:1px solid #cbd5e1;background:#fff;color:#1e293b;border-radius:8px;padding:6px 12px;cursor:pointer}
button:focus-visible{outline:2px solid #4f56d3;outline-offset:2px}
button.p{background:#4348c8;border-color:#4348c8;color:#fff}
button:disabled{opacity:.45;cursor:default}
.hover{position:fixed;outline:3px solid #4f56d3;outline-offset:2px;border-radius:4px;background:rgba(79,86,211,.18);pointer-events:none;display:none}
.tag{position:fixed;padding:3px 8px;border-radius:6px;background:#1e2340;color:#fff;pointer-events:none;display:none;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dim{pointer-events:none}
.dim .bar{pointer-events:auto}
@media (prefers-color-scheme:dark){.bar{background:#1e2230;color:#e2e8f0}button{background:#2a3040;color:#e2e8f0;border-color:#475069}}
`;

function mount(html: string) {
  clearOverlay();
  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${CSS_TEXT}</style>${html}`;
  document.documentElement.append(host);
  return { host, root };
}

/** Lets the user draw, move and resize one rectangle. */
export function startSelection(initial: Rect | undefined, hint: string) {
  const { host, root } = mount(`<div class="layer" tabindex="0" role="application" aria-label="Select an area" style="pointer-events:auto">
    <div class="box" hidden><span class="size"></span></div>
    <div class="bar"><span class="hint"></span><button class="r" type="button">Reselect</button><button class="p" type="button">Confirm</button></div></div>`);
  const $ = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;
  const layer = $('.layer'), box = $('.box'), size = $('.size'), confirm = $<HTMLButtonElement>('.p');
  $('.hint').textContent = hint;
  const EDGES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  for (const e of EDGES) {
    const h = document.createElement('i');
    h.className = 'h'; h.dataset.e = e; h.style.cursor = `${e}-resize`;
    h.style.left = e.includes('w') ? '0' : e.includes('e') ? '100%' : '50%';
    h.style.top = e.includes('n') ? '0' : e.includes('s') ? '100%' : '50%';
    box.append(h);
  }
  let rect: Rect | null = initial && initial.x + initial.width <= innerWidth && initial.y + initial.height <= innerHeight ? { ...initial } : null;
  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  const render = (notify = true) => {
    box.hidden = !rect;
    confirm.disabled = !rect || rect.width < 40 || rect.height < 40;
    if (!rect) return;
    Object.assign(box.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    size.textContent = `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
    size.classList.toggle('in', rect.y < 32);
    if (notify) send({ type: 'fb:selection', rect, viewport: viewport(), done: false });
  };
  let drag: { mode: string; x: number; y: number; from: Rect } | null = null;
  layer.addEventListener('pointerdown', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.bar') || e.button !== 0) return;
    e.preventDefault(); layer.focus(); layer.setPointerCapture(e.pointerId);
    const mode = t.dataset.e ?? (t.closest('.box') ? 'move' : 'new');
    if (mode === 'new') rect = { x: e.clientX, y: e.clientY, width: 0, height: 0 };
    drag = { mode, x: e.clientX, y: e.clientY, from: { ...rect! } };
  });
  layer.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const { mode, from } = drag;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (mode === 'move') {
      rect = { ...from, x: clamp(from.x + dx, 0, innerWidth - from.width), y: clamp(from.y + dy, 0, innerHeight - from.height) };
    } else {
      let x1 = from.x, y1 = from.y, x2 = from.x + from.width, y2 = from.y + from.height;
      if (mode === 'new') { x2 += dx; y2 += dy; }
      else {
        if (mode.includes('w')) x1 += dx;
        if (mode.includes('e')) x2 += dx;
        if (mode.includes('n')) y1 += dy;
        if (mode.includes('s')) y2 += dy;
      }
      [x1, x2] = [clamp(x1, 0, innerWidth), clamp(x2, 0, innerWidth)].sort((a, b) => a - b);
      [y1, y2] = [clamp(y1, 0, innerHeight), clamp(y2, 0, innerHeight)].sort((a, b) => a - b);
      rect = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    }
    render();
  });
  const end = () => { drag = null; };
  layer.addEventListener('pointerup', end);
  layer.addEventListener('pointercancel', end);
  const accept = () => { if (rect && !confirm.disabled) { const r = rect; clearOverlay(); send({ type: 'fb:selection', rect: r, viewport: viewport(), done: true }); } };
  layer.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { clearOverlay(); send({ type: 'fb:select-cancelled' }); }
    else if (e.key === 'Enter' && !(e.target as HTMLElement).closest('button')) accept();
    else if (rect && e.key.startsWith('Arrow')) {
      const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0, dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      if (e.shiftKey) { rect.width = clamp(rect.width + dx, 1, innerWidth - rect.x); rect.height = clamp(rect.height + dy, 1, innerHeight - rect.y); }
      else { rect.x = clamp(rect.x + dx, 0, innerWidth - rect.width); rect.y = clamp(rect.y + dy, 0, innerHeight - rect.height); }
      render();
    } else return;
    e.preventDefault(); e.stopPropagation();
  });
  $('.r').addEventListener('click', () => { rect = null; render(); layer.focus(); });
  confirm.addEventListener('click', accept);
  const onResize = () => { rect = null; render(); };
  addEventListener('resize', onResize);
  cleanup = () => { removeEventListener('resize', onResize); host.remove(); };
  render(false);
  layer.focus({ preventScroll: true });
}

/** Highlights controls under the mouse; one click picks a control without pressing it. */
export function startPicker(label: string) {
  const top = window === window.top;
  const { host, root } = mount(`<div class="dim"><div class="hover"></div><div class="tag"></div>${top ? '<div class="bar"><span class="hint"></span><button type="button">Cancel</button></div>' : ''}</div>`);
  const hover = root.querySelector<HTMLElement>('.hover')!, tag = root.querySelector<HTMLElement>('.tag')!;
  if (top) {
    root.querySelector('.hint')!.textContent = `Click the ${label} button in the flipbook`;
    root.querySelector('button')!.addEventListener('click', () => { clearOverlay(); send({ type: 'fb:pick-cancelled' }); });
  }
  const under = (e: Event) => {
    const t = e.composedPath()[0];
    return t instanceof Element && t !== host && !host.contains(t) && !(t instanceof HTMLIFrameElement) ? clickableFrom(t) : null;
  };
  const move = (e: MouseEvent) => {
    const el = under(e);
    hover.style.display = tag.style.display = el ? 'block' : 'none';
    if (!el) return;
    const r = el.getBoundingClientRect();
    const big = r.width * r.height > innerWidth * innerHeight * 0.25;
    const b = big ? { x: e.clientX - 16, y: e.clientY - 16, width: 32, height: 32 } : r;
    Object.assign(hover.style, { left: `${b.x}px`, top: `${b.y}px`, width: `${b.width}px`, height: `${b.height}px` });
    tag.textContent = big ? 'This point' : labelOf(el) || el.tagName.toLowerCase();
    Object.assign(tag.style, { left: `${Math.min(b.x, innerWidth - 140)}px`, top: `${b.y > 40 ? b.y - 34 : b.y + b.height + 8}px` });
  };
  const leave = () => { hover.style.display = tag.style.display = 'none'; };
  const block = (e: Event) => { if (under(e)) { e.preventDefault(); e.stopImmediatePropagation(); } };
  const pick = (e: MouseEvent) => {
    const el = under(e);
    if (!el) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const control = describe(el, e.clientX, e.clientY);
    clearOverlay();
    send({ type: 'fb:picked', control });
  };
  const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); clearOverlay(); send({ type: 'fb:pick-cancelled' }); } };
  const blocked = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'dblclick'];
  addEventListener('mousemove', move, true);
  document.addEventListener('mouseleave', leave);
  addEventListener('click', pick, true);
  addEventListener('keydown', key, true);
  for (const t of blocked) addEventListener(t, block, { capture: true, passive: false });
  cleanup = () => {
    removeEventListener('mousemove', move, true);
    document.removeEventListener('mouseleave', leave);
    removeEventListener('click', pick, true);
    removeEventListener('keydown', key, true);
    for (const t of blocked) removeEventListener(t, block, { capture: true });
    host.remove();
  };
}
