import { createWorker, PSM, type Worker } from 'tesseract.js';
import type { OcrResult, Rect } from '../types';
import { arrange, paragraphs, type RawWord } from './layout';
import { getLanguage } from '../store/db';
import { languageName } from './languages';

const url = (p: string) => chrome.runtime.getURL(p);

export async function openOcr(language: string): Promise<Worker> {
  const data = language === 'eng' ? undefined : await getLanguage(language);
  if (language !== 'eng' && !data) throw new Error(`The ${languageName(language)} language file is not downloaded.`);
  // The library does not reject when start-up fails, so its error handler has to.
  let fail: (e: Error) => void = () => {};
  const failed = new Promise<never>((_, reject) => { fail = reject; });
  failed.catch(() => {});
  const loaded = ['eng'];
  const worker = await Promise.race([failed, createWorker(loaded, 1, {
    workerPath: url('ocr/worker.min.js'), corePath: url('ocr'), langPath: url('ocr/lang'), workerBlobURL: false, gzip: true, cacheMethod: 'none',
    errorHandler: (e: unknown) => fail(new Error(`Text recognition could not start: ${e}`)),
  })]);
  if (!data) return worker;
  try {
    // Tesseract.js 7 passes in-memory language data to its start-up call by mistake.
    // Writing the file ourselves and marking it as loaded avoids that path.
    await worker.FS('writeFile', [`./${language}.traineddata`, data]);
    loaded.push(language);
    await worker.reinitialize(language, 1);
    return worker;
  } catch (e) {
    await worker.terminate();
    throw new Error(`The ${languageName(language)} language file could not be used: ${e}`);
  }
}

/** Working copy for recognition: larger, grey, more contrast, dark text on light. The saved page is not touched. */
async function prepare(image: Blob): Promise<{ canvas: OffscreenCanvas; factor: number; width: number; height: number }> {
  const bmp = await createImageBitmap(image);
  const { width, height } = bmp;
  const factor = Math.max(1, Math.min(3, 2400 / Math.min(width, height), 4200 / Math.max(width, height)));
  const canvas = new OffscreenCanvas(Math.round(width * factor), Math.round(height * factor));
  const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) {
    const v = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
    d[i] = v; hist[v]++; sum += v;
  }
  const n = d.length / 4;
  const at = (share: number) => { let c = 0; for (let v = 0; v < 256; v++) { c += hist[v]; if (c >= n * share) return v; } return 255; };
  const lo = at(0.005), hi = Math.max(lo + 1, at(0.995));
  const invert = sum / n < 110;
  for (let i = 0; i < d.length; i += 4) {
    let v = Math.min(255, Math.max(0, ((d[i] - lo) * 255) / (hi - lo)));
    if (invert) v = 255 - v;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return { canvas, factor, width, height };
}

export async function recognizePage(worker: Worker, image: Blob): Promise<OcrResult> {
  const { canvas, factor, width, height } = await prepare(image);
  const png = await canvas.convertToBlob({ type: 'image/png' });
  const box = (b: { x0: number; y0: number; x1: number; y1: number }): Rect =>
    ({ x: b.x0 / factor, y: b.y0 / factor, width: (b.x1 - b.x0) / factor, height: (b.y1 - b.y0) / factor });
  let found: RawWord[][] = [];
  let score = 0, count = 0, weak = 0;
  // Automatic layout keeps columns and pictures apart. It can miss very sparse pages, so those get a second look.
  for (const mode of [PSM.AUTO, PSM.SINGLE_BLOCK]) {
    await worker.setParameters({ tessedit_pageseg_mode: mode });
    const { data } = await worker.recognize(png, {}, { blocks: true, text: false });
    found = []; score = count = weak = 0;
    for (const block of data.blocks ?? []) for (const par of block.paragraphs) for (const line of par.lines) {
      const words = line.words.filter((w) => w.text.trim());
      // Very low scores are pictures or decoration read as letters.
      const good = words.filter((w) => w.confidence >= 25);
      if (!good.length) continue;
      found.push(good.map((w) => ({ text: w.text.trim(), box: box(w.bbox) })));
      for (const w of good) { score += w.confidence; count++; if (w.confidence < 60) weak++; }
    }
    if (count) break;
  }
  return { width, height, ...arrange(found), confidence: count ? score / count : 0, doubt: count ? weak / count : 0 };
}

/** Text that should be checked by a person: weak overall, or many weak words. */
export const isDoubtful = (r?: OcrResult) => !!r && r.words.length > 0 && (r.confidence < 75 || (r.doubt ?? 0) > 0.2);

export type Sharpness = { rating: 'good' | 'fair' | 'poor' | 'none'; height: number; confidence: number };

/** Rates the original capture, before any enlargement. */
export function rateSharpness(r: OcrResult): Sharpness {
  // Words with tall letters show the real text height; "are" or "on" would read low.
  const tall = r.words.filter((w) => /[A-Zbdfhklt0-9\u0900-\u097f]/.test(w.text) && w.text.length > 1).map((w) => w.box.height).sort((a, b) => a - b);
  const height = tall.length ? tall[Math.floor(tall.length / 2)] : 0;
  const rating = r.words.length < 3 || !height ? 'none' : height < 9 || r.confidence < 55 ? 'poor' : height < 14 || r.confidence < 75 ? 'fair' : 'good';
  return { rating, height: Math.round(height), confidence: Math.round(r.confidence) };
}

/** Plain text in reading order, one paragraph at a time. */
export const plainText = (r: OcrResult) => paragraphs(r.words, r.lines);
