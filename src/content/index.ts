import type { ContentRequest } from './messages';
import { find, press } from './controls';
import { clearOverlay, startPicker, startSelection } from './overlay';

const w = window as unknown as { __flipbookToPdf?: boolean };

const twoFrames = () => new Promise<void>((ok) => {
  const t = setTimeout(ok, 200);
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); ok(); }));
});

const onScreen = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.width > 40 && r.height > 40 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
};

async function handle(m: ContentRequest): Promise<unknown> {
  switch (m.type) {
    case 'fb:viewport': return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio };
    case 'fb:frames':
      return [...document.querySelectorAll('iframe')].filter(onScreen).map((f) => f.src).filter((s) => /^https?:/.test(s));
    case 'fb:select': startSelection(m.initial, m.hint); return true;
    case 'fb:pick': startPicker(m.label); return true;
    case 'fb:clear': clearOverlay(); await twoFrames(); return true;
    case 'fb:pending':
      return [...document.images].filter((i) => !i.complete && onScreen(i)).length + [...document.querySelectorAll('[aria-busy="true"]')].filter(onScreen).length;
    case 'fb:locate': return !!find(m.control);
    case 'fb:press': return press(m.method, m.direction, m.control);
  }
}

if (!w.__flipbookToPdf) {
  w.__flipbookToPdf = true;
  chrome.runtime.onMessage.addListener((m: ContentRequest, sender, reply) => {
    if (sender.id !== chrome.runtime.id || !m?.type?.startsWith('fb:')) return;
    void handle(m).then(reply);
    return true;
  });
}
