import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { join } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { button, check, configure, launch, openPanel, option, shots, stored } from './helpers.mjs';

const AREA = [120, 20, 680, 740];
const done = (panel, ms = 100_000) => panel.getByText('Your PDF is ready').waitFor({ timeout: ms });
const chapters = (r) => r.pages.filter((p) => p.index >= 0).map((p) => Number(/Chapter (\d+)/.exec(p.text ?? '')?.[1]));
const range = (a, n) => Array.from({ length: n }, (_, i) => a + i);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function withBook(base, path, fn) {
  const b = await launch();
  try {
    const book = b.ctx.pages()[0];
    await book.goto(base + path);
    const panel = await openPanel(b, book);
    try { await fn({ b, book, panel }); check(!b.errors.length, `panel errors: ${b.errors}`); }
    catch (e) { await panel.screenshot({ path: join(shots, `fail-${path.replace(/\W+/g, '_')}.png`) }).catch(() => {}); throw e; }
  } finally { await b.close(); }
}

const dialog = (panel) => panel.getByRole('dialog');
const FINISH = 'This Is the Last Page – Finish Capture';
const snap = async (panel, n) => { await panel.setViewportSize({ width: 380, height: 800 }); for (const t of ['light', 'dark']) { await panel.evaluate((t) => (document.documentElement.dataset.theme = t), t); await panel.waitForTimeout(400); await panel.screenshot({ path: join(shots, `new-${n}-${t}.png`) }); } };

