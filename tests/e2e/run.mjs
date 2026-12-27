// Runs the browser scenarios. Pass parts of names, separated by commas, to run only some.
import { serve } from './helpers.mjs';
import { scenarios } from './scenarios.mjs';

const only = process.argv[2]?.split(',');
const { port, close } = await serve();
let failed = 0;
const queue = Object.entries(scenarios).filter(([n]) => !only || only.some((o) => n.includes(o)));
const one = async ([name, fn]) => {
  const t = Date.now();
  try { await fn(`http://localhost:${port}`); console.log(`PASS  ${name} (${Math.round((Date.now() - t) / 1000)}s)`); }
  catch (e) { failed++; console.log(`FAIL  ${name} (${Math.round((Date.now() - t) / 1000)}s)\n      ${String(e.message ?? e).split('\n').slice(0, 8).join('\n      ')}`); }
};
// Five browsers at a time: more of them slow each other down enough to cause false failures.
const lane = async () => { for (let next = queue.shift(); next; next = queue.shift()) await one(next); };
await Promise.all(Array.from({ length: 5 }, lane));
close();
process.exit(failed ? 1 : 0);
