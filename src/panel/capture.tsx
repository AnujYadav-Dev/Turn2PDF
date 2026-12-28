import { useEffect, useRef, useState } from 'preact/hooks';
import type { PageRecord, PdfRecord, Project } from '../types';
import * as db from '../store/db';
import { recapture, runFor, resetRun } from './session';
import { FINISH_LABEL } from '../runner/runner';
import { isDoubtful } from '../ocr/ocr';
import { FinishDialog, MoreDialog, RebuildDialog, SplitDialog } from './tools';
import { download, openPdf, processProject, saveBackup, savePdfFile, saveText, saveWordFile, type Stage } from './process';
import { Stepper } from './wizard';
import { BlobImage, Button, bytes, Dialog, duration, message, Note, Progress } from './ui';

const ACTIVITY = { cover: 'Capturing the cover', turning: 'Turning the page', waiting: 'Waiting for the page to load', slow: 'Still loading. This page is slow', saving: 'Saving the page', asking: 'Waiting for your answer' };

interface Props { project: Project; refresh: () => Promise<void>; home: () => void; edit: () => void; view: (v: 'result' | 'review') => void; autoBuild: boolean; built: () => void }

export function CaptureScreen({ project, refresh, home, edit, view, autoBuild, built }: Props) {
  const run = runFor(project);
  const [, tick] = useState(0);
  useEffect(() => run.subscribe(() => tick((n) => n + 1)), [run]);
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState('');
  const [cancel, setCancel] = useState(false);
  const [ending, setEnding] = useState(false);
  const [tool, setTool] = useState<'split' | 'more' | null>(null);
  const [saved, setSaved] = useState('');
  const abort = useRef<AbortController | null>(null);
  const [lastPage, setLastPage] = useState<PageRecord>();

  const s = run.state;
  const p = s.running ? s.project : project;
  const total = p.settings.totalPages, done = p.completed, open = !!p.settings.openEnded, all = !open && done >= total && done > 0 && (!p.hasCover || p.coverDone);
  useEffect(() => { void db.getPage(p.id, done - 1).then(setLastPage); }, [done, p.id]);

  const word = p.settings.format === 'docx', kind = word ? 'Word file' : 'PDF';
  const finish = async (partial: boolean) => {
    setError(''); abort.current = new AbortController(); setStage({ stage: 'ocr', done: 0, total: 1 });
    try {
      const fresh = (await db.getProject(project.id))!;
      const pdf = await processProject(fresh, partial, setStage, abort.current.signal);
      resetRun(project.id);
      let note = '';
      // The PDF is always kept in the project, so the other format is one click away.
      try {
        if (fresh.settings.format === 'docx') await saveWordFile(fresh, pdf, setStage, abort.current.signal);
        else await savePdfFile(fresh, pdf);
      } catch (e) { note = message(e); }
      await refresh();
      if (note) console.warn(note);
      view('result');
      return;
    } catch (e) { if (!abort.current.signal.aborted) setError(message(e)); }
    setStage(null);
    await refresh();
  };
  const start = async () => {
    setError('');
    const out = await run.start();
    await refresh();
    if (out.state === 'done') await finish(false);
    if (out.state === 'finish') setEnding(true);
  };
  const end = async (count: number) => { setEnding(false); await db.finishAt(project.id, count); resetRun(project.id); await refresh(); await finish(false); };
  // Set after "Change and rebuild": goes straight to building.
  useEffect(() => { if (autoBuild) { built(); void finish(!all); } }, [autoBuild]);
  const backup = async () => { setError(''); setSaved(''); try { const r = await saveBackup(project); setSaved(`Backup saved: ${r.path ?? 'Downloads folder'}`); } catch (e) { setError(message(e)); } };
  // A toolbar click restores page access, so the message about it can go.
  useEffect(() => {
    const on = (m: { type?: string }) => { if (m?.type === 'access-granted' && run.state.problem?.code === 'access') { run.state = { ...run.state, problem: undefined }; tick((n) => n + 1); } };
    chrome.runtime.onMessage.addListener(on);
    return () => chrome.runtime.onMessage.removeListener(on);
  }, [run]);

  if (stage) {
    const label = { ocr: 'Reading the text', pdf: word ? 'Preparing the pages' : 'Building the PDF', check: word ? 'Checking the text' : 'Checking the PDF', word: 'Building the Word file' }[stage.stage];
    return (
      <main>
        <h2>{label}</h2>
        <div class="card stack">
          <Progress value={stage.total ? stage.done / stage.total : 0} label={label} />
          <p class="muted num">{stage.stage === 'check' ? 'Opening the finished file to confirm its text.' : `${stage.done} of ${stage.total} pages`}</p>
        </div>
        <p class="small muted">You can use other tabs now. Keep this panel open.</p>
        <Button onClick={() => abort.current?.abort()}>Pause</Button>
      </main>
    );
  }

  const share = total ? done / total : 0;
  const current = open ? done + 1 : Math.min(total, done + 1);
  return (
    <>
      <div style={{ padding: '16px 16px 0' }}><Stepper step={5} /></div>
      <main>
        <h2>{s.running ? (s.pausing ? 'Pausing' : 'Capturing your flipbook') : all ? 'All pages are captured' : done || p.coverDone ? 'Capture is paused' : 'Ready to capture'}</h2>
        <div class="card stack">
          <div class="row"><span class="big num grow">{open ? `${done} ${done === 1 ? 'page' : 'pages'}` : `${Math.round(share * 100)}%`}</span>{lastPage && <BlobImage blob={lastPage.image} class="thumb" alt="Last saved page" />}</div>
          {!open && <Progress value={share} label="Capture progress" />}
          <dl class="num">
            {s.running && <><dt>Status</dt><dd aria-live="polite">{s.pausing ? 'Pausing after this step' : s.finishing ? 'Finishing after this page' : ACTIVITY[s.activity]}</dd></>}
            {!all && <><dt>Current page</dt><dd>{p.hasCover && !p.coverDone ? 'Cover' : open ? String(p.settings.startPage + done) : `${p.settings.startPage + current - 1} (${current} of ${total})`}</dd></>}
            <dt>Pages completed</dt><dd>{open ? done : `${done} of ${total}`}</dd>
            {s.running && !open && <><dt>Time left</dt><dd>{s.eta === undefined ? 'Calculating' : `About ${duration(s.eta)}`}</dd></>}
          </dl>
        </div>
        {s.running && !s.question && <Note>Keep the flipbook tab in front. Do not resize the window or this panel.</Note>}
        {s.running && done > 0 && !s.question && <Button disabled={s.finishing || s.pausing} onClick={() => run.finishAfterPage()}>Finish after this page</Button>}
        {saved && <Note kind="ok">{saved}</Note>}
        {s.problem && <Note kind="bad">{s.problem.message}</Note>}
        {error && <Note kind="bad">{error}</Note>}
        {!s.running && !all && !s.problem && <Note>{done ? `Open the flipbook at page ${p.settings.startPage + done - 1}, the last saved page. The capture goes on from there.` : `Show page ${p.settings.startPage} in the flipbook, then start.`}</Note>}
        {!s.running && s.problem?.code === 'closed' && <Button onClick={() => void chrome.tabs.create({ url: p.url })}>Open the flipbook</Button>}
        {!s.running && ['viewport', 'control', 'end'].includes(s.problem?.code ?? '') && <Button onClick={edit}>Change the setup</Button>}
        {!s.running && done > 0 && !all && <Button onClick={() => setEnding(true)}>{FINISH_LABEL}</Button>}
        {!s.running && done > 0 && <div class="row wrap"><Button icon="grid" onClick={() => view('review')}>Review pages</Button>{!all && <Button icon="file" onClick={() => finish(true)}>{kind} of pages so far</Button>}{all && <Button icon="plus" onClick={() => setTool('more')}>Capture more pages</Button>}{p.settings.view === 'single' && <Button onClick={() => setTool('split')}>Split pages in two</Button>}<Button onClick={backup}>Back up project</Button></div>}
      </main>
      <footer>
        {s.running
          ? <><Button kind="danger" onClick={() => setCancel(true)}>Cancel</Button><Button kind="primary" icon="pause" disabled={s.pausing} onClick={() => run.pause()}>Pause</Button></>
          : all
            ? <Button kind="primary" icon="file" onClick={() => finish(false)}>{word ? 'Create Word file' : 'Create PDF'}</Button>
            : <>{!done && !p.coverDone && <Button onClick={edit}>Back</Button>}<Button kind="primary" icon="play" onClick={start}>{done || p.coverDone ? 'Resume' : 'Start capture'}</Button></>}
      </footer>
      {s.question && (
        <Dialog title={s.question.title} onClose={() => run.reply('stop')}>
          <p>{s.question.message}</p>
          {s.question.showLast && lastPage && <div class="stack tight"><h3>Last saved page</h3><div class="shot"><BlobImage blob={lastPage.image} alt="Last saved page" /></div></div>}
          <div class="stack">{s.question.choices.map((c, i) => <Button key={c.id} kind={i ? '' : 'primary'} onClick={() => run.reply(c.id)}>{c.label}</Button>)}</div>
        </Dialog>
      )}
      {ending && <FinishDialog project={project} onClose={() => setEnding(false)} onFinish={end} />}
      {tool === 'more' && <MoreDialog project={project} onClose={() => setTool(null)} onDone={async () => { setTool(null); await refresh(); }} />}
      {tool === 'split' && <SplitDialog project={project} onClose={() => setTool(null)} onDone={async () => { setTool(null); await refresh(); }} />}
      {cancel && !s.question && (
        <Dialog title="Stop this capture?" onClose={() => setCancel(false)}>
          <p>{done ? `Your ${done} saved pages are kept. You can resume later.` : 'You can start again later.'}</p>
          <div class="end"><Button onClick={() => setCancel(false)}>Keep going</Button><Button kind="danger" onClick={() => { run.pause(); setCancel(false); home(); }}>Stop capture</Button></div>
        </Dialog>
      )}
    </>
  );
}

