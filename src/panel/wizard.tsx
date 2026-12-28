import { useEffect, useRef, useState } from 'preact/hooks';
import type { Area, Control, Direction, Project, Rotation, Settings, SpeedPreset } from '../types';
import { SPEEDS } from '../types';
import type { ContentEvent } from '../content/messages';
import { areaProblem, looksLikeSpread } from '../capture/geometry';
import { findFold } from '../capture/image';
import { toPng, type FlipbookTab } from '../capture/tab';
import * as db from '../store/db';
import { downloadLanguage, LANGUAGE_HOST, LANGUAGES, languageName, languageReady } from '../ocr/languages';
import { openOcr, rateSharpness, recognizePage, type Sharpness } from '../ocr/ocr';
import { cutPages, freeSpace, projectTab, resetRun, rotate, testNavigation } from './session';
import { BlobImage, Button, bytes, Dialog, Icon, message, Note, Options, FORMATS, WORD_NOTE } from './ui';

export const STEPS = ['Cover', 'Page area', 'Buttons', 'Settings', 'Preview', 'Capture'];

export function Stepper({ step }: { step: number }) {
  return (
    <ol class="steps" aria-label="Setup steps">
      {STEPS.map((s, i) => <li key={s} class={i < step ? 'done' : i === step ? 'now' : ''} aria-current={i === step ? 'step' : undefined}><b>{i < step ? <Icon name="check" /> : i + 1}</b><span>{s}</span></li>)}
    </ol>
  );
}

export type Save = (patch: Partial<Project>) => Promise<Project>;
interface StepProps { project: Project; save: Save; go: (step: number) => void }

/** Runs page events for one tab while the component is mounted. */
function useContent(handler: (e: ContentEvent, tabId?: number) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const on = (m: ContentEvent, s: chrome.runtime.MessageSender) => { if (m?.type?.startsWith('fb:')) ref.current(m, s.tab?.id); };
    chrome.runtime.onMessage.addListener(on);
    return () => chrome.runtime.onMessage.removeListener(on);
  }, []);
}

