import type { Worker } from 'tesseract.js';
import type { PageRecord } from '../types';
import { saveOcr } from '../store/db';
import { openOcr, recognizePage } from './ocr';

const active = new Set<Promise<void>>();
/** Resolves when no early reading is under way, so nothing it saves can arrive late. */
export const earlyReadingDone = async () => { while (active.size) await Promise.all(active); };

/** Reads pages while the capture is still running. Anything it does not finish is read later. */
export class EarlyReader {
  private queue: PageRecord[] = [];
  private busy = false;
  private stopped = false;
  constructor(private language: string) {}

  add(pages: PageRecord[]) {
    if (this.stopped) return;
    this.queue.push(...pages);
    this.wake();
    if (this.busy) return;
    this.busy = true;
    const work = this.work().finally(() => active.delete(work));
    active.add(work);
  }

  private async work() {
    let worker: Worker | undefined;
    try {
      while (!this.stopped) {
        const p = this.queue.shift();
        // Keeps the engine open while the capture runs; starting it takes seconds.
        if (!p) { await new Promise<void>((ok) => { this.wake = ok; }); continue; }
        worker ??= await openOcr(this.language);
        await saveOcr(p, await recognizePage(worker, p.image));
      }
    } catch { this.stopped = true; }
    await worker?.terminate().catch(() => {});
  }
  private wake = () => {};

  /** Finishes the page it is on, then ends. Cutting recognition off in the middle is not safe. */
  stop() { this.stopped = true; this.queue = []; this.wake(); }
}