const few = (p: string[]) => (p.length > 12 ? `${p.slice(0, 12).join(', ')} and ${p.length - 12} more` : p.join(', '));

export function ResultScreen({ project, view, restart, refresh, rebuild }: { project: Project; view: (v: 'review' | 'capture') => void; restart: () => void; refresh: () => Promise<void>; rebuild: () => void }) {
  const [pdf, setPdf] = useState<PdfRecord>();
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [tool, setTool] = useState<'more' | 'rebuild' | 'split' | null>(null);
  const [making, setMaking] = useState(false);
  const [doubt, setDoubt] = useState<string[]>([]);
  useEffect(() => { void db.getPdf(project.id).then(setPdf); void db.getPages(project.id).then((p) => setDoubt(p.filter((x) => isDoubtful(x.ocrResult)).map((x) => x.label))); }, [project]);
  if (!pdf) return <main><Note>Loading the PDF…</Note></main>;
  const v = pdf.verification;
  const attempt = (fn: () => Promise<unknown>) => async () => { setError(''); setSaved(''); try { await fn(); } catch (e) { setError(message(e)); } };
  const open = () => { const url = URL.createObjectURL(pdf.blob); void chrome.tabs.create({ url }); setTimeout(() => URL.revokeObjectURL(url), 600_000); };
  const asWord = project.settings.format === 'docx', w = pdf.word;
  const makeWord = attempt(async () => { setMaking(true); try { const next = await saveWordFile(project, pdf); setPdf(next); setSaved(`Word file saved: ${next.word!.path ?? 'Downloads folder'}`); } finally { setMaking(false); } });
  const revealWord = async () => {
    const [item] = w?.downloadId === undefined ? [] : await chrome.downloads.search({ id: w.downloadId });
    if (item?.exists) chrome.downloads.show(item.id); else await makeWord();
  };
  const reveal = attempt(async () => {
    const [item] = pdf.downloadId === undefined ? [] : await chrome.downloads.search({ id: pdf.downloadId });
    if (item?.exists) chrome.downloads.show(item.id); else setPdf(await savePdfFile(project, pdf));
  });
  return (
    <>
      <main>
        <h2>{asWord && !w ? 'The Word file is not saved yet' : `Your ${pdf.partial ? 'partial ' : ''}${asWord ? 'Word file' : 'PDF'} is ready`}</h2>
        {asWord && !w && <Note kind="warn">Your pages are safe. Press Save as Word to try again.</Note>}
        {asWord && w?.state === 'searchable' && <Note kind="ok">Checked: all recognized text is in the Word file.</Note>}
        {asWord && w?.state === 'partial' && <Note kind="warn">Please check the Word file. Text is missing on page {few(w.failedPages)}.</Note>}
        {asWord && w?.state === 'none' && <Note kind="bad">No text was found, so the Word file has only pictures.</Note>}
        {!asWord && <>{v.state === 'searchable' && <Note kind="ok">Checked: the text in this PDF can be searched.</Note>}
        {v.state === 'partial' && <Note kind="warn">Most text can be searched. Not searchable: page {few(v.failedPages)}.</Note>}
        {v.state === 'none' && <Note kind="bad">This PDF is not searchable. {v.failedPages.length ? 'Text recognition failed.' : 'No text was found on the pages.'}</Note>}</>}
        <div class="card"><dl class="num">
          <dt>Pages captured</dt><dd>{pdf.pages}{project.hasCover ? ', with cover' : ''}</dd>
          <dt>Text recognition</dt><dd>{v.failedPages.length ? `${v.failedPages.length} failed` : 'Complete'}</dd>
          {v.textlessPages.length > 0 && <><dt>No text found</dt><dd>{few(v.textlessPages)}</dd></>}
          {doubt.length > 0 && <><dt>Doubtful text</dt><dd>{few(doubt)}</dd></>}
          <dt>File size</dt><dd>{asWord && w ? bytes(w.size) : bytes(pdf.size)}</dd>
          <dt>Location</dt><dd>{(asWord ? w?.path : pdf.path) ?? 'Not saved to disk yet'}</dd>
        </dl></div>
        {error && <Note kind="bad">{error}</Note>}
        {saved && <Note kind="ok">{saved}</Note>}
        <div class="two">
          {asWord && <Button kind="primary" icon={w ? 'folder' : 'file'} busy={making} onClick={revealWord}>{w ? 'Show Word file' : 'Save as Word'}</Button>}
          <Button kind={asWord ? '' : 'primary'} icon="file" onClick={open}>Open PDF</Button>
          <Button onClick={() => setPreview(true)}>Preview PDF</Button>
          <Button icon="folder" onClick={reveal}>{pdf.path ? (asWord ? 'Show PDF' : 'Show in folder') : 'Save PDF'}</Button>
          {!asWord && <Button icon="file" busy={making} onClick={makeWord}>Save as Word</Button>}
          <Button icon="text" onClick={attempt(async () => { const r = await saveText(project); setSaved(`Text saved: ${r.path ?? 'Downloads folder'}`); })}>Save text</Button>
          <Button icon="grid" onClick={() => view('review')}>Review pages</Button>
          <Button onClick={() => setTool('rebuild')}>Change and rebuild</Button>
          {!pdf.partial && <Button icon="plus" onClick={() => setTool('more')}>Capture more pages</Button>}
          {project.settings.view === 'single' && <Button onClick={() => setTool('split')}>Split pages in two</Button>}
          <Button onClick={attempt(async () => { const r = await saveBackup(project); setSaved(`Backup saved: ${r.path ?? 'Downloads folder'}`); })}>Back up project</Button>
          {(pdf.partial || v.failedPages.length > 0) && <Button onClick={() => view('capture')}>{pdf.partial ? 'Continue capture' : 'Try again'}</Button>}
        </div>
      </main>
      <footer><Button icon="plus" onClick={restart}>Start New Project</Button></footer>
      {tool === 'rebuild' && <RebuildDialog project={project} onClose={() => setTool(null)} onDone={rebuild} />}
      {tool === 'split' && <SplitDialog project={project} onClose={() => setTool(null)} onDone={rebuild} />}
      {tool === 'more' && <MoreDialog project={project} onClose={() => setTool(null)} onDone={async () => { await refresh(); view('capture'); }} />}
      {preview && <PdfPreview pdf={pdf} onClose={() => setPreview(false)} />}
    </>
  );
}

