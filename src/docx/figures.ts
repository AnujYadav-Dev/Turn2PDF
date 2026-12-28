import type { Pixels } from '../capture/image';
import type { Rect } from '../types';

/**
 * Finds pictures: larger areas that differ from the paper and hold no recognized text.
 * `lines` are text boxes in the same pixels as the page image.
 */
export function findFigures(p: Pixels, lines: Rect[]): Rect[] {
  const w = Math.min(240, p.width), k = p.width / w, h = Math.max(1, Math.round(p.height / k));
  const at = (x: number, y: number) => (Math.min(p.height - 1, Math.floor((y + 0.5) * k)) * p.width + Math.min(p.width - 1, Math.floor((x + 0.5) * k))) * 4;
  // The most common colour is the paper.
  const votes = new Map<number, number>();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = at(x, y), c = ((p.data[i] >> 4) << 8) | ((p.data[i + 1] >> 4) << 4) | (p.data[i + 2] >> 4); votes.set(c, (votes.get(c) ?? 0) + 1); }
  const [paper] = [...votes].reduce((a, b) => (b[1] > a[1] ? b : a));
  const base = [paper >> 8, (paper >> 4) & 15, paper & 15].map((v) => v * 16 + 8);
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = at(x, y); if (Math.max(...base.map((b, c) => Math.abs(p.data[i + c] - b))) > 28) mask[y * w + x] = 1; }
  for (const l of lines) {
    const pad = l.height * 0.3;
    for (let y = Math.max(0, Math.floor((l.y - pad) / k)); y <= Math.min(h - 1, (l.y + l.height + pad) / k); y++)
      for (let x = Math.max(0, Math.floor((l.x - pad) / k)); x <= Math.min(w - 1, (l.x + l.width + pad) / k); x++) mask[y * w + x] = 0;
  }
  // Joins parts up to two cells apart, then collects connected areas.
  const seen = new Uint8Array(w * h);
  const found: { x1: number; y1: number; x2: number; y2: number }[] = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    const stack = [s], b = { x1: w, y1: h, x2: 0, y2: 0 };
    seen[s] = 1;
    while (stack.length) {
      const c = stack.pop()!, cx = c % w, cy = (c - cx) / w;
      b.x1 = Math.min(b.x1, cx); b.x2 = Math.max(b.x2, cx); b.y1 = Math.min(b.y1, cy); b.y2 = Math.max(b.y2, cy);
      for (let y = Math.max(0, cy - 2); y <= Math.min(h - 1, cy + 2); y++) for (let x = Math.max(0, cx - 2); x <= Math.min(w - 1, cx + 2); x++) { const n = y * w + x; if (mask[n] && !seen[n]) { seen[n] = 1; stack.push(n); } }
    }
    found.push(b);
  }
  // Drops rules, icons, specks and fold shadows.
  const large = found.filter((b) => b.x2 - b.x1 >= w * 0.08 && b.y2 - b.y1 >= h * 0.05);
  for (let i = 0; i < large.length; i++) for (let j = large.length - 1; j > i; j--) {
    const a = large[i], b = large[j];
    if (a.x1 <= b.x2 && b.x1 <= a.x2 && a.y1 <= b.y2 && b.y1 <= a.y2) { large[i] = { x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1), x2: Math.max(a.x2, b.x2), y2: Math.max(a.y2, b.y2) }; large.splice(j, 1); j = large.length; }
  }
  return large.map((b) => {
    const x = Math.floor(b.x1 * k), y = Math.floor(b.y1 * k);
    return { x, y, width: Math.min(p.width, Math.ceil((b.x2 + 1) * k)) - x, height: Math.min(p.height, Math.ceil((b.y2 + 1) * k)) - y };
  }).sort((a, b) => a.y - b.y);
}
