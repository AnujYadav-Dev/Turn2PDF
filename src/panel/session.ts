import { FlipbookTab, pixelsOf, sleep, toPng, type TabShot } from '../capture/tab';
import { isSimilar } from '../capture/image';
import { splitSpread } from '../capture/geometry';
import * as db from '../store/db';
import { EarlyReader } from '../ocr/early';
import { chime, prefs, stayAwake } from './prefs';
import { CaptureProblem, Runner, type Activity, type Outcome, type Question } from '../runner/runner';
import type { NavConfig, NavMethod, PageFlag, PageRecord, Project, Rotation, WaitTimes, Area } from '../types';

const fixedTab = Number(new URLSearchParams(location.search).get('tabId')) || 0;

/** The tab in front of this panel. */
export async function currentTab(): Promise<{ tab: FlipbookTab; url?: string; title?: string }> {
  const t = fixedTab ? await chrome.tabs.get(fixedTab) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!t?.id) throw new CaptureProblem('closed', 'No tab is open.');
  return { tab: new FlipbookTab(t.id), url: t.url, title: t.title };
}

/** The current tab, checked to belong to the project's website. */
export async function projectTab(project: Project): Promise<FlipbookTab> {
  const { tab, url } = await currentTab();
  if (!url) throw new CaptureProblem('access', 'This panel cannot see the page yet. Open your flipbook, then click the Turn2PDF icon in the Chrome toolbar once.');
  if (new URL(url).origin !== project.origin) throw new CaptureProblem('closed', `Open the flipbook at ${new URL(project.origin).host} first.`);
  return tab;
}

