import type { Area, Direction, PageFlag, Project, WaitTimes } from '../types';
import { isBlack, isFlat, isSame, isSimilar, type Pixels } from '../capture/image';
import { screenIndexes } from '../capture/geometry';

export interface Shot { pixels: Pixels; scale: number }

export type ProblemCode = 'end' | 'hidden' | 'closed' | 'viewport' | 'access' | 'blocked' | 'control' | 'storage' | 'other';

/** Something the user has to put right before the run can go on. */
export class CaptureProblem extends Error {
  constructor(readonly code: ProblemCode, message: string) { super(message); }
}

export interface Question {
  title: string;
  message: string;
  choices: { id: string; label: string }[];
  /** Shows the last saved page next to the question. */
  showLast?: boolean;
}

export type Activity = 'cover' | 'turning' | 'waiting' | 'slow' | 'saving' | 'asking';

export interface RunnerDeps<S extends Shot = Shot> {
  /** Captures the area, or throws a CaptureProblem. */
  grab(area: Area): Promise<S>;
  press(direction: Direction): Promise<void>;
  /** Visible images that are still loading. */
  pendingImages(): Promise<number>;
  ask(question: Question): Promise<string>;
  report(activity: Activity, project: Project): void;
  saveCover(shot: S): Promise<Project>;
  savePages(shot: S, indexes: number[], flags: PageFlag[], completed: number): Promise<Project>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface References { cover?: Pixels; start?: Pixels; last?: Pixels }
/** 'finish' means the user says the book has ended; the saved pages are the whole book. */
export type Outcome = { state: 'done' } | { state: 'finish' } | { state: 'paused'; problem?: CaptureProblem };

class Paused extends Error {}
class Finished extends Error {}

type Position =
  | 'unknown'
  | 'onLast' // the last saved screen is still showing
  | 'turned' // Next was pressed; the new page may still be loading
  | 'onNew'; // an unsaved page is showing

export const FINISH_LABEL = 'This Is the Last Page – Finish Capture';
const FINISH = { id: 'finish', label: FINISH_LABEL };
const STOP = { id: 'stop', label: 'Pause here' };

/**
 * Captures the pages of one project in order. One instance lives as long as the panel,
 * so a paused run knows exactly where it stopped.
 */
export class Runner<S extends Shot = Shot> {
  private pauseRequested = false;
  private finishRequested = false;
  private position: Position = 'unknown';
  private last?: Pixels;
  /** Images that never finish, such as broken ones, are not waited for again. */
  private stuckImages = 0;

  constructor(private project: Project, private deps: RunnerDeps<S>, private refs: References) {
    this.last = refs.last;
  }

  pause() { this.pauseRequested = true; }

  /** Saves the page that is on its way, then ends the capture. */
  finishAfterPage() { this.finishRequested = true; }

  private get remaining() {
    const { openEnded, totalPages } = this.project.settings;
    return openEnded ? Infinity : totalPages - this.project.completed;
  }

  async run(): Promise<Outcome> {
    this.pauseRequested = this.finishRequested = false;
    try {
      if (this.project.hasCover && !this.project.coverDone) await this.captureCover();
      await this.locate();
      while (this.remaining > 0) {
        if (this.finishRequested && this.position === 'onLast') return { state: 'finish' };
        if (this.position === 'onLast') await this.turnToNew();
        await this.captureScreen();
      }
      return { state: 'done' };
    } catch (e) {
      if (e instanceof Finished) return { state: 'finish' };
      if (e instanceof Paused) return { state: 'paused' };
      if (e instanceof CaptureProblem) return { state: 'paused', problem: e };
      if (e instanceof DOMException && e.name === 'QuotaExceededError') {
        return { state: 'paused', problem: new CaptureProblem('storage', 'Storage is full. Free some disk space, then resume. All saved pages are safe.') };
      }
      return { state: 'paused', problem: new CaptureProblem('other', e instanceof Error ? e.message : String(e)) };
    }
  }

