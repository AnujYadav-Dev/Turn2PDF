import { useEffect, useState } from 'preact/hooks';
import type { PageRecord, Project, Settings } from '../types';
import * as db from '../store/db';
import { readBackup, type Backup } from '../store/backup';
import { findFold } from '../capture/image';
import { looksLikeSpread } from '../capture/geometry';
import { pixelsOf } from '../capture/tab';
import { earlyReadingDone } from '../ocr/early';
import { downloadLanguage, LANGUAGE_HOST, LANGUAGES, languageName, languageReady } from '../ocr/languages';
import { resetRun, splitSavedPages } from './session';
import { BlobImage, Button, Dialog, message, Note, Options, Progress, FORMATS, WORD_NOTE } from './ui';

/** Confirms the end of the book, and which half of the last spread is real. */
export function FinishDialog({ project, onClose, onFinish }: { project: Project; onClose: () => void; onFinish: (count: number) => void }) {
  const done = project.completed;
  const [pages, setPages] = useState<PageRecord[]>([]);
  const [last, setLast] = useState<'both' | 'left'>('both');
  useEffect(() => { void Promise.all([db.getPage(project.id, done - 2), db.getPage(project.id, done - 1)]).then((p) => setPages(p.filter((x): x is PageRecord => !!x))); }, [project.id, done]);
  const [a, b] = pages;
  const pair = project.settings.view === 'spread' && a?.half === 0 && b?.half === 1;
  const count = pair && last === 'left' ? done - 1 : done;
  const page = pages[pages.length - 1];
  return (
    <Dialog title={`Finish with ${count} ${count === 1 ? 'page' : 'pages'}?`} onClose={onClose}>
      <p>This must be the last page of the book. The page count is corrected to {count}{project.hasCover ? ', plus the cover' : ''}.</p>
      {pair
        ? <><div class="two">{[a, b].map((p) => <div class="shot" key={p.index}><BlobImage blob={p.image} alt={`Page ${p.label}`} /></div>)}</div>
          <Options legend="Where does the book end?" name="last" value={last} onPick={setLast} items={[{ id: 'both', label: 'On the right page' }, { id: 'left', label: 'On the left page', hint: 'Removes the right one' }]} /></>
        : page && <div class="shot"><BlobImage blob={page.image} alt="Last saved page" /></div>}
      <div class="end"><Button onClick={onClose}>Go back</Button><Button kind="primary" onClick={() => onFinish(count)}>Finish capture</Button></div>
    </Dialog>
  );
}

/** Reopens a finished book, for example when the page count was too low. */
export function MoreDialog({ project, onClose, onDone }: { project: Project; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<'open' | 'count'>('open');
  const [n, setN] = useState(1);
  const ok = mode === 'open' || (Number.isInteger(n) && n > 0 && n <= 5000);
  const go = async () => {
    await db.updateProject(project.id, { status: 'paused', settings: { ...project.settings, openEnded: mode === 'open', totalPages: mode === 'open' ? project.settings.totalPages : project.completed + n } });
    resetRun(project.id);
    onDone();
  };
  return (
    <Dialog title="Capture more pages" onClose={onClose}>
      <p>The {project.completed} saved pages stay. New pages are added after them.</p>
      <Options legend="How many more?" name="more" value={mode} onPick={setMode} items={[{ id: 'open', label: 'Until I finish' }, { id: 'count', label: 'A fixed number' }]} />
      {mode === 'count' && <label class="field">Pages to add<input type="number" min={1} value={n || ''} onInput={(e) => setN(Number(e.currentTarget.value))} /></label>}
      <div class="end"><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!ok} onClick={go}>Continue</Button></div>
    </Dialog>
  );
}

