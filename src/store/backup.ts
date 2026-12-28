import { defaultSettings, SPEEDS, type Area, type Control, type NavConfig, type PageRecord, type PdfRecord, type Project, type Settings } from '../types';

const MAGIC = 'FLIPBOOK-BACKUP-1\n';
const PARTS = ['cover', 'start', 'last'] as const;
interface Header { project: Project; pages: Omit<PageRecord, 'image' | 'projectId'>[]; pdf?: Omit<PdfRecord, 'blob' | 'projectId'>; sizes: { pages: number[]; pdf: number; screens: number[] } }

/** One file: a short text header, then the images exactly as saved. */
export function packBackup(project: Project, pages: PageRecord[], pdf?: PdfRecord): Blob {
  const { coverScreen, startScreen, lastScreen, nextPreview: _n, prevPreview: _p, ...plain } = project;
  const screens = [coverScreen, startScreen, lastScreen];
  const strip = ({ image: _i, projectId: _d, ...rest }: PageRecord) => rest;
  let pdfInfo: Header['pdf'];
  if (pdf) { const { blob: _b, projectId: _d, downloadId: _x, path: _y, word: _w, ...rest } = pdf; pdfInfo = rest; }
  const header: Header = { project: plain as Project, pages: pages.map(strip), pdf: pdfInfo, sizes: { pages: pages.map((p) => p.image.size), pdf: pdf?.blob.size ?? 0, screens: screens.map((s) => s?.size ?? 0) } };
  const text = new TextEncoder().encode(JSON.stringify(header));
  const length = new Uint8Array(new Uint32Array([text.length]).buffer);
  return new Blob([MAGIC, length, text, ...pages.map((p) => p.image), ...(pdf ? [pdf.blob] : []), ...screens.filter((s): s is Blob => !!s)], { type: 'application/octet-stream' });
}

export interface Backup { project: Project; pages: PageRecord[]; pdf?: PdfRecord }

const bad = () => new Error('This backup file is damaged or is not a Turn2PDF backup.');
const num = (v: unknown, min: number, max: number): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad(); return v; };
const str = (v: unknown, max: number): string => { if (typeof v !== 'string' || v.length > max) throw bad(); return v; };
const pick = <T,>(v: unknown, allowed: readonly T[], fallback: T) => (allowed.includes(v as T) ? (v as T) : fallback);
const list = (v: unknown, max: number): Record<string, never>[] => { if (!Array.isArray(v) || v.length > max || v.some((x) => !x || typeof x !== 'object')) throw bad(); return v; };

const rect = (r: Area['rect']) => ({ x: num(r?.x, -1e5, 1e5), y: num(r?.y, -1e5, 1e5), width: num(r?.width, 0, 1e5), height: num(r?.height, 0, 1e5) });
const area = (a?: Area): Area | undefined => a && { rect: rect(a.rect), viewport: { width: num(a.viewport?.width, 1, 1e5), height: num(a.viewport?.height, 1, 1e5), dpr: num(a.viewport?.dpr, 0.1, 20) } };
const control = (c?: Control): Control | undefined => c && {
  frameUrl: str(c.frameUrl, 8000), selector: (Array.isArray(c.selector) ? c.selector : []).slice(0, 20).map((s) => str(s, 4000)), tag: str(c.tag, 60), label: str(c.label, 200),
  point: { x: num(c.point?.x, -1e5, 1e5), y: num(c.point?.y, -1e5, 1e5) }, size: { width: num(c.size?.width, 0, 1e5), height: num(c.size?.height, 0, 1e5) },
};

function settings(s: Settings): Settings {
  const d = defaultSettings();
  return {
    startPage: num(s?.startPage, 0, 1e5), totalPages: num(s.totalPages, 0, 1e5), openEnded: !!s.openEnded, view: pick(s.view, ['single', 'spread'] as const, 'single'),
    splitAt: num(s.splitAt, 0, 1), splitFixed: !!s.splitFixed, coverPresses: num(s.coverPresses, 0, 1000), speed: pick(s.speed, [...Object.keys(SPEEDS), 'custom'] as Settings['speed'][], 'normal'),
    wait: { delay: num(s.wait?.delay, 0, 60_000), steady: num(s.wait.steady, 0, 10_000), max: num(s.wait.max, 1000, 300_000) },
    language: pick(s.language, ['eng', 'hin', 'fra', 'deu', 'spa'], d.language), quality: pick(s.quality, ['best', 'high', 'small'] as const, 'high'), format: pick(s.format, ['pdf', 'docx'] as const, 'pdf'), rotation: pick(s.rotation, [0, 90, 180, 270] as const, 0),
  };
}

