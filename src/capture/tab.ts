import type { Area, Control, Direction, NavMethod, Rect, Viewport, WaitTimes } from '../types';
import type { ContentRequest } from '../content/messages';
import { DISABLED } from '../content/controls';
import { CaptureProblem, type Shot } from '../runner/runner';
import { cropRect, sameViewport } from './geometry';
import { isFlat, isSame, type Pixels } from './image';

export interface TabShot extends Shot { canvas: OffscreenCanvas }

/** Chrome allows two captures per second. */
const CAPTURE_GAP = 1000 / (chrome.tabs?.MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND ?? 2) + 30;
let nextCapture = 0;
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export const toPng = (c: OffscreenCanvas) => c.convertToBlob({ type: 'image/png' });

export async function pixelsOf(blob: Blob): Promise<Pixels> {
  const bmp = await createImageBitmap(blob);
  const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, bmp.width, bmp.height);
}

const accessProblem = () => new CaptureProblem('access', 'Access to this page has ended. Click the Turn2PDF icon in the Chrome toolbar once, then try again.');

/** One browser tab that shows the flipbook. */
export class FlipbookTab {
  constructor(readonly tabId: number) {}

  async info(): Promise<chrome.tabs.Tab> {
    try { return await chrome.tabs.get(this.tabId); }
    catch { throw new CaptureProblem('closed', 'The flipbook tab was closed. Open the flipbook again, then resume.'); }
  }

  /** Loads the page tools in every frame we may use, and lists those frames. */
  async inject(): Promise<{ frameId: number; url: string }[]> {
    const tab = await this.info();
    if (tab.status === 'loading') {
      for (let i = 0; i < 100 && (await this.info()).status === 'loading'; i++) await sleep(100);
    }
    try {
      await chrome.scripting.executeScript({ target: { tabId: this.tabId, allFrames: true }, files: ['content.js'] });
      const frames = await chrome.scripting.executeScript({ target: { tabId: this.tabId, allFrames: true }, func: () => location.href });
      return frames.map((f) => ({ frameId: f.frameId, url: String(f.result) }));
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (/chrome:\/\/|extensions gallery|webstore/i.test(m)) throw new CaptureProblem('access', 'Chrome does not allow extensions on this page. Open the flipbook on a normal website.');
      throw accessProblem();
    }
  }

  async send<T>(m: ContentRequest, frameId = 0): Promise<T> {
    try { return await chrome.tabs.sendMessage(this.tabId, m, { frameId }); }
    catch {
      await this.inject();
      return chrome.tabs.sendMessage(this.tabId, m, { frameId });
    }
  }

  viewport() { return this.send<Viewport>({ type: 'fb:viewport' }); }

  private async requireVisible() {
    const tab = await this.info();
    const win = await chrome.windows.get(tab.windowId);
    if (!tab.active || win.state === 'minimized') throw new CaptureProblem('hidden', 'The flipbook tab must stay in front. Return to it, then resume.');
    return tab.windowId;
  }

  /** Captures the visible page. */
  async screen(): Promise<{ bitmap: ImageBitmap; viewport: Viewport }> {
    const windowId = await this.requireVisible();
    const viewport = await this.viewport();
    const wait = nextCapture - Date.now();
    nextCapture = Math.max(Date.now(), nextCapture) + CAPTURE_GAP;
    if (wait > 0) await sleep(wait);
    let url: string;
    try { url = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' }); }
    catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      if (/permission/i.test(m)) throw accessProblem();
      if (/MAX_CAPTURE/i.test(m)) { await sleep(1000); return this.screen(); }
      throw new CaptureProblem('other', `Chrome could not capture the page: ${m}`);
    }
    // The user may have switched tabs while the capture was taken.
    await this.requireVisible();
    return { bitmap: await createImageBitmap(await (await fetch(url)).blob()), viewport };
  }

  async grab(area: Area): Promise<TabShot> {
    const { bitmap, viewport } = await this.screen();
    if (!sameViewport(viewport, area.viewport)) {
      throw new CaptureProblem('viewport', `The page size or zoom has changed (${viewport.width} × ${viewport.height}, was ${area.viewport.width} × ${area.viewport.height}). Restore the window, side panel and zoom, or select the area again.`);
    }
    return this.crop(bitmap, area.rect, viewport);
  }

  crop(bitmap: ImageBitmap, rect: Rect, viewport: Viewport): TabShot {
    const r = cropRect(rect, viewport, bitmap.width, bitmap.height);
    const canvas = new OffscreenCanvas(r.width, r.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false })!;
    ctx.drawImage(bitmap, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
    return { canvas, pixels: ctx.getImageData(0, 0, r.width, r.height), scale: bitmap.width / viewport.width };
  }

  async pendingImages(): Promise<number> {
    let n = 0;
    for (const f of await this.inject()) n += await this.send<number>({ type: 'fb:pending' }, f.frameId).catch(() => 0);
    return n;
  }

  /** Origins of visible embedded frames that need separate permission. */
  async blockedFrames(): Promise<string[]> {
    const frames = await this.inject();
    const open = new Set(frames.map((f) => { try { return new URL(f.url).origin; } catch { return ''; } }));
    const found = new Set<string>();
    for (const f of frames) for (const src of await this.send<string[]>({ type: 'fb:frames' }, f.frameId).catch(() => [])) {
      const origin = new URL(src).origin;
      if (!open.has(origin)) found.add(origin);
    }
    return [...found];
  }

  async startPicker(label: string) {
    for (const f of await this.inject()) await this.send({ type: 'fb:pick', label }, f.frameId).catch(() => {});
  }

  async clear() {
    for (const f of await this.inject()) await this.send({ type: 'fb:clear' }, f.frameId).catch(() => {});
  }

  async press(method: Exclude<NavMethod, 'manual'>, direction: Direction, control?: Control) {
    const frames = await this.inject();
    let frameId = 0;
    if (control) {
      const key = (u: string) => { try { const x = new URL(u); return [x.origin + x.pathname, x.origin]; } catch { return [u, u]; } };
      const [path, origin] = key(control.frameUrl);
      const same = frames.filter((f) => key(f.url)[0] === path);
      const near = same.length ? same : frames.filter((f) => key(f.url)[1] === origin);
      let hit = near[0];
      if (near.length > 1) for (const f of near) if (await this.send<boolean>({ type: 'fb:locate', control }, f.frameId)) { hit = f; break; }
      if (!hit) throw new CaptureProblem('control', 'The part of the page with the button is gone or needs access. Pick the buttons again.');
      frameId = hit.frameId;
    }
    const problem = await this.send<string | null>({ type: 'fb:press', method, direction, control }, frameId);
    if (problem) throw new CaptureProblem(problem === DISABLED ? 'end' : 'control', problem);
  }

  /** Waits until the area differs from `before` and is steady. Null when time runs out. */
  async waitForChange(area: Area, before: Pixels, wait: WaitTimes): Promise<Pixels | null> {
    await sleep(wait.delay);
    const end = Date.now() + wait.max;
    let previous: Pixels | null = null;
    let since = 0;
    while (Date.now() < end) {
      const { pixels } = await this.grab(area);
      if (!previous || !isSame(previous, pixels)) since = Date.now();
      previous = pixels;
      // An empty screen is most likely still loading.
      if (!isSame(before, pixels) && !isFlat(pixels) && Date.now() - since >= wait.steady) return pixels;
      await sleep(100);
    }
    return previous && !isSame(before, previous) && Date.now() - since >= wait.steady ? previous : null;
  }
}
