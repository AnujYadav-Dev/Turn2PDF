import { defaultSettings, type OcrResult, type PageRecord, type PdfRecord, type Project, type SiteSetup } from '../types';

// The extension's first name. Changing it would hide every saved project.
const NAME = 'flipbook-to-pdf';
let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  return (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('projects', { keyPath: 'id' });
      db.createObjectStore('pages', { keyPath: ['projectId', 'index'] });
      db.createObjectStore('pdfs', { keyPath: 'projectId' });
      db.createObjectStore('setups', { keyPath: 'origin' });
      db.createObjectStore('languages');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { opening = null; reject(req.error); };
  }));
}

const wrap = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

/** Runs fn in one transaction and resolves only when it is committed to disk. */
async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => Promise<T> | T): Promise<T> {
  const t = (await open()).transaction(stores, mode, { durability: 'strict' });
  const done = new Promise<void>((ok, no) => { t.oncomplete = () => ok(); t.onabort = t.onerror = () => no(t.error); });
  done.catch(() => {});
  const result = await fn(t);
  await done;
  return result;
}

const pageRange = (id: string) => IDBKeyRange.bound([id, -Infinity], [id, Infinity]);

export const listProjects = async () =>
  (await tx(['projects'], 'readonly', (t) => wrap<Project[]>(t.objectStore('projects').getAll()))).sort((a, b) => b.updatedAt - a.updatedAt);

export const getProject = (id: string) => tx(['projects'], 'readonly', (t) => wrap<Project | undefined>(t.objectStore('projects').get(id)));

/** "Name", "Name (2)", "Name (3)"… so a new project never replaces an old one. */
export function uniqueName(name: string, taken: string[]): string {
  const base = name.trim() || 'Untitled flipbook';
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!used.has(`${base} (${i})`.toLowerCase())) return `${base} (${i})`;
}

export async function createProject(name: string, url: string): Promise<Project> {
  const now = Date.now();
  const project: Project = {
    id: crypto.randomUUID(), name: uniqueName(name, (await listProjects()).map((p) => p.name)),
    origin: new URL(url).origin, url, status: 'draft', rightsConfirmedAt: now, hasCover: false,
    nav: { method: 'element' }, settings: defaultSettings(), step: 0, completed: 0, coverDone: false, createdAt: now, updatedAt: now,
  };
  await tx(['projects'], 'readwrite', (t) => wrap(t.objectStore('projects').add(project)));
  return project;
}

export async function updateProject(id: string, patch: Partial<Project>): Promise<Project> {
  return tx(['projects'], 'readwrite', async (t) => {
    const s = t.objectStore('projects');
    const current = await wrap<Project | undefined>(s.get(id));
    if (!current) throw new Error('This project no longer exists.');
    const next = { ...current, ...patch, id, updatedAt: Date.now() };
    await wrap(s.put(next));
    return next;
  });
}

/** Saves the pages of one screen together with the progress they represent. */
export async function saveScreen(id: string, pages: PageRecord[], progress: Partial<Project>): Promise<Project> {
  return tx(['projects', 'pages'], 'readwrite', async (t) => {
    const s = t.objectStore('projects');
    const current = await wrap<Project | undefined>(s.get(id));
    if (!current) throw new Error('This project no longer exists.');
    for (const p of pages) t.objectStore('pages').put(p);
    const next = { ...current, ...progress, id, updatedAt: Date.now() };
    await wrap(s.put(next));
    return next;
  });
}

export const savePage = (page: PageRecord) => tx(['pages'], 'readwrite', (t) => wrap(t.objectStore('pages').put(page)));
export const getPages = (id: string) => tx(['pages'], 'readonly', (t) => wrap<PageRecord[]>(t.objectStore('pages').getAll(pageRange(id))));
export const getPage = (id: string, index: number) => tx(['pages'], 'readonly', (t) => wrap<PageRecord | undefined>(t.objectStore('pages').get([id, index])));

/** Stores recognized text, unless the page was replaced, moved or deleted meanwhile. */
export const saveOcr = (page: PageRecord, result: OcrResult | undefined) => tx(['pages'], 'readwrite', async (t) => {
  const s = t.objectStore('pages');
  const all = await wrap<PageRecord[]>(s.getAll(pageRange(page.projectId)));
  const now = all.find((p) => (page.stamp ? p.stamp === page.stamp : p.index === page.index && !p.stamp));
  if (now) await wrap(s.put({ ...now, ocr: result ? 'done' : 'failed', ocrResult: result }));
});

/** Rewrites all pages of a project in one step, together with its new state. */
async function replacePages(id: string, change: (p: Project, pages: PageRecord[]) => { pages: PageRecord[]; patch: Partial<Project> }): Promise<Project> {
  return tx(['projects', 'pages'], 'readwrite', async (t) => {
    const project = await wrap<Project | undefined>(t.objectStore('projects').get(id));
    if (!project) throw new Error('This project no longer exists.');
    const s = t.objectStore('pages');
    const { pages, patch } = change(project, await wrap<PageRecord[]>(s.getAll(pageRange(id))));
    s.delete(pageRange(id));
    for (const p of pages) s.put(p);
    const next = { ...project, ...patch, id, updatedAt: Date.now() };
    await wrap(t.objectStore('projects').put(next));
    return next;
  });
}

