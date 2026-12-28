import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const root = resolve(import.meta.dirname, '../..');
export const shots = join(root, 'test-output');
mkdirSync(shots, { recursive: true });

/** Playwright's own Chromium, or the newest one already on this computer. */
function browser() {
  if (existsSync(chromium.executablePath())) return { channel: 'chromium' };
  const dir = join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData/Local'), 'ms-playwright');
  const found = readdirSync(dir).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse().map((d) => join(dir, d, 'chrome-win64/chrome.exe')).find(existsSync);
  if (!found) throw new Error('Run "npx playwright install chromium" first.');
  return { executablePath: found };
}

/** Serves the sample books on two ports, so one page can embed the other cross-origin. */
export async function serve() {
  const make = (port) => new Promise((ok, no) => {
    const s = createServer((req, res) => {
      const file = new URL(req.url, 'http://x').pathname === '/frame.html' ? 'frame.html' : 'book.html';
      res.setHeader('content-type', 'text/html'); res.end(readFileSync(join(root, 'tests/fixtures', file)));
    }).listen(port, () => ok(s)).on('error', no);
  });
  const a = await make(0), port = a.address().port;
  const b = await make(port + 1);
  return { port, close: () => { a.closeAllConnections(); b.closeAllConnections(); a.close(); b.close(); } };
}

export async function launch(build = 'dist-test', extra = []) {
  const dir = mkdtempSync(join(tmpdir(), 'flipbook-e2e-'));
  const ext = join(root, build);
  const ctx = await chromium.launchPersistentContext(dir, {
    ...browser(), headless: false, viewport: null, acceptDownloads: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--headless=new', '--window-size=1280,900', ...extra],
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  ctx.setDefaultTimeout(8000);
  return { ctx, sw, id: new URL(sw.url()).host, close: async () => { await ctx.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } };
}

export async function openPanel(b, book) {
  await book.bringToFront();
  const tabId = await b.sw.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url).id, book.url());
  const wait = b.ctx.waitForEvent('page');
  await b.sw.evaluate(({ id, tabId }) => chrome.windows.create({ url: `chrome-extension://${id}/panel.html?tabId=${tabId}`, width: 420, height: 860, focused: false }), { id: b.id, tabId });
  const panel = await wait;
  b.errors ??= [];
  panel.on('pageerror', (e) => b.errors.push(e.message));
  await panel.waitForSelector('header');
  return panel;
}

export const button = (p, name) => p.getByRole('button', { name, exact: true });

export const option = (p, label) => p.locator('label.option', { hasText: new RegExp(`^${label}`) });

export async function drawArea(book, [x1, y1, x2, y2]) {
  await book.waitForTimeout(700);
  await book.mouse.move(x1, y1); await book.mouse.down(); await book.mouse.move((x1 + x2) / 2, y2, { steps: 3 }); await book.mouse.move(x2, y2, { steps: 3 }); await book.mouse.up();
  await book.keyboard.press('Enter');
}

/** Goes through the whole setup the way a person would. */
export async function configure(panel, book, o) {
  await button(panel, 'Start New Capture').click();
  await panel.getByLabel('Project name').fill(o.name);
  await panel.getByText('I own this document').click();
  await button(panel, 'Create project').click();
  if (o.cover) {
    await option(panel, 'Yes').click();
    await button(panel, 'Select area').click();
    await drawArea(book, o.cover);
    await panel.getByAltText('Selected area').waitFor();
    await button(panel, 'Continue').click();
    await book.keyboard.press('Escape');
    await book.getByTitle('Next page').click();
    await book.waitForTimeout(700 + (o.load ?? 0));
  } else {
    await option(panel, 'No').click();
    await button(panel, 'Continue').click();
  }
  await button(panel, 'Select area').click();
  await drawArea(book, o.area);
  await panel.getByAltText('Selected area').waitFor();
  if (o.mode) await option(panel, o.mode).click();
  await o.shot?.('area');
  await button(panel, 'Continue').click();
  await option(panel, 'Fast').click();
  if (o.next) {
    for (const [i, at] of [o.next, o.prev].entries()) {
      await button(panel, 'Select').first().click();
      await panel.getByText('Click it in the flipbook').waitFor();
      await book.waitForTimeout(400);
      await book.mouse.move(at[0], at[1]); await book.mouse.click(at[0], at[1]);
      await button(panel, 'Change').nth(i).waitFor();
    }
    await button(panel, 'Test both buttons').click();
    await panel.getByText('Both directions work').waitFor({ timeout: 60_000 });
    await o.shot?.('buttons');
  } else await panel.getByText('I will turn the pages myself').click();
  await button(panel, 'Continue').click();
  if (o.pages) await panel.getByLabel('Pages to capture').fill(String(o.pages));
  else await panel.getByText('I don’t know the page count').click();
  if (o.spread) await option(panel, 'Two pages').click();
  if (o.format) await option(panel, o.format).click();
  if (o.quality) await panel.getByLabel('PDF quality').selectOption(o.quality);
  if (o.language) await panel.getByLabel('Text language').selectOption(o.language);
  await o.shot?.('settings');
  await button(panel, 'Continue').click();
  if (o.language) await button(panel, 'Download').click();
  await button(panel, 'Take test capture').click({ timeout: 40_000 });
  await panel.getByText('The edges, direction and text look right.').click({ timeout: 40_000 });
  await o.shot?.('preview');
  await button(panel, 'Continue').click();
}

/** Reads the finished project straight from storage. */
export const stored = (panel) => panel.evaluate(async () => {
  const db = await new Promise((ok) => { const r = indexedDB.open('flipbook-to-pdf'); r.onsuccess = () => ok(r.result); });
  const all = (s) => new Promise((ok) => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => ok(r.result); });
  const projects = (await all('projects')).sort((a, b) => b.createdAt - a.createdAt), project = projects[0];
  const pages = (await all('pages')).filter((p) => p.projectId === project.id), pdf = (await all('pdfs')).find((p) => p.projectId === project.id);
  const bytes = pdf && new Uint8Array(await pdf.blob.arrayBuffer());
  let bin = ''; if (bytes) for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return { count: projects.length, partial: pdf?.partial, size: pdf?.size, project: { name: project.name, total: project.settings.totalPages, splitAt: project.settings.splitAt, status: project.status, completed: project.completed, method: project.nav.method }, verification: pdf?.verification, word: pdf?.word, path: pdf?.path, pdf: bin && btoa(bin),
    pages: pages.map((p) => ({ index: p.index, w: p.width, h: p.height, flags: p.flags, label: p.label, half: p.half, pars: new Set(p.ocrResult?.lines.map((l) => l.par)).size, text: p.ocrResult?.words.map((w) => w.text).join(' ') })) };
});

export const check = (ok, what) => { if (!ok) throw new Error(`Check failed: ${what}`); };
