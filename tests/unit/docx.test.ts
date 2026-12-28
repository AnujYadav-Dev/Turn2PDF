import { strFromU8, unzipSync } from 'fflate';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { Pixels } from '../../src/capture/image';
import { buildDocx, verifyDocx, type DocxPage } from '../../src/docx/build';
import { bodyHeight, pageBlocks } from '../../src/docx/content';
import { findFigures } from '../../src/docx/figures';
import type { OcrResult } from '../../src/types';

const ocr = (rows: { t: string; y: number; h?: number; par?: number; x?: number }[]): OcrResult => ({
  width: 600, height: 800, confidence: 90, lines: rows.map((r) => ({ par: r.par, box: { x: r.x ?? 40, y: r.y, width: 500, height: r.h ?? 20 } })),
  words: rows.flatMap((r, line) => r.t.split(' ').map((text, i) => ({ text, line, box: { x: (r.x ?? 40) + i * 60, y: r.y, width: 50, height: r.h ?? 20 } }))),
});

it('makes headings, joins lines and places pictures between the right paragraphs', () => {
  const page = ocr([{ t: 'Big title', y: 40, h: 44, par: 0 }, { t: 'first line of an exam-', y: 120, par: 1 }, { t: 'ple goes on', y: 150, par: 1 }, { t: 'after the picture', y: 500, par: 2 }]);
  const fig = { x: 50, y: 200, width: 400, height: 250 };
  expect(pageBlocks(page, [fig], bodyHeight([page]))).toEqual([
    { kind: 'text', text: 'Big title', level: 1 }, { kind: 'text', text: 'first line of an example goes on', level: 0 }, { kind: 'picture', rect: fig }, { kind: 'text', text: 'after the picture', level: 0 },
  ]);
});

it('finds paragraphs in pages saved by the first version', () => {
  const page = ocr([{ t: 'one two', y: 40 }, { t: 'three four', y: 70 }, { t: 'five six', y: 160 }]);
  expect(pageBlocks(page, [], 20).map((b) => b.kind === 'text' && b.text)).toEqual(['one two three four', 'five six']);
});

it('finds pictures and ignores text, rules and coloured paper', () => {
  const p: Pixels = { width: 600, height: 800, data: new Uint8ClampedArray(600 * 800 * 4) };
  const fill = (x1: number, y1: number, x2: number, y2: number, c: number[]) => { for (let y = y1; y < y2; y++) for (let x = x1; x < x2; x++) p.data.set([...c, 255], (y * 600 + x) * 4); };
  fill(0, 0, 600, 800, [250, 240, 215]);
  fill(40, 60, 540, 80, [10, 10, 10]);   // recognized text
  fill(40, 100, 560, 103, [0, 0, 0]);    // rule
  fill(100, 300, 400, 500, [30, 90, 160]);
  const f = findFigures(p, [{ x: 40, y: 60, width: 500, height: 20 }]);
  expect(f).toHaveLength(1);
  for (const [got, want] of [[f[0].x, 100], [f[0].y, 300], [f[0].width, 300], [f[0].height, 200]]) expect(Math.abs(got - want)).toBeLessThan(6);
});

const pages: DocxPage[] = [
  { label: '1', blocks: [{ kind: 'text', text: 'Fish & <chips> "now"\u0007', level: 1 }, { kind: 'text', text: 'Plain text.', level: 0 }] },
  { label: '2', blocks: [] },
  { label: '3', blocks: [{ kind: 'text', text: 'भारत की पुस्तक', level: 0 }] },
];
const want = [{ label: '1', words: ['Fish', '&', '<chips>', '"now"', 'Plain', 'text.'], failed: false }, { label: '2', words: [], failed: false }, { label: '3', words: ['भारत', 'की', 'पुस्तक'], failed: false }];

it('writes a Word file that reads back exactly', () => {
  const file = buildDocx('Tea & <Milk>', 'hin', pages);
  expect(verifyDocx(file, want)).toEqual({ state: 'searchable', failedPages: [] });
  const xml = strFromU8(unzipSync(file)['word/document.xml']);
  expect(xml.match(/pageBreakBefore/g)).toHaveLength(2);
  expect(xml).not.toContain('\u0007');
  mkdirSync('test-output', { recursive: true });
  writeFileSync('test-output/unit.docx', file);
});

it('reports missing text, failed pages and missing pages', () => {
  const file = buildDocx('x', 'eng', pages);
  expect(verifyDocx(file, [{ ...want[0], words: [...want[0].words, 'lost'] }, want[1], want[2]])).toEqual({ state: 'partial', failedPages: ['1'] });
  expect(verifyDocx(file, [want[0], { ...want[1], failed: true }, want[2]]).failedPages).toEqual(['2']);
  expect(() => verifyDocx(file, want.slice(0, 2))).toThrow('3 pages instead of 2');
});
