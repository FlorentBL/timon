/**
 * Run from app/ after npm run typecheck (generates the English dictionary).
 * Only the canvas and its client-side dependencies are bundled, in a fresh home.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import postcss from 'postcss';
import tailwind from 'tailwindcss';
import { smokeArgs, smokeElectron, smokeEnv } from '../../../desktop/src/electron-binary.fixture.ts';

if (process.platform !== 'linux') throw new Error('This benchmark requires Linux headless Ozone.');
const dir = import.meta.dirname;
const root = resolve(dir, '../..');
const out = mkdtempSync(join(tmpdir(), 'canvas-frames-'));
const electron = smokeElectron();
const esbuild = createRequire(import.meta.resolve('tsx'))('esbuild');
const globals = join(root, 'src', 'styles', 'globals.css');
const css = await postcss([tailwind(join(root, 'tailwind.config.ts'))])
  .process(readFileSync(globals, 'utf8'), { from: globals });
// The terminal and flow editor imports do not belong to the canvas.
css.root.walkAtRules('import', (rule) => { rule.remove(); });
writeFileSync(join(out, 'canvas.css'), css.root.toString().replaceAll('./fonts/', pathToFileURL(join(root, 'src', 'styles', 'fonts')).href + '/'));
writeFileSync(join(out, 'index.html'), `<!doctype html>
<html class="dark" lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src file:; img-src data:">
<link rel="stylesheet" href="canvas.css">
<div id="root" style="height:100vh"></div><script src="canvas.js"></script></html>`);

await esbuild.build({
  absWorkingDir: root, entryPoints: [join(dir, 'canvas-page.jsx')],
  bundle: true, minify: true, jsx: 'automatic', outfile: join(out, 'canvas.js'),
  define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"' },
  plugins: [{
    name: 'static-route',
    setup(build) {
      build.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: 'navigation', namespace: 'fixture' }));
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
        contents: `export const useRouter = () => ({}), usePathname = () => '/agents',
                   useSearchParams = () => new URLSearchParams(), useParams = () => ({});`,
      }));
    },
  }],
});

const config = {
  out, width: 1440, height: 900, dragged: 'p05.lead', hub: 'p16.lead',
  repeat: 2, timeoutMs: 200_000, loadBefore: loadavg()[0],
};
console.log('Report:', join(out, 'report.json'));
const args = smokeArgs(join(dir, 'agents-canvas-frames-electron.mjs'), true);
const child = spawnSync(electron, ['--disable-setuid-sandbox', ...args], {
  stdio: 'inherit', timeout: config.timeoutMs + 5000, killSignal: 'SIGKILL',
  env: smokeEnv({ ...process.env, TIMON_HOME: out, TIMON_ELECTRON_SMOKE_HEADLESS: '1',
    TIMON_BENCH_CONFIG: JSON.stringify(config) }, true),
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