  private checkpoint() { if (this.pauseRequested) throw new Paused(); }

  private async ask(q: Omit<Question, 'choices'> & { choices: Question['choices'] }): Promise<string> {
    this.deps.report('asking', this.project);
    const answer = await this.deps.ask({ ...q, choices: [...q.choices, STOP] });
    if (answer === 'stop') throw new Paused();
    if (answer === 'finish') throw new Finished();
    this.checkpoint();
    return answer;
  }

  private get area() { return this.project.area!; }

  /** Turns to an unsaved page. A disabled button usually means the book has ended. */
  private async turnToNew() {
    for (;;) {
      try { return await this.turn('next', true); }
      catch (e) {
        if (!(e instanceof CaptureProblem) || e.code !== 'end') throw e;
        const answer = await this.ask({
          title: 'The Next button is switched off',
          message: 'This usually means the last page is showing. That page is already saved.',
          choices: [FINISH, { id: 'retry', label: 'Try the button again' }, { id: 'moved', label: 'I turned it myself' }],
          showLast: true,
        });
        if (answer === 'moved') { this.position = 'turned'; return; }
      }
    }
  }

  private async turn(direction: Direction, canFinish = false) {
    this.checkpoint();
    this.deps.report('turning', this.project);
    if (this.project.nav.method === 'manual') {
      await this.ask({
        title: direction === 'next' ? 'Turn to the next page' : 'Go back one page',
        message: 'Turn the page in the flipbook, then continue here.',
        choices: [{ id: 'ok', label: 'Page is turned' }, ...(canFinish ? [FINISH] : [])],
      });
    } else {
      await this.deps.press(direction);
    }
    if (direction === 'next') this.position = 'turned';
  }

  /**
   * Waits until the page has changed, its images have loaded and the screen holds still.
   * Next is never pressed again without the user: a slow page would be skipped.
   */
  private async settle(area: Area, before: Pixels | undefined, direction?: Direction, canFinish = false): Promise<{ shot: S; flags: PageFlag[] }> {
    const wait: WaitTimes = this.project.settings.wait;
    let max = wait.max;
    for (;;) {
      this.deps.report('waiting', this.project);
      await this.deps.sleep(wait.delay);
      const start = this.deps.now();
      let previous: S | undefined;
      let steadySince = 0;
      let reason: 'unchanged' | 'unsteady' | 'blank' | 'images';
      let shot: S;
      let waitingOnImages = 0;
      for (;;) {
        this.checkpoint();
        shot = await this.deps.grab(area);
        const now = this.deps.now();
        if (!previous || !isSame(previous.pixels, shot.pixels)) steadySince = now;
        previous = shot;
        const changed = !before || !isSame(before, shot.pixels);
        const steady = now - steadySince >= wait.steady;
        const flat = isFlat(shot.pixels);
        const pending = changed && steady && !flat ? await this.deps.pendingImages() : 0;
        if (changed && steady && !flat && pending <= this.stuckImages) return { shot, flags: [] };
        reason = !changed ? 'unchanged' : !steady ? 'unsteady' : flat ? 'blank' : 'images';
        waitingOnImages = pending;
        if (now - start >= max) break;
        if (now - start >= 5000) this.deps.report('slow', this.project);
        await this.deps.sleep(150);
      }

      if (reason === 'images') {
        this.stuckImages = waitingOnImages;
        return { shot, flags: ['images'] };
      }
      const longer = { id: 'longer', label: 'Wait longer' };
      if (reason === 'unchanged') {
        if (canFinish && this.finishRequested) throw new Finished();
        const answer = await this.ask({
          title: 'The page did not change',
          message: 'It may still be loading, or the button did not work. Check the flipbook first.',
          choices: [
            longer,
            ...(canFinish ? [FINISH] : []),
            ...(direction && this.project.nav.method !== 'manual' ? [{ id: 'press', label: 'Press the button again' }] : []),
            { id: 'moved', label: 'I turned it myself' },
            { id: 'keep', label: 'Next page really is identical' },
          ],
        });
        if (answer === 'keep') return { shot, flags: ['repeated'] };
        if (answer === 'press') await this.deps.press(direction!);
      } else if (reason === 'unsteady') {
        const answer = await this.ask({
          title: 'The page keeps moving',
          message: 'It may contain a video or animation, or it is still loading.',
          choices: [longer, { id: 'keep', label: 'Capture it anyway' }],
        });
        if (answer === 'keep') return { shot, flags: ['unsteady'] };
      } else {
        if (isBlack(shot.pixels)) {
          throw new CaptureProblem('blocked', 'The capture is completely black. This site may not allow capture, so the run has stopped.');
        }
        const answer = await this.ask({
          title: 'The page looks empty',
          message: 'It may still be loading, or it is a blank page in the book.',
          choices: [longer, { id: 'keep', label: 'Keep as a blank page' }, ...(canFinish ? [{ id: 'finish', label: 'Previous Page Was the Last – Finish Capture' }] : [])],
        });
        if (answer === 'keep') return { shot, flags: ['blank'] };
      }
      max = Math.max(max, wait.max * 2);
    }
  }

