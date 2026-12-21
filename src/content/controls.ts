import type { Control } from '../types';

const CLICKABLE = 'button, a[href], [role="button"], input[type="button"], input[type="image"], [onclick], [tabindex]';

export const labelOf = (el: Element) =>
  (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);

/** Labels such as "Next (3 of 40)" change from page to page, so digits are ignored. */
const steady = (label: string) => label.replace(/\d+/g, '#');

/** The control the user meant: the nearest clickable ancestor, or the element itself. */
export function clickableFrom(start: Element): Element {
  const known = start.closest(CLICKABLE);
  if (known && known !== document.body) return known;
  let el: Element = start;
  while (el.parentElement && el.parentElement !== document.body && getComputedStyle(el).cursor === 'pointer' && getComputedStyle(el.parentElement).cursor === 'pointer') el = el.parentElement;
  return el;
}

const unique = (root: ParentNode, sel: string) => { try { return root.querySelectorAll(sel).length === 1; } catch { return false; } };
const looksGenerated = (s: string) => /\d{3,}|[a-f0-9]{8,}|^:/.test(s);

function selectorIn(root: ParentNode, el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id && !looksGenerated(el.id) && unique(root, `#${CSS.escape(el.id)}`)) return `#${CSS.escape(el.id)}`;
  for (const attr of ['data-testid', 'data-action', 'aria-label', 'title', 'name']) {
    const v = el.getAttribute(attr);
    const sel = v && `${tag}[${attr}="${CSS.escape(v)}"]`;
    if (sel && unique(root, sel)) return sel;
  }
  const classes = [...el.classList].filter((c) => !looksGenerated(c) && !/hover|active|focus/i.test(c));
  for (const c of classes) if (unique(root, `${tag}.${CSS.escape(c)}`)) return `${tag}.${CSS.escape(c)}`;
  const parent = el.parentElement;
  const twins = parent ? [...parent.children].filter((x) => x.tagName === el.tagName) : [];
  const own = twins.length > 1 ? `${tag}:nth-of-type(${twins.indexOf(el) + 1})` : tag;
  return parent ? `${selectorIn(root, parent)} > ${own}` : own;
}

export function describe(el: Element, x: number, y: number): Control {
  const selector: string[] = [];
  for (let node: Element | null = el; node; ) {
    const root = node.getRootNode() as Document | ShadowRoot;
    selector.unshift(selectorIn(root, node));
    node = root instanceof ShadowRoot ? root.host : null;
  }
  const box = el.getBoundingClientRect();
  // A page-sized element, such as a canvas, is previewed around the clicked point.
  const small = box.width * box.height < innerWidth * innerHeight * 0.25;
  const shown = small ? { x: box.x, y: box.y, width: box.width, height: box.height } : { x: x - 30, y: y - 30, width: 60, height: 60 };
  let known = true;
  try {
    for (let win: Window = window; win !== win.top; win = win.parent) {
      const f = win.frameElement;
      if (!f) { known = false; break; }
      const r = f.getBoundingClientRect();
      shown.x += r.x + f.clientLeft; shown.y += r.y + f.clientTop;
    }
  } catch { known = false; }
  return {
    box: known ? shown : undefined,
    frameUrl: location.href, selector, tag: el.tagName.toLowerCase(), label: el instanceof HTMLCanvasElement ? '' : labelOf(el),
    point: { x, y }, size: { width: Math.round(box.width), height: Math.round(box.height) },
  };
}

/** Finds the saved control again. A match must still look like the same control. */
export function find(c: Control): Element | null {
  let root: ParentNode | null = document;
  let el: Element | null = null;
  for (const sel of c.selector) {
    try { el = root?.querySelector(sel) ?? null; } catch { el = null; }
    root = el?.shadowRoot ?? null;
  }
  const matches = (e: Element) => e.tagName.toLowerCase() === c.tag && (!c.label || steady(labelOf(e)) === steady(c.label));
  if (el && matches(el)) return el;
  if (c.label) {
    const others = [...document.querySelectorAll(c.tag)].filter(matches);
    if (others.length === 1) return others[0];
  }
  return null;
}

function click(target: Element, x: number, y: number) {
  const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, detail: 1 };
  const pointer = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
  target.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
  target.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
  target.dispatchEvent(new PointerEvent('pointerup', pointer));
  target.dispatchEvent(new MouseEvent('mouseup', base));
  target.dispatchEvent(new MouseEvent('click', base));
}

export const DISABLED = 'The saved button is disabled. This may be the last page.';

/** Returns a reason when the control cannot be used. */
export function press(method: 'element' | 'point' | 'key', direction: 'next' | 'prev', c?: Control): string | null {
  if (method === 'key') {
    const key = direction === 'next' ? 'ArrowRight' : 'ArrowLeft';
    const code = direction === 'next' ? 39 : 37;
    const target = document.activeElement ?? document.body ?? document.documentElement;
    for (const type of ['keydown', 'keyup']) {
      target.dispatchEvent(new KeyboardEvent(type, { key, code: key, keyCode: code, which: code, bubbles: true, cancelable: true, composed: true } as KeyboardEventInit));
    }
    return null;
  }
  if (!c) return 'No button is saved.';
  if (method === 'point') {
    const el = document.elementFromPoint(c.point.x, c.point.y);
    if (!el) return 'Nothing is at the saved button position.';
    click(el, c.point.x, c.point.y);
    return null;
  }
  const el = find(c);
  if (!el) return 'The saved button is no longer on the page.';
  if (el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true') return DISABLED;
  const box = el.getBoundingClientRect();
  click(el, box.x + box.width / 2, box.y + box.height / 2);
  return null;
}