/** Reads a backup. Every value is checked, because the file may come from anywhere. */
export async function readBackup(file: Blob): Promise<Backup> {
  const start = MAGIC.length + 4;
  if ((await file.slice(0, MAGIC.length).text()) !== MAGIC) throw bad();
  const length = new Uint32Array(await file.slice(MAGIC.length, start).arrayBuffer())[0];
  if (!length || start + length > file.size) throw bad();
  let h: Header;
  try { h = JSON.parse(await file.slice(start, start + length).text()); } catch { throw bad(); }
  if (!h?.project || !h.sizes) throw bad();

  const infos = list(h.pages, 10_002) as unknown as Header['pages'];
  const sizes = (Array.isArray(h.sizes.pages) ? h.sizes.pages : []).map((s) => num(s, 1, 1e9));
  const screens = PARTS.map((_, i) => num(h.sizes.screens?.[i] ?? 0, 0, 1e9));
  const pdfSize = num(h.sizes.pdf ?? 0, 0, 4e9);
  if (sizes.length !== infos.length || start + length + [...sizes, ...screens, pdfSize].reduce((a, b) => a + b, 0) !== file.size) throw bad();
  let at = start + length;
  // Copies the bytes, so the project does not depend on the backup file afterwards.
  const take = async (size: number, type: string) => { const b = new Blob([await file.slice(at, at + size).arrayBuffer()], { type }); at += size; return b; };

  const id = crypto.randomUUID(), now = Date.now(), p = h.project;
  let url: URL;
  try { url = new URL(str(p.url, 8000)); } catch { throw bad(); }
  if (!/^https?:$/.test(url.protocol)) throw bad();

  const pages: PageRecord[] = [];
  for (const [i, x] of infos.entries()) {
    const image = await take(sizes[i], 'image/png');
    const o = x.ocr === 'done' ? x.ocrResult : undefined;
    pages.push({
      projectId: id, index: num(x.index, -1, 10_000), label: str(x.label, 40), image, width: num(x.width, 1, 1e5), height: num(x.height, 1, 1e5), scale: num(x.scale, 0.1, 20),
      flags: (['repeated', 'blank', 'unsteady', 'images'] as const).filter((f) => Array.isArray(x.flags) && x.flags.includes(f)), half: x.half === 0 || x.half === 1 ? x.half : undefined,
      stamp: crypto.randomUUID(), ocr: o ? 'done' : 'pending',
      ocrResult: o && {
        width: num(o.width, 1, 1e5), height: num(o.height, 1, 1e5), confidence: num(o.confidence, 0, 100), doubt: num(o.doubt ?? 0, 0, 1),
        lines: list(o.lines, 20_000).map((l: unknown) => { const v = l as { box: Area['rect']; par?: number }; return { box: rect(v.box), par: v.par === undefined ? undefined : num(v.par, 0, 1e6) }; }),
        words: list(o.words, 100_000).map((w: unknown) => { const v = w as { text: string; box: Area['rect']; line: number }; return { text: str(v.text, 500), box: rect(v.box), line: num(v.line, 0, Math.max(0, o.lines.length - 1)) }; }),
      },
    });
  }
  const order = pages.map((x) => x.index).filter((i) => i >= 0);
  if (new Set(pages.map((x) => x.index)).size !== pages.length || order.some((v, i) => v !== i)) throw bad();

  let pdf: PdfRecord | undefined;
  if (h.pdf && pdfSize) {
    const v = h.pdf.verification, names = (a: unknown) => (Array.isArray(a) ? a : []).slice(0, 10_002).map((s) => str(s, 40));
    pdf = {
      projectId: id, blob: await take(pdfSize, 'application/pdf'), size: pdfSize, pages: num(h.pdf.pages, 1, 10_002), partial: !!h.pdf.partial, createdAt: num(h.pdf.createdAt, 0, 1e14),
      verification: { state: pick(v?.state, ['searchable', 'partial', 'none'] as const, 'none'), pageCount: num(v?.pageCount, 0, 10_002), failedPages: names(v?.failedPages), textlessPages: names(v?.textlessPages) },
    };
  } else if (pdfSize) throw bad();
  const [coverScreen, startScreen, lastScreen] = [await take(screens[0], 'image/png'), await take(screens[1], 'image/png'), await take(screens[2], 'image/png')].map((b) => (b.size ? b : undefined));

  const s = settings(p.settings), completed = order.length;
  const nav: NavConfig = { method: pick(p.nav?.method, ['element', 'point', 'key', 'manual'] as const, 'element'), next: control(p.nav?.next), prev: control(p.nav?.prev) };
  const whole = !s.openEnded && s.totalPages > 0 && completed >= s.totalPages;
  const project: Project = {
    id, name: str(p.name, 200), origin: url.origin, url: url.href, rightsConfirmedAt: now, hasCover: !!p.hasCover, coverDone: pages.some((x) => x.index === -1),
    cover: area(p.cover), area: area(p.area), nav, settings: s, completed, coverScreen, startScreen, lastScreen, navTested: false, createdAt: now, updatedAt: now,
    // Window size and buttons differ between computers, so an unfinished book goes through setup again.
    status: whole ? (pdf && !pdf.partial ? 'complete' : 'paused') : 'draft', step: whole ? 5 : 1,
  };
  return { project, pages, pdf };
}