function PdfPreview({ pdf, onClose }: { pdf: PdfRecord; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [n, setN] = useState(1);
  const [doc, setDoc] = useState<Awaited<Awaited<ReturnType<typeof openPdf>>['promise']>>();
  useEffect(() => { let task: Awaited<ReturnType<typeof openPdf>>; void openPdf(pdf.blob).then(async (t) => { task = t; setDoc(await t.promise); }); return () => void task?.destroy(); }, [pdf]);
  useEffect(() => {
    if (!doc) return;
    let job: { cancel(): void } | undefined;
    void doc.getPage(n).then((page) => {
      const c = canvas.current;
      if (!c) return;
      const viewport = page.getViewport({ scale: 1100 / page.getViewport({ scale: 1 }).width });
      c.width = viewport.width; c.height = viewport.height;
      const r = page.render({ canvas: c, viewport }); job = r; r.promise.catch(() => {});
    });
    return () => job?.cancel();
  }, [doc, n]);
  return (
    <Dialog title="Preview PDF" large onClose={onClose}>
      <div class="shot"><canvas ref={canvas} aria-label={`PDF page ${n}`} /></div>
      <div class="row"><Button kind="icon" icon="back" aria-label="Previous page" disabled={n <= 1} onClick={() => setN(n - 1)} /><span class="grow num" style={{ textAlign: 'center' }}>{n} of {pdf.pages}</span><Button kind="icon" icon="next" aria-label="Next page" disabled={n >= pdf.pages} onClick={() => setN(n + 1)} /></div>
      <div class="end"><Button onClick={onClose}>Close</Button></div>
    </Dialog>
  );
}

const FLAGS = { repeated: 'Repeated', blank: 'Blank', unsteady: 'Moving', images: 'Images missing' };

export function ReviewScreen({ project, refresh, back }: { project: Project; refresh: () => Promise<void>; back: () => void }) {
  const [pages, setPages] = useState<PageRecord[]>([]);
  const [open, setOpen] = useState<PageRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  const load = () => db.getPages(project.id).then(setPages);
  useEffect(() => void load(), [project.id]);
  const [only, setOnly] = useState(false);
  const [sure, setSure] = useState(false);
  const unsure = (p: PageRecord) => p.flags.length > 0 || p.ocr === 'failed' || isDoubtful(p.ocrResult);
  const flagged = pages.filter(unsure);
  const shown = only && flagged.length ? flagged : pages;
  const remove = async () => {
    setBusy(true); setError('');
    try { await db.deletePage(project.id, open!.index); resetRun(project.id); setChanged(true); setSure(false); setOpen(null); await load(); await refresh(); }
    catch (e) { setError(message(e)); }
    setBusy(false);
  };
  const redo = async () => {
    setBusy(true); setError('');
    try {
      setOpen(await recapture(project, open!));
      setChanged(true);
      await db.updateProject(project.id, { status: 'paused' });
      await load(); await refresh();
    } catch (e) { setError(message(e)); }
    setBusy(false);
  };
  return (
    <>
      <main>
        <div class="stack tight"><h2>Review pages</h2><p class="muted">Select a page to enlarge it or capture it again.</p></div>
        {changed && <Note>A page has changed. Create the file again to use it.</Note>}
        {flagged.length > 0 && <Note kind="warn">Please check: {flagged.slice(0, 12).map((p) => p.label).join(', ')}{flagged.length > 12 ? '…' : ''}.</Note>}
        {flagged.length > 0 && <label class="check"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.currentTarget.checked)} /><span>Show only pages to check</span></label>}
        <div class="pages">{shown.map((p) => (
          <button type="button" class="page" key={p.index} onClick={() => { setError(''); setSure(false); setOpen(p); }}><BlobImage blob={p.image} loading="lazy" alt="" /><span class="small num">{p.label}</span>{p.flags.map((f) => <span class="pill warn" key={f}>{FLAGS[f]}</span>)}{p.ocr === 'failed' ? <span class="pill bad">No text read</span> : isDoubtful(p.ocrResult) && <span class="pill warn">Doubtful text</span>}</button>
        ))}</div>
      </main>
      <footer><Button onClick={back}>Back</Button></footer>
      {open && (
        <Dialog title={open.index < 0 ? 'Cover' : `Page ${open.label}`} large onClose={() => !busy && setOpen(null)}>
          <div class="shot"><BlobImage blob={open.image} alt={`Page ${open.label}`} /></div>
          {open.ocr === 'failed' && <Note kind="warn">Text recognition failed on this page.</Note>}
          {error && <Note kind="bad">{error}</Note>}
          {isDoubtful(open.ocrResult) && <Note kind="warn">Some words on this page are uncertain ({Math.round(open.ocrResult!.confidence)}% sure). A larger or sharper capture may help.</Note>}
          {sure && <Note kind="warn"><div class="stack"><span>Delete this page? Later pages move up by one. This cannot be undone.</span><div class="end"><Button disabled={busy} onClick={() => setSure(false)}>Keep it</Button><Button kind="danger" icon="trash" busy={busy} onClick={remove}>Delete page</Button></div></div></Note>}
          <p class="small muted">To replace it, open this page in the flipbook and wait until it has loaded.</p>
          <div class="end">{!sure && <Button kind="danger" icon="trash" disabled={busy || pages.length < 2} onClick={() => setSure(true)}>Delete</Button>}<Button icon="file" onClick={() => void download(open.image, `${project.name} ${open.label}`, 'png').catch((e) => setError(message(e)))}>Save image</Button><Button icon="camera" busy={busy} onClick={redo}>Capture again</Button><Button kind="primary" disabled={busy} onClick={() => setOpen(null)}>Close</Button></div>
        </Dialog>
      )}
    </>
  );
}