/** The user says the book ends here: `count` pages are the whole book. */
export const finishAt = (id: string, count: number) => replacePages(id, (p, pages) => ({
  pages: pages.filter((x) => x.index < count),
  patch: { completed: count, status: 'paused', settings: { ...p.settings, openEnded: false, totalPages: count } },
}));

/** Removes one page and closes the gap in order and numbering. */
export const deletePage = (id: string, index: number) => replacePages(id, (p, saved) => {
  // Halves are recorded first: after the gap closes, even and odd no longer tell them apart.
  const pages = p.settings.view === 'spread' ? saved.map((x) => (x.index < 0 ? x : { ...x, half: x.half ?? ((x.index % 2) as 0 | 1) })) : saved;
  if (index < 0) return { pages: pages.filter((x) => x.index !== index), patch: { hasCover: false, coverDone: false, status: 'paused' } };
  const whole = !p.settings.openEnded && p.completed >= p.settings.totalPages;
  return {
    pages: pages.filter((x) => x.index !== index).map((x) => (x.index > index ? { ...x, index: x.index - 1, label: String(p.settings.startPage + x.index - 1) } : x)),
    patch: { completed: p.completed - 1, status: 'paused', settings: { ...p.settings, totalPages: whole ? p.settings.totalPages - 1 : p.settings.totalPages } },
  };
});

/** Replaces every book page with its two halves. */
export const splitSaved = (id: string, halves: Map<number, [PageRecord, PageRecord]>, splitAt: number) => replacePages(id, (p, pages) => ({
  pages: pages.flatMap((x) => {
    if (x.index < 0) return [x];
    const pair = halves.get(x.index);
    if (!pair) throw new Error('The pages changed during the split. Try again.');
    return pair.map((h, i) => ({ ...h, index: x.index * 2 + i, label: String(p.settings.startPage + x.index * 2 + i), half: i as 0 | 1 }));
  }),
  patch: { completed: p.completed * 2, status: 'paused', settings: { ...p.settings, view: 'spread', splitAt, splitFixed: true, totalPages: p.settings.totalPages * 2 } },
}));

/** Marks every page for recognition again, for example after a language change. */
export const resetOcr = (id: string) => replacePages(id, (_, pages) => ({ pages: pages.map((x) => ({ ...x, ocr: 'pending' as const, ocrResult: undefined })), patch: {} }));

/** Adds a project from a backup file under a new id. */
export async function addProject(project: Project, pages: PageRecord[], pdf?: PdfRecord): Promise<Project> {
  const saved = { ...project, name: uniqueName(project.name, (await listProjects()).map((p) => p.name)) };
  await tx(['projects', 'pages', 'pdfs'], 'readwrite', (t) => {
    t.objectStore('projects').add(saved);
    for (const p of pages) t.objectStore('pages').add(p);
    if (pdf) t.objectStore('pdfs').add(pdf);
  });
  return saved;
}

/** Removes captured pages and the PDF, and keeps the configuration. */
export const clearPages = (id: string) => tx(['pages', 'pdfs'], 'readwrite', (t) => {
  t.objectStore('pages').delete(pageRange(id));
  t.objectStore('pdfs').delete(id);
});

export const deleteProject = (id: string) => tx(['projects', 'pages', 'pdfs'], 'readwrite', (t) => {
  t.objectStore('projects').delete(id);
  t.objectStore('pages').delete(pageRange(id));
  t.objectStore('pdfs').delete(id);
});

export const savePdf = (pdf: PdfRecord) => tx(['pdfs'], 'readwrite', (t) => wrap(t.objectStore('pdfs').put(pdf)));
export const getPdf = (id: string) => tx(['pdfs'], 'readonly', (t) => wrap<PdfRecord | undefined>(t.objectStore('pdfs').get(id)));

export const saveSetup = (s: SiteSetup) => tx(['setups'], 'readwrite', (t) => wrap(t.objectStore('setups').put(s)));
export const getSetup = (origin: string) => tx(['setups'], 'readonly', (t) => wrap<SiteSetup | undefined>(t.objectStore('setups').get(origin)));
export const listSetups = () => tx(['setups'], 'readonly', (t) => wrap<SiteSetup[]>(t.objectStore('setups').getAll()));
export const deleteSetup = (origin: string) => tx(['setups'], 'readwrite', (t) => wrap(t.objectStore('setups').delete(origin)));

export const saveLanguage = (code: string, data: Uint8Array) => tx(['languages'], 'readwrite', (t) => wrap(t.objectStore('languages').put(data, code)));
export const getLanguage = (code: string) => tx(['languages'], 'readonly', (t) => wrap<Uint8Array | undefined>(t.objectStore('languages').get(code)));

/** Runs that were cut off by a closed panel or browser become paused. */
export async function recoverInterrupted(isActive: (id: string) => Promise<boolean>): Promise<void> {
  for (const p of await listProjects()) {
    if ((p.status === 'capturing' || p.status === 'processing') && !(await isActive(p.id))) await updateProject(p.id, { status: 'paused' });
  }
}
