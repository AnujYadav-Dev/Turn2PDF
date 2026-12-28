import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import './styles.css';
import * as db from '../store/db';
import type { Project, SiteSetup } from '../types';
import { defaultSettings } from '../types';
import { currentTab, isRunning, resetRun, runFor } from './session';
import { Wizard } from './wizard';
import { CaptureScreen, ResultScreen, ReviewScreen } from './capture';
import { loadPrefs, prefs, setPref } from './prefs';
import { RestoreDialog } from './tools';
import { Button, bytes, Dialog, Icon, message, Note, Options } from './ui';

const dark = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => { document.documentElement.dataset.theme = prefs.theme === 'system' ? (dark.matches ? 'dark' : 'light') : prefs.theme; };
dark.addEventListener('change', applyTheme);

const STATUS: Record<Project['status'], [string, string]> = {
  draft: ['Setup', ''], ready: ['Ready', ''], capturing: ['Capturing', ''], paused: ['Paused', 'warn'], processing: ['Creating file', ''], complete: ['Complete', 'ok'],
};
type View = 'home' | 'settings' | 'project' | 'review' | 'result';

function App() {
  const [view, setView] = useState<View>('home');
  const [projects, setProjects] = useState<Project[]>([]);
  const [id, setId] = useState('');
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<Project | null>(null);
  const [error, setError] = useState('');
  const [autoBuild, setAutoBuild] = useState(false);
  const [restoring, setRestoring] = useState<File | null>(null);
  const project = projects.find((p) => p.id === id);

  const refresh = async () => setProjects(await db.listProjects());
  useEffect(() => { void refresh(); }, []);
  const save = async (patch: Partial<Project>) => { const p = await db.updateProject(id, patch); await refresh(); return p; };
  const open = async (p: Project) => {
    setError('');
    if (!runFor(p).state.running && (await isRunning(p.id))) return setError('This project is running in another window.');
    setId(p.id); setView(p.status === 'complete' ? 'result' : 'project');
  };
  const home = () => { setView('home'); void refresh(); };
  const running = project && view === 'project' && (runFor(project).state.running || project.status === 'processing');

  const active = projects.filter((p) => p.status !== 'complete'), finished = projects.filter((p) => p.status === 'complete');
  const row = (p: Project) => (
    <div class="item" key={p.id}>
      <button type="button" class="open" onClick={() => open(p)}><div class="title clip">{p.name}</div><div class="small muted clip num">{new URL(p.origin).host} · {p.settings.openEnded ? `${p.completed} pages so far` : p.settings.totalPages ? `${p.completed} of ${p.settings.totalPages} pages` : 'Not set up'}</div></button>
      <span class={`pill ${STATUS[p.status][1]}`}>{STATUS[p.status][0]}</span>
      <Button kind="quiet icon" icon="trash" aria-label={`Delete ${p.name}`} disabled={p.status === 'capturing' || p.status === 'processing'} onClick={() => setRemoving(p)} />
    </div>
  );

  return (
    <>
      <header>
        {view === 'home' ? <img src="/icons/48.png" alt="" /> : <Button kind="quiet icon" icon="back" aria-label="Back to dashboard" disabled={!!running} onClick={home} />}
        <h1 class="grow clip">{view === 'home' ? 'Turn2PDF' : view === 'settings' ? 'Settings' : project?.name}</h1>
        {view === 'home' && <Button kind="quiet icon" icon="gear" aria-label="Settings" onClick={() => setView('settings')} />}
      </header>
      {view === 'home' && (
        <main>
          <div class="stack">
            <Button kind="primary tall wide" icon="plus" onClick={() => setCreating(true)}>Start New Capture</Button>
            <Button kind="tall wide" icon="play" disabled={!active.length} onClick={() => open(active[0])}>Resume Previous Capture</Button>
            <label class="btn quiet wide">Restore a backup<input type="file" accept=".flipbook" class="hide" onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) setRestoring(f); }} /></label>
          </div>
          {error && <Note kind="bad">{error}</Note>}
          {!projects.length && <p class="muted">Open a flipbook you are allowed to copy, then start a new capture. Your pages stay on this computer.</p>}
          {active.length > 0 && <section class="stack tight"><h3>Recent projects</h3><div class="card list">{active.map(row)}</div></section>}
          {finished.length > 0 && <section class="stack tight"><h3>Completed books</h3><div class="card list">{finished.map(row)}</div></section>}
        </main>
      )}
      {view === 'settings' && <SettingsScreen />}
      {project && view === 'project' && (project.step < 5
        ? <Wizard project={project} save={save} go={(step) => void save({ step })} />
        : <CaptureScreen key={project.id} project={project} refresh={refresh} home={home} edit={() => { resetRun(project.id); void save({ step: 1, status: 'draft' }); }} view={(v) => setView(v)} autoBuild={autoBuild} built={() => setAutoBuild(false)} />)}
      {project && view === 'result' && <ResultScreen project={project} view={(v) => setView(v === 'capture' ? 'project' : v)} restart={() => { home(); setCreating(true); }} refresh={refresh} rebuild={async () => { await refresh(); setAutoBuild(true); setView('project'); }} />}
      {project && view === 'review' && <ReviewScreen project={project} refresh={refresh} back={() => setView(project.status === 'complete' ? 'result' : 'project')} />}
      {creating && <NewProject onClose={() => setCreating(false)} onCreated={async (p) => { await refresh(); setCreating(false); setId(p.id); setView('project'); }} />}
      {restoring && <RestoreDialog file={restoring} onClose={() => setRestoring(null)} onDone={async () => { setRestoring(null); await refresh(); }} />}
      {removing && (
        <Dialog title="Delete this project?" onClose={() => setRemoving(null)}>
          <p>“{removing.name}” and its {removing.completed} saved pages will be removed. Files in your Downloads folder stay. This cannot be undone.</p>
          <div class="end"><Button onClick={() => setRemoving(null)}>Cancel</Button><Button kind="danger" icon="trash" onClick={async () => { await db.deleteProject(removing.id); resetRun(removing.id); setRemoving(null); await refresh(); }}>Delete</Button></div>
        </Dialog>
      )}
    </>
  );
}

