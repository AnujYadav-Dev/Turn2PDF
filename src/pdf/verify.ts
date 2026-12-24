import type { OcrResult, Verification } from '../types';

export interface ExpectedPage { label: string; width: number; height: number; ocr: 'done' | 'failed' | 'pending'; result?: OcrResult }

const clean = (s: string) => s.normalize('NFC').replace(/\s+/g, '');

interface PdfLike {
  numPages: number;
  getPage(n: number): Promise<{ getViewport(o: { scale: number }): { width: number; height: number }; getTextContent(): Promise<{ items: unknown[] }> }>;
}

/** Reads the finished PDF back and compares its text with what was recognized. */
export async function verifyPdf(pdf: PdfLike, expected: ExpectedPage[]): Promise<Verification> {
  if (pdf.numPages !== expected.length) throw new Error(`The PDF has ${pdf.numPages} pages instead of ${expected.length}.`);
  const failedPages: string[] = [], textlessPages: string[] = [];
  let good = 0;
  for (let i = 0; i < expected.length; i++) {
    const want = expected[i];
    const page = await pdf.getPage(i + 1);
    const view = page.getViewport({ scale: 1 });
    if (Math.abs(view.width / view.height - want.width / want.height) > 0.01) throw new Error(`Page ${want.label} has the wrong shape in the PDF.`);
    if (want.ocr !== 'done') { failedPages.push(want.label); continue; }
    const text = clean((want.result?.words ?? []).map((w) => w.text).join(''));
    if (!text) { textlessPages.push(want.label); continue; }
    const found = clean((await page.getTextContent()).items.map((x) => (x as { str?: string }).str ?? '').join(''));
    if (sameLetters(text, found)) good++; else failedPages.push(want.label);
  }
  return { state: good === 0 ? 'none' : failedPages.length ? 'partial' : 'searchable', pageCount: pdf.numPages, failedPages, textlessPages };
}

/** Readers may reorder columns, so letters are compared by count. 1% may differ. */
function sameLetters(a: string, b: string): boolean {
  const count = new Map<string, number>();
  for (const ch of a) count.set(ch, (count.get(ch) ?? 0) + 1);
  for (const ch of b) count.set(ch, (count.get(ch) ?? 0) - 1);
  let off = 0;
  for (const v of count.values()) off += Math.abs(v);
  return off <= a.length * 0.02;
}
