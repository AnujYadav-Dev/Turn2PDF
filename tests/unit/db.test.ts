import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import * as db from '../../src/store/db';
import type { PageRecord } from '../../src/types';

const page = (projectId: string, index: number) => ({ projectId, index, label: String(index), flags: [], ocr: 'pending' }) as unknown as PageRecord;

it('returns the cover first and pages in number order', async () => {
  const p = await db.createProject('Order', 'https://example.test/book');
  await db.saveScreen(p.id, [page(p.id, 10), page(p.id, 2)], { completed: 2 });
  await db.saveScreen(p.id, [page(p.id, -1), page(p.id, 0)], { completed: 3 });
  expect((await db.getPages(p.id)).map((x) => x.index)).toEqual([-1, 0, 2, 10]);
  expect((await db.getProject(p.id))!.completed).toBe(3);
});

it('keeps projects separate when one is deleted', async () => {
  const a = await db.createProject('Same', 'https://example.test');
  const b = await db.createProject('Same', 'https://example.test');
  expect(b.name).toBe('Same (2)');
  await db.savePage(page(a.id, 0)); await db.savePage(page(b.id, 0));
  await db.deleteProject(a.id);
  expect(await db.getProject(a.id)).toBeUndefined();
  expect(await db.getPages(a.id)).toHaveLength(0);
  expect(await db.getPages(b.id)).toHaveLength(1);
});

it('marks interrupted runs as paused', async () => {
  const p = await db.createProject('Cut off', 'https://example.test');
  await db.updateProject(p.id, { status: 'capturing' });
  await db.recoverInterrupted(async () => false);
  expect((await db.getProject(p.id))!.status).toBe('paused');
});

const filled = async (name: string, n: number, total = n) => {
  const p = await db.createProject(name, 'https://example.test');
  await db.saveScreen(p.id, Array.from({ length: n }, (_, i) => ({ ...page(p.id, i), label: String(i + 1), stamp: `s${i}` })), { completed: n, settings: { ...p.settings, totalPages: total } });
  return p.id;
};
const labels = async (id: string) => (await db.getPages(id)).map((x) => `${x.stamp}:${x.label}`);

it('finishes early with a corrected page count', async () => {
  const id = await filled('Early', 4, 20);
  const p = await db.finishAt(id, 3);
  expect([p.completed, p.settings.totalPages]).toEqual([3, 3]);
  expect(await labels(id)).toEqual(['s0:1', 's1:2', 's2:3']);
});

it('deletes a page and closes the gap', async () => {
  const done = await filled('Whole', 4), going = await filled('Going', 4, 20);
  expect((await db.deletePage(done, 1)).settings.totalPages).toBe(3);
  expect(await labels(done)).toEqual(['s0:1', 's2:2', 's3:3']);
  const p = await db.deletePage(going, 3);
  expect([p.completed, p.settings.totalPages]).toEqual([3, 20]);
});

it('splits saved pages in order and doubles the count', async () => {
  const id = await filled('Split', 2);
  const pages = await db.getPages(id);
  const p = await db.splitSaved(id, new Map(pages.map((x) => [x.index, [{ ...x, stamp: `${x.stamp}L` }, { ...x, stamp: `${x.stamp}R` }]])), 0.5);
  expect(await labels(id)).toEqual(['s0L:1', 's0R:2', 's1L:3', 's1R:4']);
  expect([p.completed, p.settings.totalPages, p.settings.view]).toEqual([4, 4, 'spread']);
});

it('drops late text for a page that was replaced, and follows one that moved', async () => {
  const id = await filled('Late', 3);
  const [, b, c] = await db.getPages(id);
  await db.savePage({ ...b, stamp: 'new' });
  await db.deletePage(id, 0);
  const text = { words: [], lines: [], width: 1, height: 1, confidence: 0 };
  await db.saveOcr(b, text); await db.saveOcr(c, text);
  expect((await db.getPages(id)).map((x) => [x.stamp, x.ocr])).toEqual([['new', 'pending'], ['s2', 'done']]);
});
