import type { PageRecord, Project, WordRecord } from '../types';
import { bodyHeight, pageBlocks } from './content';
import { buildDocx, verifyDocx, type DocxBlock, type DocxPage } from './build';
import { findFigures } from './figures';

const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const JPEG = { best: 0.95, high: 0.9, small: 0.75 };

/** Makes the Word file from saved pages and reads it back. Nothing is captured again. */
export async function exportDocx(project: Project, pages: PageRecord[], progress: (done: number) => void = () => {}, signal?: AbortSignal): Promise<{ blob: Blob } & Pick<WordRecord, 'state' | 'failedPages' | 'size'>> {
  const body = bodyHeight(pages.map((p) => p.ocrResult));
  const out: DocxPage[] = [];
  for (const p of pages) {
    signal?.throwIfAborted();
    const bmp = await createImageBitmap(p.image);
    const canvas = new OffscreenCanvas(bmp.width, bmp.height), ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const full = { x: 0, y: 0, width: canvas.width, height: canvas.height };
    const hasText = !!p.ocrResult?.words.length;
    // The cover and pages without text stay complete pictures, so nothing disappears.
    const figures = p.flags.includes('blank') && !hasText ? [] : p.index < 0 || !hasText ? [full] : findFigures(ctx.getImageData(0, 0, full.width, full.height), p.ocrResult!.lines.map((l) => l.box));
    const blocks: DocxBlock[] = [];
    for (const b of pageBlocks(p.ocrResult, figures, body)) {
      if (b.kind === 'text') { blocks.push(b); continue; }
      const c = new OffscreenCanvas(b.rect.width, b.rect.height);
      c.getContext('2d', { alpha: false })!.drawImage(canvas, -b.rect.x, -b.rect.y);
      const jpeg = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: JPEG[project.settings.quality] })).arrayBuffer());
      blocks.push({ kind: 'picture', picture: { jpeg, width: b.rect.width, height: b.rect.height, scale: p.scale, alt: p.index < 0 ? 'Cover' : `Picture from page ${p.label}` } });
    }
    out.push({ label: p.label, blocks });
    progress(out.length);
  }
  const file = buildDocx(project.name, project.settings.language, out);
  const check = verifyDocx(file, pages.map((p) => ({ label: p.label, words: p.ocrResult?.words.map((w) => w.text) ?? [], failed: p.ocr !== 'done' })));
  return { blob: new Blob([file as Uint8Array<ArrayBuffer>], { type: TYPE }), size: file.length, ...check };
}