/** Makes the file again with another format, language or quality. No page is captured again. */
export function RebuildDialog({ project, onClose, onDone }: { project: Project; onClose: () => void; onDone: () => void }) {
  const [language, setLanguage] = useState(project.settings.language);
  const [quality, setQuality] = useState(project.settings.quality);
  const [format, setFormat] = useState(project.settings.format ?? 'pdf');
  const [reread, setReread] = useState(false);
  const [ready, setReady] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { void languageReady(language).then(setReady); }, [language]);
  const go = async () => {
    setBusy(true); setError('');
    try {
      if (!(await languageReady(language))) await downloadLanguage(language);
      await earlyReadingDone();
      if (reread || language !== project.settings.language) await db.resetOcr(project.id);
      await db.updateProject(project.id, { settings: { ...project.settings, language, quality, format } });
      resetRun(project.id);
      onDone();
    } catch (e) { setError(message(e)); setBusy(false); }
  };
  return (
    <Dialog title="Change and rebuild" onClose={() => !busy && onClose()}>
      <p>Your saved pages are used again. Nothing is captured.</p>
      <Options legend="Save as" name="rebuild-format" value={format} onPick={setFormat} items={FORMATS} />
      {format === 'docx' && <p class="small muted">{WORD_NOTE}</p>}
      <div class="two">
        <label class="field">Text language<select value={language} onChange={(e) => setLanguage(e.currentTarget.value)}>{LANGUAGES.map((l) => <option value={l.code} key={l.code}>{l.name}</option>)}</select></label>
        <label class="field">PDF quality<select value={quality} onChange={(e) => setQuality(e.currentTarget.value as Settings['quality'])}><option value="best">Best (no loss, large file)</option><option value="high">High</option><option value="small">Small file</option></select></label>
      </div>
      {language === project.settings.language && <label class="check"><input type="checkbox" checked={reread} onChange={(e) => setReread(e.currentTarget.checked)} /><span>Read all text again<br /><span class="small muted">Useful for books made with an older version.</span></span></label>}
      {!ready && <Note>Reading {languageName(language)} needs a language file from {LANGUAGE_HOST}. Your pages are not sent anywhere.</Note>}
      {error && <Note kind="bad">{error}</Note>}
      <div class="end"><Button disabled={busy} onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} onClick={go}>{ready ? (format === 'docx' ? 'Rebuild Word file' : 'Rebuild PDF') : 'Download and rebuild'}</Button></div>
    </Dialog>
  );
}

/** Repairs a book that was captured in Single Page mode although it showed two pages. */
export function SplitDialog({ project, onClose, onDone }: { project: Project; onClose: () => void; onDone: () => void }) {
  const [sample, setSample] = useState<PageRecord>();
  const [at, setAt] = useState(0.5);
  const [progress, setProgress] = useState(-1);
  const [error, setError] = useState('');
  useEffect(() => { void db.getPage(project.id, Math.floor(project.completed / 2)).then(async (p) => { setSample(p); if (p) setAt(Math.min(0.7, Math.max(0.3, findFold(await pixelsOf(p.image))))); }); }, [project.id]);
  const busy = progress >= 0;
  const go = async () => {
    setError(''); setProgress(0);
    try { await splitSavedPages(project, at, (d, t) => setProgress(d / t)); onDone(); }
    catch (e) { setError(message(e)); setProgress(-1); }
  };
  return (
    <Dialog title="Split saved pages in two" large onClose={() => !busy && onClose()}>
      <p>Each saved page becomes a left and a right page. The {project.completed} pages become {project.completed * 2}. Back up the project first if you may want the wide pages again.</p>
      {sample && !looksLikeSpread(sample.width, sample.height) && <Note kind="warn">These pages do not look like two pages side by side.</Note>}
      {sample && <div class="shot"><div class="fit"><BlobImage blob={sample.image} alt={`Page ${sample.label}`} /><i class="split" style={{ left: `${at * 100}%` }} /></div></div>}
      <label class="field">Split between pages<input type="range" min="0.3" max="0.7" step="0.005" value={at} disabled={busy} onInput={(e) => setAt(Number(e.currentTarget.value))} /></label>
      {busy && <Progress value={progress} label="Splitting pages" />}
      {error && <Note kind="bad">{error}</Note>}
      <div class="end"><Button disabled={busy} onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} disabled={!sample} onClick={go}>Split pages</Button></div>
    </Dialog>
  );
}

export function RestoreDialog({ file, onClose, onDone }: { file: File; onClose: () => void; onDone: () => void }) {
  const [backup, setBackup] = useState<Backup>();
  const [rights, setRights] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { readBackup(file).then(setBackup, (e) => setError(message(e))); }, [file]);
  const go = async () => {
    setBusy(true);
    try { await db.addProject(backup!.project, backup!.pages, backup!.pdf); onDone(); } catch (e) { setError(message(e)); setBusy(false); }
  };
  return (
    <Dialog title="Restore a backup" onClose={() => !busy && onClose()}>
      {!backup && !error && <Note>Reading the file…</Note>}
      {error && <Note kind="bad">{error}</Note>}
      {backup && <>
        <dl><dt>Project</dt><dd>{backup.project.name}</dd><dt>Website</dt><dd>{new URL(backup.project.origin).host}</dd><dt>Pages</dt><dd>{backup.project.completed}</dd></dl>
        <p class="small muted">It is added as a new project. Existing projects are not changed.{backup.project.step < 5 ? ' You will check the setup again before the capture continues.' : ''}</p>
        <label class="check"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.currentTarget.checked)} /><span>I own this document or have permission to copy it.</span></label>
      </>}
      <div class="end"><Button disabled={busy} onClick={onClose}>Cancel</Button><Button kind="primary" busy={busy} disabled={!backup || !rights} onClick={go}>Restore</Button></div>
    </Dialog>
  );
}
