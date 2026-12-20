import { describe, expect, it } from 'vitest';
import { Runner, CaptureProblem, type Question, type RunnerDeps, type Shot } from '../../src/runner/runner';
import { defaultSettings, type Area, type PageFlag, type Project } from '../../src/types';
import type { Pixels } from '../../src/capture/image';

const area: Area = { rect: { x: 0, y: 0, width: 50, height: 50 }, viewport: { width: 50, height: 50, dpr: 1 } };

/** A recognizable 50×50 page: page n has its own band of dark pixels. blank = one colour. */
function draw(n: number | 'blank' | 'black'): Pixels {
  const data = new Uint8ClampedArray(50 * 50 * 4).fill(n === 'black' ? 0 : 255);
  if (typeof n === 'number') for (let i = 0; i < 400; i++) { const p = ((i + n * 97) % 2500) * 4; data[p] = data[p + 1] = data[p + 2] = 0; }
  return { width: 50, height: 50, data };
}

interface Options { loadMs?: number; blankWhileLoading?: boolean; pages?: (number | 'blank' | 'black')[]; dead?: boolean; off?: number; answers?: string[]; pending?: number }

/** Fake flipbook with a fake clock. Page 0 is the cover. */
function setup(patch: Partial<Project> = {}, settings: Partial<Project['settings']> = {}, o: Options = {}) {
  const s = { at: 1, clock: 0, readyAt: 0, shown: 1, presses: [] as string[], saved: [] as { indexes: number[]; page: unknown; flags: PageFlag[] }[], cover: undefined as unknown, asked: [] as Question[], problem: undefined as CaptureProblem | undefined };
  const book = o.pages ?? Array.from({ length: 40 }, (_, i) => i);
  let project = { id: 'p', hasCover: false, coverDone: false, completed: 0, area, cover: area, nav: { method: 'element' }, settings: { ...defaultSettings(), totalPages: 5, ...settings }, ...patch } as Project;
  const visible = () => { if (s.clock >= s.readyAt) s.shown = s.at; return s.clock >= s.readyAt ? book[s.at] : o.blankWhileLoading ? 'blank' : book[s.shown]; };
  const answers = [...(o.answers ?? [])];
  const deps: RunnerDeps<Shot & { page: unknown }> = {
    grab: async () => { s.clock += 100; if (s.problem) throw s.problem; const page = visible(); return { pixels: draw(page), scale: 1, page }; },
    press: async (d) => { if (o.off === s.at && d === 'next') throw new CaptureProblem('end', 'off'); s.presses.push(d); if (!o.dead) { visible(); s.at += d === 'next' ? 1 : -1; s.readyAt = s.clock + (o.loadMs ?? 0); } },
    pendingImages: async () => o.pending ?? 0,
    ask: async (q) => { s.asked.push(q); return answers.shift() ?? 'stop'; },
    report: () => {},
    saveCover: async (shot) => { s.cover = shot.page; return (project = { ...project, coverDone: true }); },
    savePages: async (shot, indexes, flags, completed) => { s.saved.push({ indexes, page: shot.page, flags }); return (project = { ...project, completed }); },
    sleep: async (ms) => { s.clock += ms; }, now: () => s.clock,
  };
  const make = (refs = {}) => new Runner(project, deps, { start: draw(1), cover: draw(0), ...refs });
  return { s, make, project: () => project };
}
const pagesOf = (s: { saved: { page: unknown }[] }) => s.saved.map((x) => x.page);

