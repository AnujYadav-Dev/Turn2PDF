/** Raw RGBA pixels. ImageData fits this shape. */
export interface Pixels { width: number; height: number; data: Uint8ClampedArray }

const luma = (d: Uint8ClampedArray, i: number) => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;

/** Number of pixels whose brightness differs clearly. Infinity when sizes differ. */
export function diffPixels(a: Pixels, b: Pixels, threshold = 24): number {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (Math.abs(luma(a.data, i) - luma(b.data, i)) > threshold) n++;
  }
  return n;
}

/**
 * Same screen content. Deliberately strict: two pages may differ only by a page number,
 * and calling those "the same" could lead to a lost page.
 */
export const isSame = (a: Pixels, b: Pixels) => diffPixels(a, b) <= 12;

/** Looser match for "is this roughly the screen seen earlier?". */
export const isSimilar = (a: Pixels, b: Pixels) => diffPixels(a, b, 40) <= a.width * a.height * 0.02;

/** True when nearly every pixel has one colour, as on a loading screen or a blank page. */
export function isFlat(p: Pixels): boolean {
  const hist = new Uint32Array(256);
  for (let i = 0; i < p.data.length; i += 4) hist[luma(p.data, i)]++;
  let mode = 0;
  for (let v = 1; v < 256; v++) if (hist[v] > hist[mode]) mode = v;
  let far = 0;
  for (let v = 0; v < 256; v++) if (Math.abs(v - mode) > 16) far += hist[v];
  return far <= Math.max(12, p.width * p.height * 0.00002);
}

/** True for an all-black capture, which usually means the page blocks capture. */
export function isBlack(p: Pixels): boolean {
  for (let i = 0; i < p.data.length; i += 4) if (luma(p.data, i) > 8) return false;
  return true;
}

/**
 * Finds the fold between two pages, as a share of the width. Looks near the middle for columns
 * without print, then for a visible fold line or shadow inside them. Falls back to the middle.
 */
export function findFold(p: Pixels): number {
  const from = Math.floor(p.width * 0.4), to = Math.ceil(p.width * 0.6);
  const mean: number[] = [], ink: number[] = [];
  for (let x = from; x < to; x++) {
    let sum = 0, marks = 0, before = -1;
    for (let y = 0; y < p.height; y += 2) {
      const v = luma(p.data, (y * p.width + x) * 4);
      if (before >= 0 && Math.abs(v - before) > 24) marks++;
      before = v; sum += v;
    }
    mean.push(sum / Math.ceil(p.height / 2)); ink.push(marks);
  }
  const mid = Math.round(p.width / 2) - from;
  const quiet = (i: number) => ink[i] <= Math.max(2, p.height * 0.004);
  // The unprinted strip closest to the middle.
  let a = mid;
  for (let d = 0; d < mean.length / 2 && !quiet(a); d++) a = quiet(mid + d) ? mid + d : mid - d;
  if (!quiet(a)) return 0.5;
  let b = a;
  while (a > 0 && quiet(a - 1)) a--;
  while (b < mean.length - 1 && quiet(b + 1)) b++;
  let best = -1, strength = 5;
  for (let i = a + 2; i <= b - 2; i++) {
    const step = Math.abs(mean[i] - mean[i - 1]);
    const dip = Math.min(mean[Math.max(a, i - 6)], mean[Math.min(b, i + 6)]) - mean[i];
    const s = Math.max(step, dip) - Math.abs(i - mid) * 0.02;
    if (s > strength) { strength = s; best = i; }
  }
  const at = best >= 0 ? best : mid >= a && mid <= b ? mid : (a + b) / 2;
  return (from + at) / p.width;
}
