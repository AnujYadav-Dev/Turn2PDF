import { describe, expect, it } from 'vitest';
import { arrange, paragraphs, type RawWord } from '../../src/ocr/layout';
import { findFold, type Pixels } from '../../src/capture/image';

/** Lays out text at x, y with 10 px per letter and lines 20 px high. */
const at = (x: number, y: number, text: string, h = 20): RawWord[] => {
  let cx = x;
  return text.split(' ').map((t) => { const w = { text: t, box: { x: cx, y, width: t.length * 10, height: h } }; cx += t.length * 10 + 8; return w; });
};
const read = (lines: RawWord[][]) => { const r = arrange(lines); return paragraphs(r.words, r.lines); };

describe('reading order', () => {
  it('reads the left column before the right one when lines were joined', () => {
    const rows = ['one two three four', 'five six seven now', 'eight nine ten yes'];
    const text = read(rows.map((r, i) => [...at(0, i * 30, `L ${r}`), ...at(300, i * 30, `R ${r}`)]));
    expect(text).toBe(['L', 'R'].map((s) => rows.map((r) => `${s} ${r}`).join(' ')).join('\n\n'));
  });
  it('keeps a heading above both columns and a longer column whole', () => {
    const lines = [at(0, 0, 'A wide heading over both of the columns here', 34)];
    for (let i = 0; i < 4; i++) lines.push([...at(0, 60 + i * 30, `left words are number${i}`), ...(i < 3 ? at(300, 60 + i * 30, `right words are number${i}`) : [])]);
    const t = read(lines);
    expect(t.startsWith('A wide heading over both of the columns here\n\nleft words')).toBe(true);
    expect(t.indexOf('left words are number3')).toBeLessThan(t.indexOf('right words are number0'));
  });
  it('does not tear tables apart', () => {
    const t = read([['Name', 'Price'], ['Tea', '10'], ['Milk', '20'], ['Rice', '30']].map(([a, b], i) => [...at(0, i * 30, a), ...at(300, i * 30, b)]));
    expect(t.replace(/\n+/g, ' ')).toBe('Name Price Tea 10 Milk 20 Rice 30');
  });
  it('separates paragraphs by space, indent and short last lines', () => {
    expect(read([at(0, 0, 'aaaa bbbb cccc dddd'), at(0, 30, 'eeee ffff gggg hhhh'), at(0, 90, 'iiii jjjj kkkk llll')])).toBe('aaaa bbbb cccc dddd eeee ffff gggg hhhh\n\niiii jjjj kkkk llll');
    expect(read([at(0, 0, 'aaaa bbbb cccc dddd'), at(0, 30, 'eeee'), at(0, 60, 'iiii jjjj kkkk llll')])).toBe('aaaa bbbb cccc dddd eeee\n\niiii jjjj kkkk llll');
    expect(read([at(0, 0, 'aaaa bbbb cccc dddd'), at(30, 30, 'eeee ffff gggg hh'), at(0, 60, 'iiii jjjj kkkk llll')])).toBe('aaaa bbbb cccc dddd\n\neeee ffff gggg hh iiii jjjj kkkk llll');
  });
  it('joins words split by a hyphen', () => expect(read([at(0, 0, 'this is an exam-'), at(0, 30, 'ple of splitting')])).toBe('this is an example of splitting'));
  it('handles empty pages', () => expect(read([])).toBe(''));
});

describe('findFold', () => {
  const page = (w = 1000, h = 400): Pixels => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) });
  const fill = (p: Pixels, x1: number, x2: number, v: number, rows = (_: number) => true) => { for (let y = 0; y < p.height; y++) if (rows(y)) for (let x = x1; x < x2; x++) p.data.set([v, v, v], (y * p.width + x) * 4); return p; };
  const print = (y: number) => y % 20 < 10;
  it('uses the middle when nothing marks the fold', () => expect(findFold(fill(fill(page(), 50, 440, 0, print), 560, 950, 0, print))).toBeCloseTo(0.5, 2));
  it('finds an off-centre fold line', () => expect(findFold(fill(fill(fill(page(), 50, 430, 0, print), 560, 950, 0, print), 470, 473, 200))).toBeCloseTo(0.471, 2));
  it('never cuts through print', () => { const f = findFold(fill(fill(page(), 50, 530, 0, print), 580, 950, 0, print)) * 1000; expect(f).toBeGreaterThanOrEqual(530); expect(f).toBeLessThanOrEqual(580); });
});
