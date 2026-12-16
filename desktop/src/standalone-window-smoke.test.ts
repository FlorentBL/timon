/**
 * A standalone app's window in a real Electron, headless, against a small
 * local server standing in for the interface: its preload exposes the app's
 * bridge, an email link reaches the page as `?mailto=`, and a plugin leaving
 * the app's page (`ctx.navigate`, a load; `history.pushState`, none) has that
 * page opened in Timon while the app window stays on its own. Opt-in, like
 * every Electron smoke.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';
import { smokeArgs, smokeElectron, smokeEnv } from './electron-binary.fixture.js';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const ID = 'app_0123456789abcdef';

/** `standalone-windows.ts` and every local module it reaches, transpiled as they are. */
function closure(entry: string): string[] {
  const seen = new Set<string>();
  const walk = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    const text = readFileSync(join(SRC, name), 'utf8');
    for (const match of text.matchAll(/from '\.\/([^']+)\.js'/g)) walk(`${match[1]}.ts`);
  };
  walk(entry);
  return [...seen];
}

const SMOKE = `
import { app, BrowserWindow } from 'electron';
import { writeSync } from 'node:fs';
import { join } from 'node:path';
import { StandaloneWindows } from './standalone-windows.js';
const fail = (e) => { writeSync(2, (e && e.stack || String(e)) + '\\n'); app.exit(1); };
process.on('uncaughtException', fail); process.on('unhandledRejection', fail);
app.on('window-all-closed', () => {});
const origin = process.env.SMOKE_ORIGIN;
const opened = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const windowsOf = new StandaloneWindows({
    home: process.env.TIMON_HOME, preload: join(process.env.TIMON_HOME, 'standalone-preload.cjs'), frameless: false,
    origin: () => origin, daemonUp: () => true, zoom: () => 1, setZoom: (f) => f, stepZoom: () => 1, background: () => '#ffffff',
    // The waiting page is Timon's own; here the window loads its address at once.
    startup: (contents, url) => ({ state: 'ready', needsUi: () => false, begin: async () => { await contents.loadURL(url); }, start: () => {}, retry: async () => {}, fail: () => {} }),
    launchCommand: { file: process.execPath, args: [] }, windowsIcon: () => null, rasterize: async () => new Map(),
    openInTimon: (route) => { opened.push(route); return true; }, openExternal: () => {}, locale: () => 'en',
    contextMenu: () => [], onKey: () => false, onWheelZoom: () => {}, confirmLeave: () => true, log: () => {}, allClosed: () => {},
    mailto: { claim: () => false, release: () => true, held: () => false },
  });
  const mail = 'mailto:ada@example.org?subject=Hi%20there&body=a%26b';
  await windowsOf.open('${ID}', { mailto: mail });
  await windowsOf.open('${ID}');
  const [w] = BrowserWindow.getAllWindows();
  const contents = w.webContents;
  for (let i = 0; i < 50 && !contents.getURL().includes('/standalone/'); i++) await wait(100);
  await wait(300);
  const out = { windows: BrowserWindow.getAllWindows().length, size: windowsOf.size };
  out.mailto = await contents.executeJavaScript("new URLSearchParams(location.search).get('mailto')");
  out.bridge = await contents.executeJavaScript("Object.keys(window.timonDesktop?.standaloneApp ?? {}).sort().join(',') + '|' + Object.keys(window.timonDesktop?.standaloneApp?.mailHandler ?? {}).sort().join(',')");
  out.node = await contents.executeJavaScript('typeof require + "," + typeof process');
  // A plugin's ctx.navigate: a load of another page of the interface.
  await contents.executeJavaScript("location.assign('/plugins'); true");
  await wait(800);
  out.afterNavigate = new URL(contents.getURL()).pathname;
  // A page reached without a load.
  await contents.executeJavaScript("history.pushState({}, '', '/agents?agent=mail'); true");
  await wait(800);
  out.afterPush = new URL(contents.getURL()).pathname;
  // Another site goes to the browser, never into the window.
  await contents.executeJavaScript("location.assign('https://example.org/'); true");
  await wait(500);
  out.afterExternal = new URL(contents.getURL()).pathname;
  out.opened = opened;
  out.windowsAfter = BrowserWindow.getAllWindows().length;
  console.log('STANDALONE_WINDOW_SMOKE ' + JSON.stringify(out));
  app.exit(0);
}).catch(fail);
`;

const PAGE = '<!doctype html><title>Inbox</title><p>app</p>';
const APPS = {
  apps: [{ id: ID, pluginId: 'timon-mail', name: 'Smoke Mail', logo: null, updatedAt: 1797062400000, available: true }],
  eligible: [{ pluginId: 'timon-mail', pagePath: '/mail', permissions: ['badge'], minSize: null }],
};

test('an app window keeps its page: Timon opens the others, and an email link reaches the page', {
  skip: process.env.TIMON_ELECTRON_SMOKE !== '1', timeout: 60_000,
}, async () => {
  const home = await mkdtemp(join(tmpdir(), 'timon-standalone-window-smoke-'));
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url ?? '');
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/api/ui/standalone-apps') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(APPS));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    for (const name of closure('standalone-windows.ts')) {
      const output = ts.transpileModule(readFileSync(join(SRC, name), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText;
      await writeFile(join(home, name.replace(/\.ts$/, '.js')), output);
    }
    const preload = ts.transpileModule(readFileSync(join(SRC, 'standalone-preload.cts'), 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    await writeFile(join(home, 'standalone-preload.cjs'), preload);
    await writeFile(join(home, 'package.json'), '{"type":"module"}');
    // zod and the other packages, as the shell resolves them.
    await symlink(join(SRC, '..', 'node_modules'), join(home, 'node_modules'), 'dir');
    await writeFile(join(home, 'smoke.js'), SMOKE);
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const result = await promisify(execFile)(smokeElectron(), smokeArgs(join(home, 'smoke.js')), {
      env: smokeEnv({ ...process.env, ELECTRON_RUN_AS_NODE: '', TIMON_HOME: home, SMOKE_ORIGIN: origin }),
      timeout: 55_000, maxBuffer: 2 * 1024 * 1024,
    }).catch((error) => { throw new Error(`standalone window smoke failed (${error.code ?? error.signal}): ${error.stdout}\n${error.stderr}`); });
    const line = /STANDALONE_WINDOW_SMOKE (.*)/.exec(result.stdout)?.[1];
    assert.ok(line, result.stdout + result.stderr);
    const out = JSON.parse(line) as Record<string, unknown>;
    assert.equal(out.windows, 1, 'one window per app: a second open focuses it');
    assert.equal(out.mailto, 'mailto:ada@example.org?subject=Hi%20there&body=a%26b', 'the page reads the link as the system gave it');
    assert.equal(out.bridge, 'mailHandler,notify,setBadge|get,set');
    assert.equal(out.node, 'undefined,undefined', 'the page gets no Node');
    assert.equal(out.afterNavigate, `/standalone/${ID}`, 'ctx.navigate leaves the app window on its page');
    assert.equal(out.afterPush, `/standalone/${ID}`, 'so does a pushState to another page');
    assert.equal(out.afterExternal, `/standalone/${ID}`);
    assert.deepEqual(out.opened, ['/plugins', '/agents?agent=mail'], 'both pages open in Timon');
    assert.equal(out.windowsAfter, 1);
    assert.ok(!requests.some((url) => url.startsWith('/plugins') || url.startsWith('/agents')), 'the server never served them to the app window');
    assert.ok(requests.some((url) => url.startsWith(`/standalone/${ID}?mailto=`)));
  } finally {
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});