export const scenarios = {
  // Two-page mode without a page count; the book ends on a left page; then delete, rebuild, back up, restore.
  'spread until finished, then edit and restore': (base) => withBook(base, '/book.html?spread&last=5', async ({ book, panel }) => {
    const w = await book.evaluate(() => innerWidth);
    await configure(panel, book, { name: 'Open spread', area: [90, 20, 1090, 740], mode: 'Two-Page Spread', next: [w - 42, 382], prev: [42, 382], shot: (n) => snap(panel, n) });
    await button(panel, 'Start capture').click();
    await panel.getByText('The page did not change').waitFor({ timeout: 60_000 });
    await snap(panel, 'question');
    await button(panel, FINISH).click();
    await dialog(panel).getByText('Finish with 6 pages?').waitFor();
    await option(panel, 'On the left page').click();
    await dialog(panel).getByText('Finish with 5 pages?').waitFor();
    await snap(panel, 'finish');
    await button(panel, 'Finish capture').click();
    await done(panel);
    let r = await stored(panel);
    check(same(chapters(r), range(1, 5)), `order: ${chapters(r)}`);
    check(r.project.status === 'complete' && r.project.total === 5 && !r.partial, `finished: ${JSON.stringify(r.project)}`);
    check(Math.abs(r.project.splitAt - 0.5) < 0.01, `fold ${r.project.splitAt}`);
    check(r.pages.every((p) => p.pars === 2), `heading and paragraph: ${r.pages.map((p) => p.pars)}`);
    check(r.pages.every((p) => new RegExp(`number ${p.label} in the book`).test(p.text)), 'each half keeps its own sentences');
    await snap(panel, 'result');

    await button(panel, 'Review pages').click();
    await panel.locator('.page').nth(1).click();
    await dialog(panel).getByRole('button', { name: 'Delete', exact: true }).click();
    await snap(panel, 'delete');
    await button(panel, 'Delete page').click();
    await panel.getByText('A page has changed').waitFor();
    await button(panel, 'Back').click();
    await button(panel, 'Create PDF').click();
    await done(panel);
    r = await stored(panel);
    check(same(chapters(r), [1, 3, 4, 5]) && same(r.pages.map((p) => p.label), ['1', '2', '3', '4']), `after delete: ${chapters(r)}`);
    check(same(r.pages.map((p) => p.half), [0, 0, 1, 0]), `halves: ${r.pages.map((p) => p.half)}`);

    const before = r.size;
    await button(panel, 'Change and rebuild').click();
    await dialog(panel).getByLabel('PDF quality').selectOption('best');
    await snap(panel, 'rebuild');
    await button(panel, 'Rebuild PDF').click();
    await panel.waitForTimeout(500);
    await done(panel);
    r = await stored(panel);
    check(r.size !== before && r.verification.state === 'searchable', `rebuilt ${before} to ${r.size}`);

    await button(panel, 'Back up project').click();
    const note = await panel.getByText('Backup saved:').textContent();
    await panel.reload();
    await panel.locator('input[type=file]').setInputFiles(note.replace(/^.*Backup saved: /, '').trim());
    await dialog(panel).getByText('Open spread').waitFor();
    await snap(panel, 'restore');
    await dialog(panel).getByText('I own this document').click();
    await button(panel, 'Restore').click();
    await dialog(panel).waitFor({ state: 'detached' });
    const back = await stored(panel);
    check(back.count === 2 && back.project.name !== 'Open spread' && back.project.status === 'complete', `restored: ${JSON.stringify(back.project)}`);
    check(same(chapters(back), [1, 3, 4, 5]) && back.size === r.size, 'restored pages and PDF');
  }),

  // Word output with cover, heading, picture and blank page; then the PDF from the same project.
  'word file': (base) => withBook(base, '/book.html?cover&pic=2&blank=3', async ({ book, panel }) => {
    const w = await book.evaluate(() => innerWidth);
    await configure(panel, book, { name: 'Word book', cover: [180, 20, 620, 740], area: AREA, next: [w - 42, 382], prev: [42, 382], pages: 4, format: 'Word', shot: async (n) => { if (n === 'settings') { await panel.getByText('Save as').scrollIntoViewIfNeeded(); await snap(panel, 'format'); } } });
    await button(panel, 'Start capture').click();
    await panel.getByText('The page looks empty').waitFor({ timeout: 60_000 });
    await button(panel, 'Keep as a blank page').click();
    await panel.getByText('Your Word file is ready').waitFor({ timeout: 100_000 });
    await panel.getByText('Checked: all recognized text is in the Word file.').waitFor();
    await snap(panel, 'word');
    let r = await stored(panel);
    check(r.word.state === 'searchable' && !r.path, `word result: ${JSON.stringify(r.word)}`);
    copyFileSync(r.word.path, join(shots, 'sample.docx'));
    const parts = unzipSync(new Uint8Array(readFileSync(r.word.path)));
    const xml = strFromU8(parts['word/document.xml']);
    const pages = xml.split('<w:bookmarkStart').slice(1);
    check(pages.length === 5, `five book pages: ${pages.length}`);
    check(same(pages.map((p) => (p.match(/<w:drawing>/g) ?? []).length), [1, 0, 1, 0, 0]), 'cover and one picture');
    check([1, 2, 4].every((n) => new RegExp(`Chapter ${n}<`).test(pages[n]) && new RegExp(`number ${n} in the book\\.<`).test(pages[n])), 'text of each page');
    check((xml.match(/Heading[12]"/g) ?? []).length >= 3, 'chapter titles are headings');
    check(pages[2].indexOf('number 2 in') < pages[2].indexOf('<w:drawing>') && pages[2].indexOf('<w:drawing>') < pages[2].indexOf('sample landscape'), 'picture stands between its paragraphs');
    await button(panel, 'Save PDF').click();
    await button(panel, 'Show PDF').waitFor();
    await button(panel, 'Change and rebuild').click();
    await option(dialog(panel), 'PDF').click();
    await button(panel, 'Rebuild PDF').click();
    await done(panel);
    r = await stored(panel);
    check(r.verification.state === 'searchable' && r.path, 'PDF from the same pages');
    await button(panel, 'Save as Word').click();
    await panel.getByText('Word file saved').waitFor({ timeout: 30_000 });
    await snap(panel, 'pdf-result');
  }),

  // A spread captured in the wrong mode is repaired without capturing again.
  'wrong mode, split afterwards': (base) => withBook(base, '/book.html?spread', async ({ book, panel }) => {
    const w = await book.evaluate(() => innerWidth);
    await configure(panel, book, { name: 'Wide', area: [90, 20, 1090, 740], next: [w - 42, 382], prev: [42, 382], pages: 3, shot: async (n) => { if (n === 'area') { await panel.getByText('This area is wide').waitFor(); await snap(panel, 'hint'); } } });
    await button(panel, 'Start capture').click();
    await done(panel);
    // Even before the split, the left page must be read before the right one.
    const wide = await stored(panel);
    check(wide.pages.every((p, i) => new RegExp(`^Chapter ${i * 2 + 1} .*number ${i * 2 + 1} in the book\\. Chapter ${i * 2 + 2} .*number ${i * 2 + 2} in the book\\.$`).test(p.text)), `mixed lines: ${wide.pages[0].text}`);
    await button(panel, 'Split pages in two').click();
    await dialog(panel).locator('.split').waitFor();
    await snap(panel, 'split');
    await button(panel, 'Split pages').click();
    await dialog(panel).waitFor({ state: 'detached', timeout: 30_000 });
    await done(panel);
    const r = await stored(panel);
    check(same(chapters(r), range(1, 6)), `order: ${chapters(r)}`);
    check(r.verification.state === 'searchable' && r.verification.pageCount === 6, JSON.stringify(r.verification));
  }),

  // Next is switched off at the end; later the book is reopened and finished with the running button.
  'disabled Next, capture more, finish after page': (base) => withBook(base, '/book.html?disable&last=4', async ({ book, panel }) => {
    const w = await book.evaluate(() => innerWidth);
    await panel.evaluate(() => {
      window.seen = { awake: 0, released: 0, notes: 0 };
      const { power } = chrome, on = power.requestKeepAwake.bind(power), off = power.releaseKeepAwake.bind(power), osc = AudioContext.prototype.createOscillator;
      power.requestKeepAwake = (l) => { window.seen.awake++; on(l); };
      power.releaseKeepAwake = () => { window.seen.released++; off(); };
      AudioContext.prototype.createOscillator = function () { window.seen.notes++; return osc.call(this); };
    });
    await configure(panel, book, { name: 'Off', area: AREA, next: [w - 42, 382], prev: [42, 382], pages: 20 });
    await button(panel, 'Start capture').click();
    await panel.getByText('The Next button is switched off').waitFor({ timeout: 60_000 });
    const seen = await panel.evaluate(() => window.seen);
    check(seen.awake === 1 && seen.released === 0 && seen.notes === 2, `awake and sound: ${JSON.stringify(seen)}`);
    let early = 0;
    for (let i = 0; i < 40 && early < 4; i++) { early = (await stored(panel)).pages.filter((p) => p.text).length; await panel.waitForTimeout(500); }
    check(early === 4, `read during capture: ${early}`);
    await button(panel, FINISH).click();
    await button(panel, 'Finish capture').click();
    await done(panel);
    const rest = await panel.evaluate(() => window.seen);
    check(rest.awake === rest.released && rest.notes === 4, `released, second sound: ${JSON.stringify(rest)}`);
    let r = await stored(panel);
    check(same(chapters(r), range(1, 4)) && r.project.total === 4 && r.project.status === 'complete', `early end: ${chapters(r)}`);
    await book.evaluate(() => { last = 40; draw(); });
    await button(panel, 'Capture more pages').click();
    await snap(panel, 'more');
    await dialog(panel).getByRole('button', { name: 'Continue' }).click();
    await button(panel, 'Resume').click();
    await panel.getByText('6 pages', { exact: true }).waitFor({ timeout: 60_000 });
    await button(panel, 'Finish after this page').click();
    await snap(panel, 'running');
    await dialog(panel).getByText(/Finish with \d+ pages/).waitFor({ timeout: 30_000 });
    await button(panel, 'Finish capture').click();
    await done(panel);
    r = await stored(panel);
    check(r.pages.length >= 7 && same(chapters(r), range(1, r.pages.length)) && r.project.total === r.pages.length, `more: ${chapters(r)}`);
    // Marks one page as badly read, then looks for it.
    await panel.evaluate(async () => {
      const db = await new Promise((ok) => { const q = indexedDB.open('flipbook-to-pdf'); q.onsuccess = () => ok(q.result); });
      const s = db.transaction('pages', 'readwrite').objectStore('pages');
      const all = await new Promise((ok) => { const q = s.getAll(); q.onsuccess = () => ok(q.result); });
      const p = all.find((x) => x.label === '3'); p.ocrResult.confidence = 60;
      await new Promise((ok) => { s.put(p).onsuccess = ok; });
    });
    await button(panel, 'Review pages').click();
    await panel.getByText('Show only pages to check').click();
    check((await panel.locator('.page').count()) === 1 && /Doubtful text/.test(await panel.locator('.page').innerText()), 'doubtful page listed');
    await panel.reload();
    await panel.getByRole('button', { name: 'Settings' }).click();
    await panel.getByText('Keep the computer awake').waitFor();
    await snap(panel, 'options');
  }),

  // Cover, slow blank loading screen, PDF read back, screenshots in both themes.
  'cover, slow loading': (base) => withBook(base, '/book.html?cover&load=700', async ({ book, panel }) => {
    const shot = async (n) => { await panel.setViewportSize({ width: 380, height: 800 }); for (const t of ['light', 'dark']) { await panel.evaluate((t) => (document.documentElement.dataset.theme = t), t); await panel.waitForTimeout(400); await panel.screenshot({ path: join(shots, `${n}-${t}.png`) }); } };
    await shot('home');
    await configure(panel, book, { name: 'Sample book', cover: [180, 20, 620, 740], area: AREA, next: [book.viewportSize()?.width ?? (await book.evaluate(() => innerWidth)) - 42, 382], prev: [42, 382], pages: 8, load: 700, shot });
    await button(panel, 'Start capture').click();
    await panel.getByText('3 of 8').first().waitFor({ timeout: 60_000 });
    await shot('capture');
    await done(panel, 150_000);
    await shot('result');
    const r = await stored(panel);
    check(same(chapters(r), range(1, 8)), `order: ${chapters(r)}`);
    check(r.project.method === 'element', `slow loading must not break the button test: ${r.project.method}`);
    check(r.pages[0].index === -1 && /Sample Book/.test(r.pages[0].text), `cover text: ${r.pages[0].text}`);
    check(r.verification.state === 'searchable', JSON.stringify(r.verification));
    const bytes = Buffer.from(r.pdf, 'base64');
    writeFileSync(join(shots, 'sample.pdf'), bytes);
    const pdf = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
    check(pdf.numPages === 9, 'page count');
    const text = (await (await pdf.getPage(8)).getTextContent()).items.map((i) => i.str).join('');
    check(/Chapter 7/.test(text) && /number 7 in the book/.test(text), `page 7 text: ${text}`);
    await button(panel, 'Review pages').click();
    await panel.locator('.page').nth(8).waitFor();
    await shot('review');
    // Capture one page again: the book now shows page 8, saved over page 8.
    await panel.locator('.page').nth(8).click();
    await shot('page');
    await button(panel, 'Capture again').click();
    await panel.getByText('A page has changed').waitFor();
    await panel.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await button(panel, 'Back').click();
    await button(panel, 'Create PDF').click();
    await done(panel);
    const again = await stored(panel);
    check(same(chapters(again), range(1, 8)) && again.verification.state === 'searchable', 'PDF after recapture');
  }),

  // Downloads the Hindi language file, then checks Hindi search text in the PDF.
  'hindi': (base) => withBook(base, '/book.html?hindi', async ({ book, panel }) => {
    await configure(panel, book, { name: 'Hindi', area: AREA, pages: 1, language: 'hin' });
    await button(panel, 'Start capture').click();
    await done(panel);
    const r = await stored(panel);
    check(/भारत/.test(r.pages[0].text) && /पुस्तक/.test(r.pages[0].text), `text: ${r.pages[0].text}`);
    check(r.verification.state === 'searchable', JSON.stringify(r.verification));
    const pdf = await getDocument({ data: new Uint8Array(Buffer.from(r.pdf, 'base64')), verbosity: 0 }).promise;
    check((await (await pdf.getPage(1)).getTextContent()).items.map((i) => i.str).join('').includes('पुस्तक'), 'Hindi text in the PDF');
  }),

  // Twenty pages in one go: order, no duplicates, exactly 19 turns.
  'twenty pages': (base) => withBook(base, '/book.html', async ({ book, panel }) => {
    const w = await book.evaluate(() => innerWidth);
    await configure(panel, book, { name: 'Twenty', area: AREA, next: [w - 42, 382], prev: [42, 382], pages: 20 });
    const before = await book.evaluate(() => window.turns);
    await button(panel, 'Start capture').click();
    await done(panel);
    const r = await stored(panel);
    check(same(chapters(r), range(1, 20)), `order: ${chapters(r)}`);
    check((await book.evaluate(() => window.turns)) - before === 19, 'Next was pressed exactly 19 times');
    check(r.verification.state === 'searchable', JSON.stringify(r.verification));
  }),

  // Cross-origin frame, spreads with an odd page count, panel reloaded in the middle.
  'embedded spread, panel closed mid-run': (base) => withBook(base, '/frame.html?spread', async ({ book, panel }) => {
    // Frame offset 30,8; stage 90,20, 1000 by 720.
    await configure(panel, book, { name: 'Spread', area: [120, 28, 1120, 748], next: [30 + 1100 - 42, 390], prev: [72, 390], pages: 9, spread: true, quality: 'best' });
    await button(panel, 'Start capture').click();
    await panel.getByText('4 of 9').first().waitFor({ timeout: 60_000 });
    await panel.reload();
    await panel.getByText('Paused').waitFor();
    await button(panel, 'Resume Previous Capture').click();
    await button(panel, 'Resume').click();
    const ask = panel.getByText('Open page');
    const first = await Promise.race([done(panel).then(() => 'done'), ask.waitFor({ timeout: 100_000 }).then(() => 'ask', () => 'none')]);
    if (first === 'ask') { await button(panel, 'Page is open').click(); await done(panel); }
    const r = await stored(panel);
    check(same(chapters(r), range(1, 9)), `order: ${chapters(r)}`);
    check(r.pages.every((p) => p.w === r.pages[0].w), 'equal halves');
    check(r.verification.state === 'searchable', JSON.stringify(r.verification));
  }),

  // Controls drawn on a canvas; the book ends early, so the user is asked.
  'canvas controls, book ends early': (base) => withBook(base, '/book.html?canvas&last=4', async ({ book, panel }) => {
    await configure(panel, book, { name: 'Canvas', area: AREA, next: [748, 384], prev: [48, 384], pages: 6 });
    await button(panel, 'Start capture').click();
    await panel.getByText('The page did not change').waitFor({ timeout: 60_000 });
    await button(panel, 'Pause here').click();
    await button(panel, 'PDF of pages so far').click();
    await panel.getByText('Your partial PDF is ready').waitFor({ timeout: 60_000 });
    const r = await stored(panel);
    check(same(chapters(r), range(1, 4)), `order: ${chapters(r)}`);
    check(r.project.status === 'paused', 'partial stays resumable');
  }),

  // Scripted clicks ignored, arrow keys work; blank page; tab hidden, then closed and reopened.
  'arrow keys, blank page, tab hidden and closed': (base) => withBook(base, '/book.html?untrusted&keys&blank=3', async ({ b, book, panel }) => {
    const w = await book.evaluate(() => innerWidth);
    await panel.evaluate(() => 0);
    await configure(panel, book, { name: 'Keys', area: AREA, next: [w - 42, 382], prev: [42, 382], pages: 7 });
    await button(panel, 'Start capture').click();
    await panel.getByText('The page looks empty').waitFor({ timeout: 60_000 });
    await button(panel, 'Keep as a blank page').click();
    await panel.getByText('4 of 7').first().waitFor({ timeout: 60_000 });
    const other = await b.ctx.newPage();
    const inBookWindow = await b.sw.evaluate(async (url) => { const all = await chrome.tabs.query({}); return !all.find((t) => t.url === url).active; }, book.url());
    if (!inBookWindow) await b.sw.evaluate(async (url) => { const t = (await chrome.tabs.query({})).find((x) => x.url === url); await chrome.tabs.create({ windowId: t.windowId, active: true, url: 'about:blank' }); }, book.url());
    await panel.getByText('must stay in front').waitFor({ timeout: 20_000 });
    await other.close();
    const at = (await stored(panel)).project.completed;
    const url = book.url();
    await book.close();
    const again = await b.ctx.newPage();
    await again.goto(`${url}&from=${at + 1}`);
    await panel.close();
    const p2 = await openPanel(b, again);
    await button(p2, 'Resume Previous Capture').click();
    await button(p2, 'Resume').click();
    const next = await Promise.race([p2.getByText('Open page').waitFor({ timeout: 30_000 }).then(() => 'ask'), p2.getByText('zoom has changed').waitFor({ timeout: 30_000 }).then(() => 'size')]);
    check(next === 'ask', `resume asked: ${next}`);
    await button(p2, 'Page is open').click();
    await done(p2);
    const r = await stored(p2);
    check(r.project.method === 'key', `method ${r.project.method}`);
    check(same(chapters(r).filter(Boolean), [1, 2, 4, 5, 6, 7]), `order: ${chapters(r)}`);
    check(r.pages[2].flags[0] === 'blank' && same(r.verification.textlessPages, ['3']), 'blank page is reported');
  }),
};