function AreaPicker({ project, area, saved, hint, onDone }: { project: Project; area?: Area; saved?: Blob; hint: string; onDone: (area: Area, image: Blob) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [size, setSize] = useState('');
  const live = useRef<{ tab: FlipbookTab; bitmap: ImageBitmap; vw: number } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  const stop = () => { live.current?.bitmap.close(); live.current = null; setBusy(false); setSize(''); };
  useEffect(() => () => { void live.current?.tab.clear().catch(() => {}); live.current = null; }, []);

  const start = async () => {
    setError(''); setBusy(true);
    try {
      const tab = await projectTab(project);
      await tab.clear();
      const { bitmap, viewport } = await tab.screen();
      live.current = { tab, bitmap, vw: viewport.width };
      await tab.send({ type: 'fb:select', initial: area?.rect, hint });
    } catch (e) { stop(); setError(message(e)); }
  };
  useContent(async (e, tabId) => {
    const l = live.current;
    if (!l || tabId !== l.tab.tabId) return;
    if (e.type === 'fb:select-cancelled') return stop();
    if (e.type !== 'fb:selection') return;
    if (!e.done) {
      const s = l.bitmap.width / l.vw, c = canvas.current;
      setSize(`${Math.round(e.rect.width)} × ${Math.round(e.rect.height)}`);
      if (c && e.rect.width >= 1 && e.rect.height >= 1) {
        c.width = Math.max(1, Math.round(e.rect.width * s)); c.height = Math.max(1, Math.round(e.rect.height * s));
        c.getContext('2d')!.drawImage(l.bitmap, e.rect.x * s, e.rect.y * s, c.width, c.height, 0, 0, c.width, c.height);
      }
      return;
    }
    const next: Area = { rect: e.rect, viewport: e.viewport };
    try {
      const problem = areaProblem(next);
      if (problem) throw new Error(problem);
      await l.tab.clear();
      const shot = await l.tab.grab(next);
      await onDone(next, await toPng(shot.canvas));
      stop();
    } catch (err) { stop(); setError(message(err)); }
  });

  return (
    <div class="stack">
      {(busy || saved) && (
        <div class="stack tight">
          <div class="shot">{busy ? <canvas ref={canvas} aria-label="Live preview" /> : <BlobImage blob={saved!} alt="Selected area" />}</div>
          <p class="small muted num">{busy ? (size ? `Selecting ${size} px. Press Confirm in the page.` : 'Draw a rectangle on the page.') : area && `${Math.round(area.rect.width)} × ${Math.round(area.rect.height)} px`}</p>
        </div>
      )}
      {error && <Note kind="bad">{error}</Note>}
      {busy
        ? <Button onClick={() => { void live.current?.tab.clear().catch(() => {}); stop(); }}>Cancel selection</Button>
        : <Button kind={saved ? '' : 'primary'} icon="crop" onClick={start}>{saved ? 'Reselect' : 'Select area'}</Button>}
    </div>
  );
}

function CoverStep({ project, save, go }: StepProps) {
  const [choice, setChoice] = useState<'yes' | 'no' | undefined>(project.hasCover ? 'yes' : project.step > 0 ? 'no' : undefined);
  const ready = choice === 'no' || (choice === 'yes' && !areaProblem(project.cover) && !!project.coverScreen);
  return (
    <>
      <main>
        <h2>Does your document have a separate cover page?</h2>
        <Options legend="" name="cover" value={choice} onPick={async (v) => { setChoice(v); await save({ hasCover: v === 'yes' }); }}
          items={[{ id: 'yes', label: 'Yes', hint: 'Cover has its own size' }, { id: 'no', label: 'No', hint: 'Every page is alike' }]} />
        {choice === 'yes' && (
          <div class="card stack">
            <p>Open the cover in the flipbook. Then select its visible area.</p>
            <AreaPicker project={project} area={project.cover} saved={project.coverScreen} hint="Draw around the cover" onDone={async (cover, coverScreen) => { await save({ cover, coverScreen, coverDone: false }); }} />
          </div>
        )}
      </main>
      <footer><Button kind="primary" disabled={!ready} onClick={() => go(1)}>Continue</Button></footer>
    </>
  );
}

function AreaStep({ project, save, go }: StepProps) {
  const [image, setImage] = useState(project.startScreen);
  const { settings, area } = project;
  const setView = (view: Settings['view']) => save({ settings: { ...settings, view } });
  const wide = !!area && looksLikeSpread(area.rect.width, area.rect.height);
  return (
    <>
      <main>
        <div class="stack tight">
          <h2>Select the page area</h2>
          <p class="muted">Open a normal page. Draw around the paper only, without toolbars.</p>
        </div>
        <Options legend="What does the flipbook show?" name="mode" value={settings.view} onPick={setView}
          items={[{ id: 'single', label: 'Single Page', hint: 'One page at a time' }, { id: 'spread', label: 'Two-Page Spread', hint: 'Select both pages together' }]} />
        {wide && settings.view === 'single' && <Note kind="warn"><div class="stack"><span>This area is wide. If it shows two pages, use Two-Page Spread. Then each page is read on its own.</span><Button onClick={() => setView('spread')}>Use Two-Page Spread</Button></div></Note>}
        {area && !wide && settings.view === 'spread' && <Note kind="warn">This area is narrow for two pages. Check that both pages are selected.</Note>}
        <div class="card"><AreaPicker project={project} area={project.area} saved={image} hint="Draw around the page" onDone={async (area, img) => { setImage(img); await save({ area, startScreen: img, navTested: false }); }} /></div>
        {project.area && !image && <Note>A saved area is ready for this site. Select it again only if the window size changed.</Note>}
        <p class="small muted">Tip: a larger page gives sharper text. Make the window wide before selecting, and keep its size.</p>
      </main>
      <footer><Button onClick={() => go(0)}>Back</Button><Button kind="primary" disabled={!!areaProblem(project.area)} onClick={() => go(2)}>Continue</Button></footer>
    </>
  );
}

const SPEED_ITEMS: { id: SpeedPreset; label: string; hint: string }[] = [
  { id: 'fast', label: 'Fast', hint: 'Pages show at once' },
  { id: 'normal', label: 'Normal', hint: 'Short loading' },
  { id: 'slow', label: 'Slow', hint: 'Often loading' },
  { id: 'verySlow', label: 'Very slow', hint: 'Weak connection' },
  { id: 'custom', label: 'Custom', hint: 'Set the seconds' },
];

function SpeedField({ settings, onChange }: { settings: Settings; onChange: (s: Partial<Settings>) => void }) {
  const w = settings.wait;
  const sec = (key: keyof typeof w, label: string, min: number, max: number) => (
    <label class="field small">{label}
      <input type="number" step="0.5" min={min} max={max} value={w[key] / 1000} onChange={(e) => { const v = Math.min(max, Math.max(min, Number(e.currentTarget.value) || min)); e.currentTarget.value = String(v); onChange({ wait: { ...w, [key]: v * 1000 } }); }} />
    </label>
  );
  return (
    <div class="stack">
      <Options legend="How fast do pages load?" name="speed" value={settings.speed} items={SPEED_ITEMS} onPick={(speed) => onChange({ speed, wait: speed === 'custom' ? w : { ...SPEEDS[speed] } })} />
      {settings.speed === 'custom'
        ? <div class="three">{sec('delay', 'Delay (sec)', 0, 60)}{sec('steady', 'Hold still (sec)', 0.3, 10)}{sec('max', 'Longest wait (sec)', 5, 300)}</div>
        : <p class="small muted num">Waits {w.delay / 1000} sec after each turn, then up to {w.max / 1000} sec until the page has loaded and holds still.</p>}
    </div>
  );
}

function ButtonsStep({ project, save, go }: StepProps) {
  const [picking, setPicking] = useState<Direction | null>(null);
  const [blocked, setBlocked] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const tab = useRef<FlipbookTab | null>(null);
  const { nav } = project;

  const check = async () => { try { tab.current = await projectTab(project); setBlocked(await tab.current.blockedFrames()); setError(''); } catch (e) { setError(message(e)); } };
  useEffect(() => { void check(); return () => void tab.current?.clear().catch(() => {}); }, []);

  const pick = async (d: Direction) => {
    setError('');
    try { tab.current = await projectTab(project); setPicking(d); await tab.current.startPicker(d === 'next' ? 'Next Page' : 'Previous Page'); }
    catch (e) { setPicking(null); setError(message(e)); }
  };
  useContent(async (e, tabId) => {
    if (!picking || tabId !== tab.current?.tabId) return;
    if (e.type === 'fb:pick-cancelled') { setPicking(null); void tab.current?.clear(); return; }
    if (e.type !== 'fb:picked') return;
    const d = picking;
    setPicking(null);
    try {
      await tab.current!.clear();
      let preview: Blob | undefined;
      const b = e.control.box;
      if (b) {
        const { bitmap, viewport } = await tab.current!.screen();
        const x = Math.max(0, b.x - 6), y = Math.max(0, b.y - 6);
        const rect = { x, y, width: Math.min(viewport.width - x, b.width + 12), height: Math.min(viewport.height - y, b.height + 12) };
        if (rect.width > 1 && rect.height > 1) preview = await toPng(tab.current!.crop(bitmap, rect, viewport).canvas);
      }
      await save({ nav: { ...nav, method: nav.method === 'manual' ? 'element' : nav.method, [d]: e.control }, [d === 'next' ? 'nextPreview' : 'prevPreview']: preview, navTested: false });
    } catch (err) { setError(message(err)); }
  });

  const test = async () => {
    setError(''); setStatus('Testing…');
    try {
      const t = await projectTab(project);
      await t.clear();
      const r = await testNavigation(t, project.area!, nav, project.settings.wait, setStatus);
      if (r.ok) await save({ nav: { ...nav, method: r.method }, navTested: true }); else setError(r.message);
    } catch (e) { setError(message(e)); }
    setStatus('');
  };
  const allow = async () => {
    // Must be the first call in the click, or Chrome ignores the request.
    const ok = await chrome.permissions.request({ origins: blocked.map((o) => `${o}/*`) }).catch(() => false);
    if (ok) await check(); else setError('Access was not given. You can still turn pages yourself.');
  };
  const manual = nav.method === 'manual';
  const row = (d: Direction, c: Control | undefined, preview?: Blob) => (
    <div class="item">
      {preview ? <BlobImage blob={preview} class="thumb" alt="" /> : <span class="thumb"><Icon name={d === 'next' ? 'next' : 'back'} /></span>}
      <div class="grow"><div class="title">{d === 'next' ? 'Next Page' : 'Previous Page'}</div><div class="small muted clip">{picking === d ? 'Click it in the flipbook…' : c ? c.label || 'Selected point' : 'Not selected'}</div></div>
      {picking === d ? <Button onClick={() => { setPicking(null); void tab.current?.clear(); }}>Cancel</Button> : <Button kind={c ? '' : 'primary'} disabled={!!status || !!picking} onClick={() => pick(d)}>{c ? 'Change' : 'Select'}</Button>}
    </div>
  );
  return (
    <>
      <main>
        <div class="stack tight"><h2>Show me the page buttons</h2><p class="muted">Select both buttons in the flipbook. The test turns one page forward and back.</p></div>
        {blocked.length > 0 && !manual && (
          <Note kind="warn"><div class="stack"><span>The flipbook is embedded from {blocked.map((b) => new URL(b).host).join(', ')}. Its buttons need separate access.</span><Button onClick={allow}>Allow access</Button></div></Note>
        )}
        {!manual && <div class="card list">{row('next', nav.next, project.nextPreview)}{row('prev', nav.prev, project.prevPreview)}</div>}
        {!manual && <SpeedField settings={project.settings} onChange={(s) => save({ settings: { ...project.settings, ...s } })} />}
        {status && <Note>{status}</Note>}
        {error && <Note kind="bad">{error}</Note>}
        {project.navTested && !manual && !status && <Note kind="ok">Both directions work{nav.method === 'key' ? ' with the arrow keys' : nav.method === 'point' ? ' by position' : ''}.</Note>}
        {!manual && <Button kind={nav.next && nav.prev && !project.navTested ? 'primary' : ''} busy={!!status} disabled={!nav.next || !nav.prev || !!picking} icon="play" onClick={test}>{project.navTested ? 'Test again' : 'Test both buttons'}</Button>}
        <label class="check"><input type="checkbox" checked={manual} disabled={!!status} onChange={(e) => { setError(''); void save({ nav: { ...nav, method: e.currentTarget.checked ? 'manual' : 'element' }, navTested: false }); }} /><span>I will turn the pages myself<br /><span class="small muted">Use this when the buttons cannot be controlled.</span></span></label>
      </main>
      <footer><Button disabled={!!status} onClick={() => go(1)}>Back</Button><Button kind="primary" disabled={!!status || !(manual || project.navTested)} onClick={() => go(3)}>Continue</Button></footer>
    </>
  );
}

function SettingsStep({ project, save, go }: StepProps) {
  const [s, setS] = useState(project.settings);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (p: Partial<Settings>) => setS((c) => ({ ...c, ...p }));
  const whole = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
  const totalOk = !!s.openEnded || whole(s.totalPages, 1, 5000), startOk = whole(s.startPage, 0, 100000), coverOk = !project.hasCover || whole(s.coverPresses, 1, 50);
  const num = (key: 'startPage' | 'totalPages' | 'coverPresses', ok: boolean) => (
    <input type="number" min={key === 'startPage' ? 0 : 1} value={s[key] || (key === 'totalPages' ? '' : s[key])} aria-invalid={!ok && s[key] !== 0} onInput={(e) => set({ [key]: Number(e.currentTarget.value) })} />
  );
  const next = async () => {
    setError('');
    if (!(await languageReady(s.language))) return setAsk(true);
    await save({ settings: s });
    go(4);
  };
  const get = async () => {
    setBusy(true); setError('');
    try { await downloadLanguage(s.language); setAsk(false); await save({ settings: s }); go(4); }
    catch (e) { setError(message(e)); }
    setBusy(false);
  };
  return (
    <>
      <main>
        <h2>Capture settings</h2>
        <div class="card stack">
          <div class="two">
            <label class="field">Starting page number{num('startPage', startOk)}</label>
            <label class="field">Pages to capture{s.openEnded ? <input type="text" value="Until I finish" disabled /> : num('totalPages', totalOk)}</label>
          </div>
          <label class="check"><input type="checkbox" checked={!!s.openEnded} onChange={(e) => set({ openEnded: e.currentTarget.checked })} /><span>I don’t know the page count<br /><span class="small muted">Capture until I press Finish.</span></span></label>
          {!s.openEnded && <p class="small muted">Count book pages{project.hasCover ? ', without the cover' : ''}.</p>}
          <Options legend="What does one screen show?" name="view" value={s.view} onPick={(view) => set({ view })} items={[{ id: 'single', label: 'One page' }, { id: 'spread', label: 'Two pages', hint: 'Split into left and right' }]} />
          {project.hasCover && <label class="field">Next presses from cover to starting page{num('coverPresses', coverOk)}</label>}
        </div>
        <div class="card"><SpeedField settings={s} onChange={set} /></div>
        <div class="card stack">
          <Options legend="Save as" name="format" value={s.format ?? 'pdf'} onPick={(format) => set({ format })} items={FORMATS} />
          {s.format === 'docx' && <p class="small muted">{WORD_NOTE}</p>}
        </div>
        <div class="card two">
          <label class="field">Text language
            <select value={s.language} onChange={(e) => set({ language: e.currentTarget.value })}>{LANGUAGES.map((l) => <option value={l.code} key={l.code}>{l.name}</option>)}</select>
          </label>
          <label class="field">PDF quality
            <select value={s.quality} onChange={(e) => set({ quality: e.currentTarget.value as Settings['quality'] })}><option value="best">Best (no loss, large file)</option><option value="high">High</option><option value="small">Small file</option></select>
          </label>
        </div>
      </main>
      <footer><Button onClick={() => go(2)}>Back</Button><Button kind="primary" disabled={!totalOk || !startOk || !coverOk} onClick={next}>Continue</Button></footer>
      {ask && (
        <Dialog title={`Download ${languageName(s.language)}?`} onClose={() => !busy && setAsk(false)}>
          <p>Reading {languageName(s.language)} text needs a language file from {LANGUAGE_HOST}. Your pages are not sent anywhere.</p>
          {error && <Note kind="bad">{error}</Note>}
          <div class="end"><Button disabled={busy} onClick={() => setAsk(false)}>Cancel</Button><Button kind="primary" busy={busy} onClick={get}>Download</Button></div>
        </Dialog>
      )}
    </>
  );
}

const SHARP: Record<Sharpness['rating'], { kind: 'ok' | 'warn' | 'bad'; text: string }> = {
  good: { kind: 'ok', text: 'Text is sharp and readable.' },
  fair: { kind: 'warn', text: 'Text is a little small. For better search, enlarge the page and select the area again.' },
  poor: { kind: 'bad', text: 'Text is too small to read reliably. Use single-page view, zoom in the flipbook, or widen the window. Then select the area again.' },
  none: { kind: 'warn', text: 'No text was found on this page. If it should have text, try another page or check the language.' },
};

function PreviewStep({ project, save, go }: StepProps) {
  const [shots, setShots] = useState<{ raw: Blob; pages: Blob[]; full: Blob; scale: number } | null>(null);
  const [sharp, setSharp] = useState<Sharpness | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [accept, setAccept] = useState(false);
  const [space, setSpace] = useState('');
  const last = useRef<Awaited<ReturnType<FlipbookTab['grab']>> | null>(null);
  const { settings } = project;

  const show = async (s: Settings) => {
    const shot = last.current;
    if (!shot) return;
    setSharp(null); setAccept(false); setBusy('Reading the text…');
    try {
      const pages = await Promise.all(cutPages(shot, s).map(toPng));
      const raw = await toPng(shot.canvas);
      setShots({ raw, pages, full: await toPng(rotate(shot.canvas, s.rotation)), scale: shot.scale });
      const need = raw.size * (s.view === 'spread' ? s.totalPages / 2 : s.totalPages) * 2.5, free = await freeSpace();
      setSpace(!s.openEnded && need > free ? `This book may need about ${bytes(need)}, but only ${bytes(free)} is free.` : '');
      const worker = await openOcr(s.language);
      try {
        const rated = [];
        for (const p of pages) rated.push(rateSharpness(await recognizePage(worker, p)));
        const order = ['poor', 'fair', 'good', 'none'];
        setSharp(rated.sort((a, b) => order.indexOf(a.rating) - order.indexOf(b.rating))[0]);
      } finally { await worker.terminate(); }
    } catch (e) { setError(message(e)); }
    setBusy('');
  };
  const capture = async () => {
    setError(''); setBusy('Capturing…');
    try {
      const tab = await projectTab(project);
      await tab.clear();
      last.current = await tab.grab(project.area!);
      await show(await fold(settings));
    } catch (e) { setError(message(e)); setBusy(''); }
  };
  /** Places the split on the fold, unless the user has moved it. */
  const fold = async (s: Settings): Promise<Settings> => {
    if (s.view !== 'spread' || s.splitFixed || !last.current) return s;
    const c = rotate(last.current.canvas, s.rotation);
    const next = { ...s, splitAt: Math.min(0.7, Math.max(0.3, findFold(c.getContext('2d')!.getImageData(0, 0, c.width, c.height)))) };
    await save({ settings: next });
    return next;
  };
  const change = async (p: Partial<Settings>) => { const s = { ...settings, ...p }; await save({ settings: s }); await show(await fold(s)); };
  const confirm = async () => {
    await save({ startScreen: shots!.raw, status: 'ready' });
    await db.saveSetup({ origin: project.origin, area: project.area, nav: project.nav, settings: project.settings, savedAt: Date.now() });
    resetRun(project.id);
    go(5);
  };
  const info = sharp && SHARP[sharp.rating];
  return (
    <>
      <main>
        <div class="stack tight"><h2>Check one page first</h2><p class="muted">Open page {settings.startPage}, your starting page. Then take a test capture.</p></div>
        {shots && (
          <div class="card stack">
            <div class="shot"><div class="fit"><BlobImage blob={shots.full} alt="Test capture" />{settings.view === 'spread' && <i class="split" style={{ left: `${settings.splitAt * 100}%` }} />}</div></div>
            {settings.view === 'spread' && <label class="field">Split between pages<input type="range" min="0.3" max="0.7" step="0.005" value={settings.splitAt} disabled={!!busy} onChange={(e) => change({ splitAt: Number(e.currentTarget.value), splitFixed: true })} /></label>}
            <div class="row wrap"><Button icon="rotate" disabled={!!busy} onClick={() => change({ rotation: ((settings.rotation + 90) % 360) as Rotation })}>Rotate</Button><Button icon="crop" disabled={!!busy} onClick={() => go(1)}>Fix area</Button></div>
          </div>
        )}
        {busy && <Note>{busy}</Note>}
        {error && <Note kind="bad">{error}</Note>}
        {info && <Note kind={info.kind}>{info.text}{sharp!.height > 0 && <span class="small num"> Text height {sharp!.height} px.</span>}</Note>}
        {space && <Note kind="warn">{space}</Note>}
        {shots && info && <label class="check"><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.currentTarget.checked)} /><span>{sharp!.rating === 'poor' ? 'The edges and direction are right, and I accept that search may be unreliable.' : 'The edges, direction and text look right.'}</span></label>}
        <Button kind={shots ? '' : 'primary'} icon="camera" busy={!!busy} onClick={capture}>{shots ? 'Capture again' : 'Take test capture'}</Button>
      </main>
      <footer><Button disabled={!!busy} onClick={() => go(3)}>Back</Button><Button kind="primary" disabled={!accept || !!busy} onClick={confirm}>Continue</Button></footer>
    </>
  );
}

export function Wizard(props: StepProps) {
  const Step = [CoverStep, AreaStep, ButtonsStep, SettingsStep, PreviewStep][props.project.step];
  return <><div style={{ padding: '16px 16px 0' }}><Stepper step={props.project.step} /></div><Step key={props.project.step} {...props} /></>;
}