  private async captureScreen() {
    const before = this.position === 'onNew' && !this.last ? undefined : this.last;
    const { shot, flags } = await this.settle(this.area, before, this.position === 'turned' ? 'next' : undefined, this.project.completed > 0);
    this.checkpoint();
    this.deps.report('saving', this.project);
    const { totalPages, view, openEnded } = this.project.settings;
    const indexes = screenIndexes(this.project.completed, openEnded ? Infinity : totalPages, view === 'spread');
    this.project = await this.deps.savePages(shot, indexes, flags, this.project.completed + indexes.length);
    this.last = shot.pixels;
    this.position = 'onLast';
    this.deps.report('saving', this.project);
  }

  private async captureCover() {
    const cover = this.project.cover!;
    const onCover = async () => {
      const shot = await this.deps.grab(cover);
      return !!this.refs.cover && isSimilar(shot.pixels, this.refs.cover);
    };
    this.deps.report('cover', this.project);
    if (!(await onCover())) {
      if (this.project.nav.method !== 'manual') await this.travel('prev');
      if (!(await onCover())) {
        await this.ask({ title: 'Open the cover page', message: 'Go to the cover in the flipbook, then continue here.', choices: [{ id: 'ok', label: 'Cover is open' }] });
      }
    }
    const { shot } = await this.settle(cover, undefined);
    this.project = await this.deps.saveCover(shot);
    if (this.project.nav.method !== 'manual') await this.travel('next');
    this.position = 'unknown';
  }

  /** Moves between the cover and the starting page. */
  private async travel(direction: Direction) {
    for (let i = 0; i < this.project.settings.coverPresses; i++) {
      const before = (await this.deps.grab(this.area)).pixels;
      await this.turn(direction);
      await this.settle(this.area, before, direction);
    }
  }

  /** Works out which page is showing, and asks only when that is uncertain. */
  private async locate() {
    const { completed, settings } = this.project;
    if (this.remaining <= 0 || this.position === 'turned') return;
    const now = (await this.deps.grab(this.area)).pixels;
    if (completed > 0) {
      if (this.last && isSame(now, this.last)) { this.position = 'onLast'; return; }
      await this.ask({
        title: `Open page ${settings.startPage + completed}`,
        message: 'The flipbook is not showing the last saved page. Open the page that comes after it.',
        choices: [{ id: 'ok', label: 'Page is open' }],
        showLast: true,
      });
    } else if (!this.refs.start || !isSimilar(now, this.refs.start)) {
      await this.ask({
        title: 'Open the starting page',
        message: `Go to page ${settings.startPage} in the flipbook, then continue here.`,
        choices: [{ id: 'ok', label: 'Page is open' }],
      });
    }
    this.position = 'onNew';
  }
}
