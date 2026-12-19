import { describe, expect, it } from 'vitest';
import { diffPixels, isBlack, isFlat, isSame, isSimilar, type Pixels } from '../../src/capture/image';
import { areaProblem, cropRect, sameViewport, screenIndexes, splitSpread } from '../../src/capture/geometry';
import { uniqueName } from '../../src/store/db';

const page = (w = 800, h = 1000, v = 255): Pixels => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(v) });
const ink = (p: Pixels, x: number, y: number, w: number, h: number) => {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) p.data.set([0, 0, 0], (j * p.width + i) * 4);
  return p;
};

describe('image checks', () => {
  it('sees two pages that differ only in a page number as different', () => {
    const a = ink(ink(page(), 50, 50, 700, 20), 400, 970, 3, 10);
    const b = ink(ink(page(), 50, 50, 700, 20), 403, 970, 6, 3);
    expect(isSame(a, a)).toBe(true);
    expect(isSame(a, b)).toBe(false);
    expect(isSimilar(a, b)).toBe(true);
  });
  it('treats different sizes as different', () => expect(diffPixels(page(10, 10), page(10, 11))).toBe(Infinity));
  it('knows flat, black and printed pages apart', () => {
    expect(isFlat(page())).toBe(true);
    expect(isFlat(ink(page(), 10, 10, 12, 12))).toBe(false);
    expect(isBlack(page(10, 10, 0))).toBe(true);
    expect(isBlack(page())).toBe(false);
  });
});

describe('geometry', () => {
  const viewport = { width: 1000, height: 500, dpr: 2 };
  it('scales a selection to image pixels', () => {
    expect(cropRect({ x: 10, y: 20, width: 300, height: 400 }, viewport, 2000, 1000)).toEqual({ x: 20, y: 40, width: 600, height: 800 });
  });
  it('rejects bad selections', () => {
    expect(areaProblem(undefined)).toBeTruthy();
    expect(areaProblem({ rect: { x: 0, y: 0, width: 10, height: 100 }, viewport })).toMatch(/small/);
    expect(areaProblem({ rect: { x: 900, y: 0, width: 300, height: 100 }, viewport })).toMatch(/outside/);
    expect(areaProblem({ rect: { x: 0, y: 0, width: 1000, height: 500 }, viewport })).toBeNull();
  });
  it('splits spreads without losing a pixel', () => {
    const [l, r] = splitSpread(1001, 700, 0.5);
    expect(l.width + r.width).toBe(1001);
    expect(r.x).toBe(l.width);
  });
  it('maps screens to pages', () => {
    expect(screenIndexes(4, 5, true)).toEqual([4]);
    expect(screenIndexes(2, 5, true)).toEqual([2, 3]);
    expect(screenIndexes(2, 5, false)).toEqual([2]);
  });
  it('notices zoom and size changes', () => {
    expect(sameViewport(viewport, { ...viewport })).toBe(true);
    expect(sameViewport(viewport, { ...viewport, dpr: 2.2 })).toBe(false);
  });
});

it('never reuses a project name', () => {
  expect(uniqueName('Book', ['book', 'Book (2)'])).toBe('Book (3)');
  expect(uniqueName('  ', [])).toBe('Untitled flipbook');
});
