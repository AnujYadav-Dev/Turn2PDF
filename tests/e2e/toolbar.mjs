// Release build only: a real toolbar click must open the side panel and allow capture without broad host access.
import { serve, launch, check, configure, openPanel, button, stored } from './helpers.mjs';
const { port, close } = await serve();
const b = await launch('dist', ['--enable-unsafe-extension-debugging']);
let failed = 0;
try {
  const book = b.ctx.pages()[0];
  await book.goto(`http://localhost:${port}/book.html`);
  const tab = () => b.sw.evaluate(async () => { const [t] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }); return { url: t.url, id: t.id, windowId: t.windowId, shot: await chrome.tabs.captureVisibleTab(t.windowId, { format: 'png' }).then((u) => u.length, (e) => e.message) }; });
  const before = await tab();
  check(typeof before.shot === 'string', 'no access before the click');
  const cdp = await b.ctx.browser().newBrowserCDPSession();
  const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const target = targetInfos.find((t) => t.url.includes('/book.html'));
  await cdp.send('Extensions.triggerAction', { id: b.id, targetId: target.targetId });
  await book.waitForTimeout(1500);
  const after = await tab();
  check(after.url?.includes('/book.html') && typeof after.shot === 'number', `access after the click: ${JSON.stringify(after)}`);
  const contexts = await b.sw.evaluate(() => chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] }));
  check(contexts.length === 1, `side panel is open: ${contexts.length}`);
  // The whole flow with only the access that click gave.
  const url = book.url();
  check(after.url === url, 'same tab');
  const panel = await openPanel(b, book);
  const w = await book.evaluate(() => innerWidth);
  await configure(panel, book, { name: 'Release', area: [120, 20, 680, 740], next: [w - 42, 382], prev: [42, 382], pages: 4 });
  await button(panel, 'Start capture').click();
  await panel.getByText('Your PDF is ready').waitFor({ timeout: 60_000 });
  const r = await stored(panel);
  check(r.pages.length === 4 && r.verification.state === 'searchable', 'release build result');
  console.log('PASS  toolbar click opens the panel and gives access');
} catch (e) { failed = 1; console.log('FAIL  toolbar:', e.message); }
await b.close(); close(); process.exit(failed);