describe('Runner', () => {
  it('captures every page once and in order', async () => {
    const t = setup();
    expect(await t.make().run()).toEqual({ state: 'done' });
    expect(pagesOf(t.s)).toEqual([1, 2, 3, 4, 5]);
    expect(t.s.presses).toHaveLength(4);
    expect(t.s.asked).toHaveLength(0);
  });

  it('waits for a slow page and never presses Next twice', async () => {
    const t = setup({}, {}, { loadMs: 15_000 });
    await t.make().run();
    expect(pagesOf(t.s)).toEqual([1, 2, 3, 4, 5]);
    expect(t.s.presses).toHaveLength(4);
  });

  it('keeps waiting through a blank loading screen', async () => {
    const t = setup({}, {}, { loadMs: 9000, blankWhileLoading: true });
    await t.make().run();
    expect(pagesOf(t.s)).toEqual([1, 2, 3, 4, 5]);
    expect(t.s.asked).toHaveLength(0);
  });

  it('asks when loading outlasts the limit, then continues without losing a page', async () => {
    const t = setup({}, { totalPages: 2 }, { loadMs: 30_000, answers: ['longer', 'longer'] });
    expect(await t.make().run()).toEqual({ state: 'done' });
    expect(pagesOf(t.s)).toEqual([1, 2]);
    expect(t.s.presses).toHaveLength(1);
    expect(t.s.asked[0].title).toBe('The page did not change');
  });

  it('pauses instead of saving a duplicate when the button is dead', async () => {
    const t = setup({}, {}, { dead: true });
    expect(await t.make().run()).toEqual({ state: 'paused' });
    expect(pagesOf(t.s)).toEqual([1]);
  });

  it('keeps a genuine blank page and a genuine repeat only when told to', async () => {
    const t = setup({}, { totalPages: 4 }, { pages: [0, 1, 'blank', 3, 3], answers: ['keep', 'keep'] });
    await t.make().run();
    expect(t.s.saved.map((x) => x.flags)).toEqual([[], ['blank'], [], ['repeated']]);
  });

  it('stops on a black, blocked capture', async () => {
    const t = setup({}, {}, { pages: [0, 1, 'black'] });
    const r = await t.make().run();
    expect(r.state === 'paused' && r.problem?.code).toBe('blocked');
  });

  it('flags images that never load, and waits for them only once', async () => {
    const t = setup({}, { totalPages: 3 }, { pending: 2 });
    await t.make().run();
    expect(t.s.saved.map((x) => x.flags)).toEqual([['images'], [], []]);
  });

  it('captures the cover first, then returns to the starting page', async () => {
    const t = setup({ hasCover: true });
    expect(await t.make().run()).toEqual({ state: 'done' });
    expect(t.s.cover).toBe(0);
    expect(pagesOf(t.s)).toEqual([1, 2, 3, 4, 5]);
  });

  it('drops the extra half when a spread book has an odd page count', async () => {
    const t = setup({}, { view: 'spread', totalPages: 5 });
    await t.make().run();
    expect(t.s.saved.map((x) => x.indexes)).toEqual([[0, 1], [2, 3], [4]]);
  });

  it('pauses on a problem and resumes at the right page', async () => {
    const t = setup();
    const runner = t.make();
    const wasSaved = t.s.saved;
    const p = runner.run();
    const timer = setInterval(() => { if (wasSaved.length >= 2) { runner.pause(); clearInterval(timer); } }, 0);
    const first = await p; clearInterval(timer);
    if (first.state === 'paused') expect(await runner.run()).toEqual({ state: 'done' });
    expect(pagesOf(t.s)).toEqual([1, 2, 3, 4, 5]);
  });

  it('continues after the tab was hidden mid-run', async () => {
    const t = setup();
    const runner = t.make();
    t.s.problem = new CaptureProblem('hidden', 'x');
    const r = await runner.run();
    expect(r.state === 'paused' && r.problem?.code).toBe('hidden');
    t.s.problem = undefined;
    expect(await runner.run()).toEqual({ state: 'done' });
    expect(pagesOf(t.s)).toEqual([1, 2, 3, 4, 5]);
  });

  it('resumes after a restart: continues by itself on the last page, asks elsewhere', async () => {
    const t = setup({ completed: 2 });
    t.s.at = t.s.shown = 2;
    await t.make({ last: draw(2) }).run();
    expect(t.s.asked).toHaveLength(0);
    expect(pagesOf(t.s)).toEqual([3, 4, 5]);

    const u = setup({ completed: 2 }, {}, { answers: ['ok'] });
    u.s.at = u.s.shown = 9;
    await u.make({ last: draw(2) }).run();
    expect(u.s.asked[0].title).toBe('Open page 3');
  });

  it('finishes when the user says the last page was reached', async () => {
    const t = setup({}, { totalPages: 20 }, { pages: [0, 1, 2, 3, 3], answers: ['finish'] });
    expect(await t.make().run()).toEqual({ state: 'finish' });
    expect(pagesOf(t.s)).toEqual([1, 2, 3]);
    expect(t.s.asked[0].choices.map((c) => c.label)).toContain('This Is the Last Page – Finish Capture');
  });

  it('offers to finish when the Next button is switched off', async () => {
    const t = setup({}, { totalPages: 20 }, { off: 4, answers: ['finish'] });
    expect(await t.make().run()).toEqual({ state: 'finish' });
    expect(pagesOf(t.s)).toEqual([1, 2, 3, 4]);
    expect(t.s.asked[0].title).toBe('The Next button is switched off');
  });

  it('runs without a page count until told to finish, and saves the page on its way', async () => {
    const t = setup({}, { totalPages: 0, openEnded: true });
    const runner = t.make();
    const save = t.s.saved.push.bind(t.s.saved);
    t.s.saved.push = (x) => { const n = save(x); if (n === 7) runner.finishAfterPage(); return n; };
    expect(await runner.run()).toEqual({ state: 'finish' });
    expect(pagesOf(t.s)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('finishes without a question when asked to on the real last page', async () => {
    const t = setup({}, { openEnded: true }, { pages: [0, 1, 2, 2] });
    const runner = t.make();
    let polls = 0;
    const grab = (runner as unknown as { deps: RunnerDeps }).deps;
    const real = grab.grab;
    grab.grab = async (a) => { if (t.s.saved.length === 2 && polls++ === 3) runner.finishAfterPage(); return real(a); };
    expect(await runner.run()).toEqual({ state: 'finish' });
    expect(pagesOf(t.s)).toEqual([1, 2]);
    expect(t.s.asked).toHaveLength(0);
  });

  it('never offers to finish before a page is saved', async () => {
    const t = setup({ hasCover: true }, {}, { dead: true });
    await t.make().run();
    expect(t.s.asked.flatMap((q) => q.choices).some((c) => c.id === 'finish')).toBe(false);
  });
});
