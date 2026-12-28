import { expect, it } from 'vitest';
import { packBackup, readBackup } from '../../src/store/backup';
import { defaultSettings, type PageRecord, type PdfRecord, type Project } from '../../src/types';

const project = (p: Partial<Project> = {}) => ({
  id: 'old', name: 'Book', origin: 'https://example.test', url: 'https://example.test/read?id=4', status: 'complete', rightsConfirmedAt: 1, hasCover: true, coverDone: true, step: 5, completed: 2,
  area: { rect: { x: 1, y: 2, width: 300, height: 400 }, viewport: { width: 1000, height: 800, dpr: 1 } }, nav: { method: 'manual' }, settings: { ...defaultSettings(), totalPages: 2, format: 'docx' }, lastScreen: new Blob(['last']), createdAt: 1, updatedAt: 1, ...p,
}) as Project;
const pages = [-1, 0, 1].map((index) => ({ projectId: 'old', index, label: String(index), image: new Blob([`image ${index}`]), width: 10, height: 20, scale: 1, flags: [], ocr: 'done', ocrResult: { width: 10, height: 20, confidence: 90, lines: [{ box: { x: 0, y: 0, width: 5, height: 5 }, par: 0 }], words: [{ text: 'नमस्ते', line: 0, box: { x: 0, y: 0, width: 5, height: 5 } }] } })) as PageRecord[];
const pdf = { projectId: 'old', blob: new Blob(['%PDF-x']), size: 6, pages: 3, partial: false, createdAt: 1, path: 'C:\\secret\\book.pdf', word: { state: 'searchable', failedPages: [], size: 5, path: 'C:\\secret\\book.docx' }, verification: { state: 'searchable', pageCount: 3, failedPages: [], textlessPages: [] } } as PdfRecord;

it('brings back every page, text and the PDF under a new id', async () => {
  const file = packBackup(project(), pages, pdf);
  expect(await file.text()).not.toContain('secret');
  const b = await readBackup(file);
  expect(b.project.id).not.toBe('old');
  expect(b.project.settings.format).toBe('docx');
  expect(b.pages.every((p) => p.projectId === b.project.id)).toBe(true);
  expect(await Promise.all(b.pages.map((p) => p.image.text()))).toEqual(['image -1', 'image 0', 'image 1']);
  expect(b.pages[1].ocrResult!.words[0].text).toBe('नमस्ते');
  expect([await b.pdf!.blob.text(), await b.project.lastScreen!.text(), b.project.status, b.project.step]).toEqual(['%PDF-x', 'last', 'complete', 5]);
});

it('sends an unfinished book through setup again', async () => {
  const b = await readBackup(packBackup(project({ settings: { ...defaultSettings(), totalPages: 9 } }), pages));
  expect([b.project.status, b.project.step, b.project.completed]).toEqual(['draft', 1, 2]);
});

it('refuses damaged, foreign and unsafe files', async () => {
  const file = packBackup(project(), pages, pdf);
  await expect(readBackup(file.slice(0, file.size - 3))).rejects.toThrow('damaged');
  await expect(readBackup(new Blob(['hello']))).rejects.toThrow('damaged');
  await expect(readBackup(packBackup(project({ url: 'javascript:alert(1)' }), pages))).rejects.toThrow('damaged');
  await expect(readBackup(packBackup(project(), [pages[0], pages[2]]))).rejects.toThrow('damaged');
});
