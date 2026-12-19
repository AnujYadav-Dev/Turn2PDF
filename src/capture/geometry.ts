import type { Area, Rect, Viewport } from '../types';

export const MIN_AREA = 40;

/** Converts a CSS-pixel rectangle to whole image pixels, kept inside the image. */
export function cropRect(rect: Rect, viewport: Viewport, imageWidth: number, imageHeight: number): Rect {
  const scale = imageWidth / viewport.width;
  const x = Math.max(0, Math.round(rect.x * scale));
  const y = Math.max(0, Math.round(rect.y * scale));
  return {
    x, y,
    width: Math.min(imageWidth, Math.round((rect.x + rect.width) * scale)) - x,
    height: Math.min(imageHeight, Math.round((rect.y + rect.height) * scale)) - y,
  };
}

export function areaProblem(area: Area | undefined): string | null {
  if (!area) return 'No area is selected yet.';
  const { rect: r, viewport: v } = area;
  if (![r.x, r.y, r.width, r.height].every(Number.isFinite)) return 'The selection is not valid. Select the area again.';
  if (r.width < MIN_AREA || r.height < MIN_AREA) return `The selection is too small. Use at least ${MIN_AREA} × ${MIN_AREA} pixels.`;
  if (r.x < 0 || r.y < 0 || r.x + r.width > v.width + 1 || r.y + r.height > v.height + 1) return 'The selection goes outside the visible page.';
  return null;
}

export function sameViewport(a: Viewport, b: Viewport): boolean {
  return Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1 && Math.abs(a.dpr - b.dpr) < 0.01;
}

/** Book pages covered by one screen: indexes into the project, never past the total. */
export function screenIndexes(next: number, total: number, spread: boolean): number[] {
  return spread && next + 1 < total ? [next, next + 1] : [next];
}

/** Shape that suggests two pages side by side. */
export const looksLikeSpread = (width: number, height: number) => width > height * 1.15;

export function splitSpread(width: number, height: number, at: number): [Rect, Rect] {
  const cut = Math.round(width * Math.min(0.9, Math.max(0.1, at)));
  return [
    { x: 0, y: 0, width: cut, height },
    { x: cut, y: 0, width: width - cut, height },
  ];
}
