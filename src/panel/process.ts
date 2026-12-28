import * as pdfjs from 'pdfjs-dist';
import type { Worker } from 'tesseract.js';
import * as db from '../store/db';
import { chime, stayAwake } from './prefs';
import { openOcr, plainText, recognizePage } from '../ocr/ocr';
import { exportDocx } from '../docx/export';
import { buildPdf } from '../pdf/build';
import { encodeImage } from '../pdf/image';
import { earlyReadingDone } from '../ocr/early';
import { packBackup } from '../store/backup';
import { verifyPdf } from '../pdf/verify';
import type { OcrResult, PageRecord, PdfRecord, Project } from '../types';

pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

export type Stage = { stage: 'ocr' | 'pdf' | 'check' | 'word'; done: number; total: number };

export async function openPdf(blob: Blob) {
  return pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), verbosity: 0 });
}

export function missingPages(project: Project, pages: PageRecord[]): string[] {
  const have = new Set(pages.map((p) => p.index));
  const missing: string[] = [];
  if (project.hasCover && !have.has(-1)) missing.push('Cover');
  for (let i = 0; i < project.settings.totalPages; i++) if (!have.has(i)) missing.push(String(project.settings.startPage + i));
  return missing;
}

/** Recognizes text, builds the PDF, then reads it back to check it. Finished pages are not repeated. */
export async function processProject(project: Project, partial: boolean, report: (s: Stage) => void, signal: AbortSignal): Promise<PdfRecord> {
  return navigator.locks.request(`run:${project.id}`, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error('This project is already being processed in another window.');
    await db.updateProject(project.id, { status: 'processing' });
    const release = stayAwake();
    try {
      await earlyReadingDone();
      let pages = await db.getPages(project.id);
      const missing = missingPages(project, pages);
      if (missing.length && !partial) throw new Error(`Some pages are missing: ${missing.slice(0, 12).join(', ')}. Capture them first.`);
      if (!pages.length) throw new Error('There are no pages yet.');

      const queue = pages.filter((p) => p.ocr !== 'done');
      let done = pages.length - queue.length;
      report({ stage: 'ocr', done, total: pages.length });
      const lane = async () => {
        let worker: Worker | undefined;
        try {
          for (let p = queue.shift(); p; p = queue.shift()) {
            signal.throwIfAborted();
            worker ??= await openOcr(project.settings.language);
            let result: OcrResult | undefined;
            try { result = await recognizePage(worker, p.image); }
            catch { await worker.terminate().catch(() => {}); worker = undefined; }
            await db.saveOcr(p, result);
            report({ stage: 'ocr', done: ++done, total: pages.length });
          }
        } finally { await worker?.terminate().catch(() => {}); }
      };
      const lanes = Math.min(queue.length, navigator.hardwareConcurrency >= 8 ? 3 : navigator.hardwareConcurrency >= 4 ? 2 : 1);
      await Promise.all(Array.from({ length: lanes }, lane));

      pages = await db.getPages(project.id);
      const bytes = await buildPdf(project.name, pages.length, async (i) => {
        signal.throwIfAborted();
        const p = pages[i];
        return { image: await encodeImage(p.image, project.settings.quality), width: p.width, height: p.height, scale: p.scale, ocr: p.ocrResult };
      }, (n) => report({ stage: 'pdf', done: n, total: pages.length }));

      report({ stage: 'check', done: 0, total: 1 });
      const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' });
      const task = await openPdf(blob);
      const verification = await verifyPdf((await task.promise) as never, pages.map((p) => ({ label: p.label, width: p.width, height: p.height, ocr: p.ocr, result: p.ocrResult })));
      await task.destroy();
      const pdf: PdfRecord = { projectId: project.id, blob, size: blob.size, pages: pages.length, partial: partial || missing.length > 0, verification, createdAt: Date.now() };
      await db.savePdf(pdf);
      await db.updateProject(project.id, { status: pdf.partial ? 'paused' : 'complete' });
      chime('done');
      return pdf;
    } catch (e) {
      await db.updateProject(project.id, { status: 'paused' }).catch(() => {});
      throw e;
    } finally { release(); }
  });
}

const fileName = (name: string) => name.replace(/[\\/:*?"<>|~\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100) || 'flipbook';

/** Saves to the Downloads folder. An existing file is never replaced. */
export async function download(blob: Blob, name: string, ext: string): Promise<{ id: number; path?: string }> {
  const url = URL.createObjectURL(blob);
  try {
    const id = await chrome.downloads.download({ url, filename: `${fileName(name)}.${ext}`, conflictAction: 'uniquify' });
    for (let i = 0; i < 300; i++) {
      const [item] = await chrome.downloads.search({ id });
      if (item?.state === 'complete') return { id, path: item.filename };
      if (item?.state === 'interrupted') throw new Error('Chrome could not save the file. Try again.');
      await new Promise((r) => setTimeout(r, 200));
    }
    return { id };
  } finally { setTimeout(() => URL.revokeObjectURL(url), 60_000); }
}

export async function savePdfFile(project: Project, pdf: PdfRecord): Promise<PdfRecord> {
  const { id, path } = await download(pdf.blob, project.name + (pdf.partial ? ' (partial)' : ''), 'pdf');
  const next = { ...pdf, downloadId: id, path };
  await db.savePdf(next);
  return next;
}

/** Makes the Word file from the saved pages and puts it in the Downloads folder. */
export async function saveWordFile(project: Project, pdf: PdfRecord, report: (s: Stage) => void = () => {}, signal?: AbortSignal): Promise<PdfRecord> {
  const release = stayAwake();
  try {
    const pages = await db.getPages(project.id);
    report({ stage: 'word', done: 0, total: pages.length });
    const { blob, ...info } = await exportDocx(project, pages, (done) => report({ stage: 'word', done, total: pages.length }), signal);
    const { id, path } = await download(blob, project.name + (pdf.partial ? ' (partial)' : ''), 'docx');
    const next = { ...pdf, word: { ...info, downloadId: id, path } };
    await db.savePdf(next);
    return next;
  } finally { release(); }
}

export async function saveText(project: Project) {
  const pages = await db.getPages(project.id);
  const text = pages.map((p) => `--- ${p.index < 0 ? 'Cover' : `Page ${p.label}`} ---\n${p.ocrResult ? plainText(p.ocrResult) : '(no text recognized)'}\n`).join('\n');
  return download(new Blob(['\ufeff', text], { type: 'text/plain;charset=utf-8' }), project.name, 'txt');
}

export async function saveBackup(project: Project) {
  const file = packBackup((await db.getProject(project.id))!, await db.getPages(project.id), await db.getPdf(project.id));
  return download(file, project.name, 'flipbook');
}
