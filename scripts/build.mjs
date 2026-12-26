// Builds the extension into dist/ (release) or dist-test/ (browser tests).
// The test build adds host access, because automation cannot click the toolbar icon.
import { build } from 'vite';
import preact from '@preact/preset-vite';
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const test = process.argv.includes('--test');
const out = resolve(root, test ? 'dist-test' : 'dist');
const nm = (p) => resolve(root, 'node_modules', p);

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await Promise.all([
  build({
    root, configFile: false, logLevel: 'warn', base: './', publicDir: false, plugins: [preact()],
    build: {
      outDir: out, emptyOutDir: false, target: 'chrome120', modulePreload: false, chunkSizeWarningLimit: 4000,
      rollupOptions: {
        input: { panel: resolve(root, 'panel.html'), background: resolve(root, 'src/background/index.ts') },
        output: { entryFileNames: '[name].js', chunkFileNames: 'assets/[name]-[hash].js', assetFileNames: 'assets/[name]-[hash][extname]' },
      },
    },
  }),
  build({
    root, configFile: false, logLevel: 'warn', publicDir: false,
    build: {
      outDir: out, emptyOutDir: false, target: 'chrome120',
      lib: { entry: resolve(root, 'src/content/index.ts'), formats: ['iife'], name: 'flipbookContent', fileName: () => 'content.js' },
    },
  }),
]);

cpSync(resolve(root, 'static/icons'), resolve(out, 'icons'), { recursive: true });
mkdirSync(resolve(out, 'ocr/lang'), { recursive: true });
cpSync(nm('tesseract.js/dist/worker.min.js'), resolve(out, 'ocr/worker.min.js'));
for (const f of readdirSync(nm('tesseract.js-core'))) {
  if (/lstm\.wasm\.js$/.test(f)) cpSync(nm(`tesseract.js-core/${f}`), resolve(out, 'ocr', f));
}
cpSync(nm('@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz'), resolve(out, 'ocr/lang/eng.traineddata.gz'));
cpSync(nm('pdfjs-dist/build/pdf.worker.min.mjs'), resolve(out, 'pdf.worker.min.mjs'));

const manifest = JSON.parse(readFileSync(resolve(root, 'static/manifest.json'), 'utf8'));
if (test) {
  manifest.name += ' (test build)';
  manifest.host_permissions = ['<all_urls>'];
}
writeFileSync(resolve(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log('Built', out);