function NewProject({ onClose, onCreated }: { onClose: () => void; onCreated: (p: Project) => void }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [rights, setRights] = useState(false);
  const [setup, setSetup] = useState<SiteSetup>();
  const [reuse, setReuse] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const look = async () => {
      try {
        const t = await currentTab();
        if (!t.url || !/^https?:/.test(t.url)) { setUrl(''); return setError(t.url ? 'Open your flipbook in this window first.' : 'Open your flipbook, then click the Turn2PDF icon in the Chrome toolbar once.'); }
        setError(''); setUrl(t.url); setName((n) => n || (t.title ?? '').slice(0, 80));
        setSetup(await db.getSetup(new URL(t.url).origin));
      } catch (e) { setError(message(e)); }
    };
    void look();
    const on = (m: { type?: string }) => { if (m?.type === 'access-granted') void look(); };
    const changed = () => void look();
    chrome.runtime.onMessage.addListener(on);
    chrome.tabs.onActivated.addListener(changed);
    return () => { chrome.runtime.onMessage.removeListener(on); chrome.tabs.onActivated.removeListener(changed); };
  }, []);
  const create = async () => {
    try {
      let p = await db.createProject(name, url);
      if (setup && reuse) p = await db.updateProject(p.id, { area: setup.area, nav: setup.nav, settings: { ...defaultSettings(), ...setup.settings, totalPages: 0, startPage: 1 } });
      onCreated(p);
    } catch (e) { setError(message(e)); }
  };
  return (
    <Dialog title="New capture" onClose={onClose}>
      {error && <Note kind="warn">{error}</Note>}
      <label class="field">Project name<input type="text" maxLength={80} value={name} onInput={(e) => setName(e.currentTarget.value)} /></label>
      {url && <p class="small muted clip">From {new URL(url).host}</p>}
      {setup && <label class="check"><input type="checkbox" checked={reuse} onChange={(e) => setReuse(e.currentTarget.checked)} /><span>Use my saved setup for this site</span></label>}
      <label class="check"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.currentTarget.checked)} /><span>I own this document or have permission to copy it.</span></label>
      <div class="end"><Button onClick={onClose}>Cancel</Button><Button kind="primary" disabled={!rights || !url || !name.trim()} onClick={create}>Create project</Button></div>
    </Dialog>
  );
}

function SettingsScreen() {
  const [t, setT] = useState(prefs.theme);
  const [, redraw] = useState(0);
  const toggle = (key: 'sound' | 'awake' | 'readEarly', label: string, hint: string) => (
    <label class="check"><input type="checkbox" checked={prefs[key]} onChange={(e) => { setPref(key, e.currentTarget.checked); redraw((n) => n + 1); }} /><span>{label}<br /><span class="small muted">{hint}</span></span></label>
  );
  const [setups, setSetups] = useState<SiteSetup[]>([]);
  const [sites, setSites] = useState<string[]>([]);
  const [used, setUsed] = useState(0);
  const load = async () => {
    setSetups(await db.listSetups());
    setSites((await chrome.permissions.getAll()).origins ?? []);
    setUsed((await navigator.storage.estimate()).usage ?? 0);
  };
  useEffect(() => void load(), []);
  return (
    <main>
      <div class="card"><Options legend="Theme" name="theme" value={t} items={[{ id: 'system', label: 'System' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }]} onPick={(v) => { setPref('theme', v); setT(v); applyTheme(); }} /></div>
      <section class="stack tight"><h3>During capture</h3><div class="card stack">
        {toggle('sound', 'Play a sound', 'When an answer is needed, and when your file is ready.')}
        {toggle('awake', 'Keep the computer awake', 'Only while capturing or making a file.')}
        {toggle('readEarly', 'Read text during capture', 'Your file is ready sooner. Turn off on a slow computer.')}
      </div></section>
      <section class="stack tight"><h3>Saved site setups</h3>
        {setups.length ? <div class="card list">{setups.map((s) => <div class="item" key={s.origin}><span class="grow clip">{new URL(s.origin).host}</span><Button kind="quiet icon" icon="trash" aria-label={`Forget setup for ${s.origin}`} onClick={async () => { await db.deleteSetup(s.origin); await load(); }} /></div>)}</div> : <p class="muted">A setup is saved after you confirm a preview.</p>}
      </section>
      {sites.length > 0 && <section class="stack tight"><h3>Sites with extra access</h3><div class="card list">{sites.map((o) => <div class="item" key={o}><span class="grow clip">{o}</span><Button kind="quiet" onClick={async () => { await chrome.permissions.remove({ origins: [o] }).catch(() => {}); await load(); }}>Remove</Button></div>)}</div></section>}
      <p class="muted row"><Icon name="info" /><span class="grow">Pages, text and files stay on this computer. They use {bytes(used)}.</span></p>
    </main>
  );
}

await loadPrefs();
applyTheme();
await db.recoverInterrupted(isRunning);
render(<App />, document.getElementById('app')!);