export function rotate(source: OffscreenCanvas, by: Rotation): OffscreenCanvas {
  if (!by) return source;
  const turn = by % 180 !== 0;
  const out = new OffscreenCanvas(turn ? source.height : source.width, turn ? source.width : source.height);
  const ctx = out.getContext('2d', { alpha: false })!;
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((by * Math.PI) / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return out;
}

/** The book pages in one screen, rotated and split. */
export function cutPages(shot: TabShot, settings: Project['settings']): OffscreenCanvas[] {
  const canvas = rotate(shot.canvas, settings.rotation);
  if (settings.view === 'single') return [canvas];
  return splitSpread(canvas.width, canvas.height, settings.splitAt).map((r) => {
    const half = new OffscreenCanvas(r.width, r.height);
    half.getContext('2d', { alpha: false })!.drawImage(canvas, -r.x, 0);
    return half;
  });
}

async function record(project: Project, index: number, canvas: OffscreenCanvas, scale: number, flags: PageFlag[], half?: 0 | 1): Promise<PageRecord> {
  return {
    projectId: project.id, index, label: index < 0 ? 'Cover' : String(project.settings.startPage + index),
    image: await toPng(canvas), width: canvas.width, height: canvas.height, scale, flags, half, stamp: crypto.randomUUID(), ocr: 'pending',
  };
}

const LOW_SPACE = 60 * 1024 * 1024;
export async function freeSpace(): Promise<number> {
  const { quota = Infinity, usage = 0 } = await navigator.storage.estimate();
  return quota - usage;
}
async function requireSpace() {
  if ((await freeSpace()) < LOW_SPACE) throw new CaptureProblem('storage', 'Your disk is almost full. Free some space, then resume. All saved pages are safe.');
}

export interface RunState {
  running: boolean;
  pausing: boolean;
  /** The run ends after the page that is on its way. */
  finishing: boolean;
  project: Project;
  activity: Activity;
  question?: Question;
  problem?: CaptureProblem;
  /** Milliseconds left, once there is enough data. */
  eta?: number;
}

/** Connects one project to a live tab and exposes its state to the UI. */
export class CaptureRun {
  state: RunState;
  private listeners = new Set<() => void>();
  private runner?: Runner<TabShot>;
  private tab?: FlipbookTab;
  private answer?: (id: string) => void;
  private times: number[] = [];
  private lastSave = 0;
  private reader?: EarlyReader;

  constructor(project: Project) { this.state = { running: false, pausing: false, finishing: false, project, activity: 'waiting' }; }

  subscribe(fn: () => void) { this.listeners.add(fn); return () => void this.listeners.delete(fn); }
  private set(patch: Partial<RunState>) { this.state = { ...this.state, ...patch }; this.listeners.forEach((f) => f()); }

  reply(id: string) { const a = this.answer; this.answer = undefined; this.set({ question: undefined }); a?.(id); }
  finishAfterPage() { this.set({ finishing: true }); this.runner?.finishAfterPage(); }
  pause() { this.set({ pausing: true }); this.runner?.pause(); if (this.answer) this.reply('stop'); }

  async start(): Promise<Outcome> {
    const id = this.state.project.id;
    if (this.state.running) return { state: 'paused' };
    return navigator.locks.request(`run:${id}`, { ifAvailable: true }, async (lock): Promise<Outcome> => {
      if (!lock) {
        const problem = new CaptureProblem('other', 'This project is already running in another window.');
        this.set({ problem });
        return { state: 'paused', problem };
      }
      this.set({ running: true, pausing: false, finishing: false, problem: undefined, question: undefined });
      this.lastSave = 0;
      let out: Outcome;
      const release = stayAwake();
      try {
        const project = await db.updateProject(id, { status: 'capturing' });
        this.set({ project });
        this.tab = await projectTab(project);
        await this.tab.clear();
        this.runner ??= await this.makeRunner(project);
        out = await this.runner.run();
      } catch (e) {
        out = { state: 'paused', problem: e instanceof CaptureProblem ? e : new CaptureProblem('other', e instanceof Error ? e.message : String(e)) };
      }
      release();
      this.reader?.stop();
      this.reader = undefined;
      if (out.state === 'paused' && out.problem) chime('ask');
      const project = await db.updateProject(id, { status: 'paused' });
      this.set({ running: false, pausing: false, finishing: false, project, problem: out.state === 'paused' ? out.problem : undefined });
      return out;
    });
  }

  /** Leaves slow computers alone, so page turns stay smooth. */
  private readEarly(pages: PageRecord[], project: Project) {
    if (!prefs.readEarly || navigator.hardwareConcurrency < 4) return;
    (this.reader ??= new EarlyReader(project.settings.language)).add(pages);
  }

  private async makeRunner(project: Project) {
    const load = async (b?: Blob) => (b ? pixelsOf(b) : undefined);
    const refs = { cover: await load(project.coverScreen), start: await load(project.startScreen), last: await load(project.lastScreen) };
    return new Runner<TabShot>(project, {
      grab: (a) => this.tab!.grab(a),
      press: (d) => this.tab!.press(project.nav.method as Exclude<NavMethod, 'manual'>, d, d === 'next' ? project.nav.next : project.nav.prev),
      pendingImages: () => this.tab!.pendingImages(),
      ask: (question) => new Promise((resolve) => { this.answer = resolve; this.lastSave = 0; this.set({ question }); chime('ask'); }),
      report: (activity, p) => this.set({ activity, project: p }),
      sleep, now: Date.now,
      saveCover: async (shot) => {
        await requireSpace();
        const page = await record(project, -1, rotate(shot.canvas, 0), shot.scale, []);
        const saved = await db.saveScreen(project.id, [page], { coverDone: true });
        this.readEarly([page], project);
        return saved;
      },
      savePages: async (shot, indexes, flags, completed) => {
        await requireSpace();
        const cut = cutPages(shot, project.settings);
        const pages = await Promise.all(indexes.map((index, i) => record(project, index, cut[i], shot.scale, flags, cut.length > 1 ? (i as 0 | 1) : undefined)));
        const saved = await db.saveScreen(project.id, pages, { completed, lastScreen: await toPng(shot.canvas) });
        this.readEarly(pages, project);
        const now = Date.now();
        if (this.lastSave) this.times = [...this.times.slice(-9), (now - this.lastSave) / indexes.length];
        this.lastSave = now;
        const avg = this.times.reduce((a, b) => a + b, 0) / this.times.length;
        this.set({ eta: this.times.length >= 2 && !project.settings.openEnded ? avg * (project.settings.totalPages - completed) : undefined });
        return saved;
      },
    }, refs);
  }
}

const runs = new Map<string, CaptureRun>();
export function runFor(project: Project): CaptureRun {
  let r = runs.get(project.id);
  if (!r) runs.set(project.id, (r = new CaptureRun(project)));
  return r;
}
/** Forget the in-memory run after the configuration or pages change. */
export const resetRun = (id: string) => void runs.delete(id);

export async function isRunning(id: string): Promise<boolean> {
  const { held = [] } = await navigator.locks.query();
  return held.some((l) => l.name === `run:${id}`);
}

export type NavTest = { ok: true; method: NavMethod } | { ok: false; message: string };

/** Presses Next, then Previous, and accepts the first method that goes forward and back. */
export async function testNavigation(tab: FlipbookTab, area: Area, nav: NavConfig, wait: WaitTimes, status: (s: string) => void): Promise<NavTest> {
  let forward = false;
  const reasons = new Set<string>();
  const names = { element: 'the button', point: 'the button position', key: 'the arrow keys' };
  for (const method of ['element', 'point', 'key'] as const) {
    try {
      const before = (await tab.grab(area)).pixels;
      status(`Going forward with ${names[method]}…`);
      await tab.press(method, 'next', nav.next);
      if (!(await tab.waitForChange(area, before, wait))) continue;
      forward = true;
      const there = (await tab.grab(area)).pixels;
      status(`Going back with ${names[method]}…`);
      await tab.press(method, 'prev', nav.prev);
      const back = await tab.waitForChange(area, there, wait);
      if (back && isSimilar(before, back)) return { ok: true, method };
    } catch (e) {
      if (!(e instanceof CaptureProblem) || !['control', 'end'].includes(e.code)) throw e;
      reasons.add(e.message);
    }
  }
  return {
    ok: false,
    message: forward ? 'Next works, but Previous did not return to the same page. Pick Previous again, or choose a slower page speed.'
      : ['The page did not change.', ...reasons, 'Pick the buttons again, choose a slower page speed, or turn pages yourself.'].join(' '),
  };
}

/** Replaces one saved page with what the flipbook shows now. */
export async function recapture(project: Project, page: PageRecord): Promise<PageRecord> {
  const tab = await projectTab(project);
  await tab.clear();
  const shot = await tab.grab(page.index < 0 ? project.cover! : project.area!);
  const spread = page.index >= 0 && project.settings.view === 'spread';
  const canvas = page.index < 0 ? shot.canvas : cutPages(shot, project.settings)[spread ? (page.half ?? page.index % 2) : 0];
  const next = await record(project, page.index, canvas, shot.scale, [], spread ? ((page.half ?? page.index % 2) as 0 | 1) : undefined);
  await db.savePage(next);
  return next;
}

export async function halves(blob: Blob, at: number): Promise<[OffscreenCanvas, OffscreenCanvas]> {
  const bmp = await createImageBitmap(blob);
  const cut = splitSpread(bmp.width, bmp.height, at).map((r) => {
    const c = new OffscreenCanvas(r.width, r.height);
    c.getContext('2d', { alpha: false })!.drawImage(bmp, -r.x, 0);
    return c;
  });
  bmp.close();
  return cut as [OffscreenCanvas, OffscreenCanvas];
}

/** Turns pages saved as one wide image into two pages each. */
export async function splitSavedPages(project: Project, at: number, progress: (done: number, total: number) => void) {
  const pages = (await db.getPages(project.id)).filter((p) => p.index >= 0);
  const out = new Map<number, [PageRecord, PageRecord]>();
  for (const p of pages) {
    const [l, r] = await halves(p.image, at);
    const make = async (c: OffscreenCanvas): Promise<PageRecord> => ({ ...p, image: await toPng(c), width: c.width, height: c.height, stamp: crypto.randomUUID(), ocr: 'pending', ocrResult: undefined });
    out.set(p.index, [await make(l), await make(r)]);
    progress(out.size, pages.length);
  }
  resetRun(project.id);
  return db.splitSaved(project.id, out, at);
}
