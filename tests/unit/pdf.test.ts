import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildPdf, type PdfPageInput } from '../../src/pdf/build';
import { verifyPdf } from '../../src/pdf/verify';
import { rateSharpness } from '../../src/ocr/ocr';
import type { OcrResult } from '../../src/types';

const W = 600, H = 800;
const raw = deflateSync(Buffer.concat(Array.from({ length: H }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(W * 3, 240)]))));

function ocr(...lines: string[]): OcrResult {
  const r: OcrResult = { width: W, height: H, words: [], lines: [], confidence: 90 };
  lines.forEach((l, i) => {
    r.lines.push({ box: { x: 50, y: 60 + i * 40, width: 500, height: 24 } });
    let x = 50;
    for (const text of l.split(' ')) { r.words.push({ text, line: i, box: { x, y: 60 + i * 40, width: text.length * 12, height: 20 } }); x += text.length * 12 + 10; }
  });
  return r;
}
const input = (o?: OcrResult): PdfPageInput => ({ image: { kind: 'raw', bytes: raw }, width: W, height: H, scale: 1.25, ocr: o });
const expected = (label: string, o?: OcrResult) => ({ label, width: W, height: H, ocr: 'done' as const, result: o });
const open = (bytes: Uint8Array) => getDocument({ data: bytes.slice(), verbosity: 0 }).promise;

it('writes text that can be read back in any script, with the right page size', async () => {
  const pages = [ocr('Hello searchable world', 'second line'), ocr('हिन्दी पाठ क्षेत्र', 'Größe élève ñ — “quoted”')];
  const bytes = await buildPdf('Test', 2, async (i) => input(pages[i]));
  mkdirSync('test-output', { recursive: true });
  writeFileSync('test-output/unit.pdf', bytes);
  const pdf = await open(bytes);
  const view = (await pdf.getPage(1)).getViewport({ scale: 1 });
  expect([view.width, view.height]).toEqual([360, 480]);
  const items = (await (await pdf.getPage(1)).getTextContent()).items as { str: string; transform: number[]; width: number }[];
  expect(items.map((x) => x.str).join('').replace(/\s+/g, ' ')).toContain('Hello searchable world');
  const first = items.find((x) => x.str.startsWith('Hello'))!;
  expect(first.transform[4]).toBeCloseTo(50 * 0.6, 1);
  expect(await verifyPdf(pdf as never, pages.map((p, i) => expected(String(i + 1), p)))).toMatchObject({ state: 'searchable', failedPages: [] });
});

it('never calls a PDF searchable when text is missing', async () => {
  const pdf = await open(await buildPdf('Test', 2, async (i) => input(i ? undefined : ocr('Only page one'))));
  expect((await verifyPdf(pdf as never, [expected('1', ocr('Only page one')), expected('2', ocr('Lost text here'))])).state).toBe('partial');
  expect((await verifyPdf(pdf as never, [expected('1', ocr('Completely different')), expected('2', ocr('Lost text here'))])).state).toBe('none');
});

it('lists pages without text separately', async () => {
  const pdf = await open(await buildPdf('Test', 2, async (i) => input(i ? undefined : ocr('Some text'))));
  expect(await verifyPdf(pdf as never, [expected('1', ocr('Some text')), expected('2', ocr())])).toEqual({ state: 'searchable', pageCount: 2, failedPages: [], textlessPages: ['2'] });
});

it('refuses a PDF with missing pages', async () => {
  const pdf = await open(await buildPdf('Test', 1, async () => input()));
  await expect(verifyPdf(pdf as never, [expected('1'), expected('2')])).rejects.toThrow('1 pages instead of 2');
});

it('rates sharpness from text height', () => {
  const at = (h: number) => { const r = ocr('Hello There World'); r.words.forEach((w) => (w.box.height = h)); return rateSharpness(r).rating; };
  expect([at(20), at(12), at(6)]).toEqual(['good', 'fair', 'poor']);
  expect(rateSharpness(ocr()).rating).toBe('none');
});

it('builds and reads back a 300-page book', async () => {
  const noise = new Uint8Array(600_000).map((_, i) => (i * 7919) & 255);
  const bytes = await buildPdf('Long', 300, async (i) => ({ ...input(ocr(`Page ${i + 1}`)), image: { kind: 'jpeg', bytes: noise } }));
  const pdf = await open(bytes);
  expect(pdf.numPages).toBe(300);
  expect((await verifyPdf(pdf as never, Array.from({ length: 300 }, (_, i) => expected(String(i + 1), ocr(`Page ${i + 1}`))))).state).toBe('searchable');
}, 60_000);
