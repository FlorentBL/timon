/**
 * A standalone app from end to end, headless, in temporary folders only:
 *
 *  1. the daemon's own routes, store and auth (`orchestrator/src/standalone-apps`),
 *     in a temporary TIMON_HOME, with a person signed in and Timon Mail's
 *     manifest (`timon-mail`, page `/mail`, `standalone` block) as the
 *     installed plugin;
 *  2. an interface server standing in for Next: its `/api/ui/standalone-apps`
 *     relays the session to the daemon as the real proxy does, and
 *     `/standalone/<id>` serves the web client's real `StandaloneWindow`,
 *     bundled from `app/src`, with Timon Mail's page registered at `/mail`;
 *  3. a real Electron: the "Install as app" handlers install the Linux
 *     launcher in a temporary XDG data folder, the command line of that
 *     launcher is read back and resolved by the shell's link reader, the
 *     app's window opens on it and shows `/mail` alone, then the app is
 *     uninstalled.
 *
 * Every folder involved is listed before the install and after the
 * uninstall: what the install wrote is gone, and nothing else changed.
 * Opt-in, like every Electron smoke; run under `env -u DISPLAY -u
 * WAYLAND_DISPLAY` with `TIMON_ELECTRON_SMOKE_HEADLESS=1`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';
import { smokeArgs, smokeElectron, smokeEnv } from './electron-binary.fixture.js';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const REPO = fileURLToPath(new URL('../..', import.meta.url));
const SMOKE_ON = process.env.TIMON_ELECTRON_SMOKE === '1' && process.platform === 'linux';

/** Every local module `entries` reach, transpiled as they are. */
function closure(...entries: string[]): string[] {
  const seen = new Set<string>();
  const walk = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    const text = readFileSync(join(SRC, name), 'utf8');
    for (const match of text.matchAll(/from '\.\/([^']+)\.js'/g)) walk(`${match[1]}.ts`);
  };
  for (const entry of entries) walk(entry);
  return [...seen];
}

/** Each file and folder under `root`, with a hash of each file: what "nothing moved" compares. */
function listing(root: string, skip: (rel: string) => boolean = () => false): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      const rel = relative(root, path);
      if (skip(rel)) continue;
      const st = statSync(path);
      if (st.isDirectory()) { out.set(`${rel}/`, 'dir'); walk(path); } else out.set(rel, createHash('sha256').update(readFileSync(path)).digest('hex'));
    }
  };
  walk(root);
  return out;
}

function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [path, hash] of before) if (after.get(path) !== hash) out.push(after.has(path) ? `changed ${path}` : `removed ${path}`);
  for (const path of after.keys()) if (!before.has(path)) out.push(`left ${path}`);
  return out;
}

const PAGE_ENTRY = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { StandaloneWindow } from '@/components/standalone/standalone-window';
import { MainWindowOnly } from '@/components/standalone/main-window-only';
import { declareSlot, register } from '@/lib/plugin-host/slots';
// What Timon Mail's client half registers: its page, keyed by its route.
declareSlot('page', 'keyed', 'timon-mail');
register({ slot: 'page', pluginId: 'timon-mail', key: '/mail' }, () => React.createElement('main', { 'data-mail-page': '' }, 'Timon Mail inbox'));
const id = location.pathname.split('/')[2] ?? '';
createRoot(document.getElementById('root')).render(
  React.createElement(PathnameContext.Provider, { value: location.pathname },
    React.createElement(StandaloneWindow, { id }),
    // The root layout's own surfaces sit behind this gate: the probe shows whether they would mount.
    React.createElement(MainWindowOnly, null, React.createElement('div', { 'data-main-window-only': '' }))));
`;

const SMOKE = `
import { app, BrowserWindow, session } from 'electron';
import { readFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { StandaloneWindows } from './standalone-windows.js';
import { createAppInstaller } from './app-install-electron.js';
import { launcherDirs } from './app-install.js';
import { standaloneInstallHandlers } from './standalone-install-ipc.js';
import { shellLinkFromArgv } from './standalone-link.js';
const fail = (e) => { writeSync(2, (e && e.stack || String(e)) + '\\n'); app.exit(1); };
process.on('uncaughtException', fail); process.on('unhandledRejection', fail);
app.on('window-all-closed', () => {});
app.setPath('userData', process.env.SMOKE_CHROMIUM);
const origin = process.env.SMOKE_ORIGIN;
const state = process.env.SMOKE_STATE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const out = {};
  await session.defaultSession.cookies.set({ url: origin, name: process.env.SMOKE_COOKIE, value: process.env.SMOKE_SESSION, httpOnly: true });
  const ui = (path, init = {}) => session.defaultSession.fetch(origin + path, { ...init, headers: { 'content-type': 'application/json' } });
  // The dialog's "Install": the record first, through the interface's proxy.
  const created = await ui('/api/ui/standalone-apps', { method: 'POST', body: JSON.stringify({ pluginId: 'timon-mail' }) });
  const record = await created.json();
  out.created = { status: created.status, id: record.id, name: record.name, link: record.link };
  const windowsOf = new StandaloneWindows({
    home: state, preload: join(process.env.SMOKE_BUILD, 'standalone-preload.cjs'), frameless: false,
    origin: () => origin, daemonUp: () => true, zoom: () => 1, setZoom: (f) => f, stepZoom: () => 1, background: () => '#ffffff',
    startup: (contents, url) => ({ state: 'ready', needsUi: () => false, begin: async () => { await contents.loadURL(url); }, start: () => {}, retry: async () => {}, fail: () => {} }),
    launchCommand: { file: process.execPath, args: [] }, windowsIcon: () => null, rasterize: async () => new Map(),
    openInTimon: () => true, openExternal: () => {}, locale: () => 'en',
    contextMenu: () => [], onKey: () => false, onWheelZoom: () => {}, confirmLeave: () => true, log: () => {}, allClosed: () => {},
    mailto: { claim: () => false, release: () => true, held: () => false },
  });
  const installer = createAppInstaller({
    refreshCaches: async () => {},
    dirs: launcherDirs({ platform: 'linux', env: process.env, home: homedir(), appData: '', desktop: '', userData: state }),
  });
  // Then the launchers, by the same handlers as the main window's IPC: the shell reads name and logo with the session.
  const handlers = standaloneInstallHandlers({
    installer,
    appOf: async (_caller, id) => { const info = await windowsOf.appInfo(id, session.defaultSession); return info ? { id: info.id, name: info.name, logo: info.logo } : null; },
    isOpen: (id) => windowsOf.isOpen(id), open: async (id) => { await windowsOf.open(id); return true; },
    reread: (id) => windowsOf.reread(id), forget: (id) => windowsOf.forget(id), log: (line) => writeSync(2, line + '\\n'),
  });
  out.install = await handlers.install(null, { id: record.id });
  if (out.install.status !== 'installed') throw new Error('install: ' + JSON.stringify(out));
  // What the system runs when the person clicks the launcher.
  const entry = readFileSync(join(process.env.XDG_DATA_HOME, 'applications', 'timon-app-' + record.id + '.desktop'), 'utf8');
  out.entryName = /^Name=(.*)$/m.exec(entry)?.[1];
  const exec = /^Exec=(.*)$/m.exec(entry)?.[1] ?? '';
  const argv = [...exec.matchAll(/"((?:[^"\\\\]|\\\\.)*)"|(\\S+)/g)].map((m) => m[1] ?? m[2]);
  const link = shellLinkFromArgv(argv);
  out.link = link;
  if (link?.kind !== 'app') throw new Error('the launcher does not open the app: ' + exec);
  await windowsOf.open(link.link.id);
  const [w] = BrowserWindow.getAllWindows();
  const contents = w.webContents;
  const consoleLines = [];
  contents.on('console-message', (event) => { consoleLines.push(String(event.message ?? '').slice(0, 300)); });
  for (let i = 0; i < 100; i++) {
    if (await contents.executeJavaScript("!!document.querySelector('[data-mail-page]')").catch(() => false)) break;
    await wait(100);
  }
  out.window = await contents.executeJavaScript(\`({
    path: location.pathname,
    page: document.querySelector('[data-mail-page]')?.textContent ?? null,
    layouts: [...document.querySelectorAll('[data-timon-layout]')].map((e) => e.getAttribute('data-timon-layout')),
    mainOnly: document.querySelectorAll('[data-main-window-only]').length,
    titleBar: document.querySelector('[data-timon-layout="app-frame"]')?.textContent?.includes('Timon Mail') ?? false,
    shell: !!document.getElementById('timon-shell'),
    text: document.body.innerText.slice(0, 300),
  })\`);
  out.console = consoleLines.slice(0, 10);
  out.windowTitle = w.getTitle();
  // The dialog's "Uninstall": the launchers first, then the record.
  out.uninstall = await handlers.uninstall(null, { id: record.id });
  const removed = await ui('/api/ui/standalone-apps/' + record.id, { method: 'DELETE' });
  out.deleted = removed.status;
  await wait(300);
  out.windowsAfter = BrowserWindow.getAllWindows().filter((x) => !x.isDestroyed()).length;
  console.log('STANDALONE_E2E ' + JSON.stringify(out));
  app.exit(0);
}).catch(fail);
`;

test('Timon Mail installed as an app: its launcher opens /mail alone, and uninstalling leaves the folders as they were', {
  skip: !SMOKE_ON, timeout: 120_000,
}, async () => {
  const root = mkdtempSync(join(tmpdir(), 'timon-standalone-e2e-'));
  const daemonHome = join(root, 'daemon');
  const data = join(root, 'data');
  const state = join(root, 'state');
  const build = join(root, 'build');
  for (const dir of [daemonHome, data, state, build]) mkdirSync(dir, { recursive: true });
  // A data folder as a person has one: other programs' launchers and icons the install must not touch.
  mkdirSync(join(data, 'applications'), { recursive: true });
  writeFileSync(join(data, 'applications', 'other.desktop'), '[Desktop Entry]\nType=Application\nName=Other\nExec=other\n');
  writeFileSync(join(data, 'applications', 'mimeapps.list'), '[Default Applications]\nx-scheme-handler/mailto=other.desktop\n');
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
    mkdirSync(join(data, 'icons', 'hicolor', `${size}x${size}`, 'apps'), { recursive: true });
  }
  writeFileSync(join(data, 'icons', 'hicolor', '256x256', 'apps', 'other.png'), 'not ours');

  // 1. The daemon, as in its own route tests: real auth, a person signed in.
  const previousHome = process.env.TIMON_HOME;
  process.env.TIMON_HOME = daemonHome;
  process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
  const orchestrator = (path: string) => new URL(`../../orchestrator/${path}`, import.meta.url).href;
  await import(orchestrator('tests/helpers/paid-license.ts'));
  const express = createRequire(join(REPO, 'orchestrator', 'package.json'))('express') as typeof import('express');
  const { createDaemonAuthMiddleware } = await import(orchestrator('src/plugins-bundled/http/auth.ts')) as typeof import('../../orchestrator/src/plugins-bundled/http/auth.js');
  const { registerRoutes: registerUserRoutes } = await import(orchestrator('src/plugins-bundled/users/routes.ts')) as typeof import('../../orchestrator/src/plugins-bundled/users/routes.js');
  const { registerStandaloneAppRoutes } = await import(orchestrator('src/standalone-apps/routes.ts')) as typeof import('../../orchestrator/src/standalone-apps/routes.js');
  const { StandaloneAppStore } = await import(orchestrator('src/standalone-apps/store.ts')) as typeof import('../../orchestrator/src/standalone-apps/store.js');
  const { SESSION_COOKIE } = await import(orchestrator('src/users/session.ts')) as typeof import('../../orchestrator/src/users/session.js');

  const pluginDir = join(root, 'plugins', 'timon-mail');
  mkdirSync(pluginDir, { recursive: true });
  writeFileSync(join(pluginDir, 'app-icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#2563eb"/></svg>');
  // Timon Mail's manifest, as its `standalone` branch declares it.
  const timonMail = {
    id: 'timon-mail', dir: pluginDir, state: 'active',
    manifest: {
      kind: ['page', 'island', 'widget'], route: '/mail', label: 'Mail',
      standalone: { enabled: true, route: '', defaultName: 'Timon Mail', icon: 'app-icon.svg', minSize: { width: 420, height: 480 }, permissions: ['notifications', 'badge'] },
    },
  } as const;
  const storeFile = join(daemonHome, 'standalone-apps.json');
  const daemon = express();
  daemon.use(createDaemonAuthMiddleware({ token: 'e2e-daemon-token', required: true }));
  daemon.use(express.json({ limit: '2mb' }));
  registerUserRoutes(daemon, { setupPolicy: 'free' });
  registerStandaloneAppRoutes(daemon, { store: new StandaloneAppStore(storeFile), plugins: () => [timonMail as never] });
  const daemonServer = daemon.listen(0, '127.0.0.1');
  await once(daemonServer, 'listening');
  const daemonBase = `http://127.0.0.1:${(daemonServer.address() as AddressInfo).port}`;

  // 2. The interface: the proxy of the standalone apps routes, and the window's page.
  const esbuild = createRequire(join(REPO, 'app', 'package.json'))('esbuild') as typeof import('esbuild');
  const bundle = await esbuild.build({
    stdin: { contents: PAGE_ENTRY, loader: 'tsx', resolveDir: join(REPO, 'app', 'src'), sourcefile: 'standalone-e2e-entry.tsx' },
    bundle: true, format: 'esm', write: false, jsx: 'automatic', tsconfig: join(REPO, 'app', 'tsconfig.json'),
    // Next inlines `process.env.*` at build time; the bundle gets the same empty environment.
    define: { 'process.env.NODE_ENV': '"production"' }, banner: { js: 'globalThis.process ??= { env: {} };' }, logLevel: 'silent',
  });
  const pageScript = bundle.outputFiles[0]!.text;
  const body = async (req: IncomingMessage): Promise<Buffer> => { const parts: Buffer[] = []; for await (const part of req) parts.push(part as Buffer); return Buffer.concat(parts); };
  const ui = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    try {
      if (url.pathname.startsWith('/api/ui/standalone-apps')) {
        // `proxyJson`: the session cookie relayed, never a token.
        const relayed = await fetch(`${daemonBase}${url.pathname.replace('/api/ui/', '/api/')}`, {
          method: req.method, headers: { cookie: req.headers.cookie ?? '', 'content-type': 'application/json' },
          ...(req.method === 'GET' || req.method === 'HEAD' || req.method === 'DELETE' ? {} : { body: await body(req) }),
        });
        res.writeHead(relayed.status, { 'content-type': 'application/json' }).end(Buffer.from(await relayed.arrayBuffer()));
        return;
      }
      if (url.pathname === '/standalone-e2e.js') { res.writeHead(200, { 'content-type': 'text/javascript' }).end(pageScript); return; }
      if (url.pathname.startsWith('/standalone/')) {
        res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/standalone-e2e.js"></script>');
        return;
      }
      res.writeHead(404).end();
    } catch (error) {
      res.writeHead(502).end(String(error));
    }
  });
  ui.listen(0, '127.0.0.1');
  await once(ui, 'listening');
  const origin = `http://127.0.0.1:${(ui.address() as AddressInfo).port}`;

  try {
    const setup = await fetch(`${daemonBase}/api/auth/setup`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'person@example.com', name: 'Person', password: 'person-secret' }),
    });
    assert.equal(setup.status, 201);
    const cookie = setup.headers.getSetCookie().map((line) => new RegExp(`^${SESSION_COOKIE}=([^;]+)`).exec(line)?.[1]).find(Boolean);
    assert.ok(cookie, 'a session for the person');

    for (const name of closure('standalone-windows.ts', 'app-install-electron.ts', 'standalone-install-ipc.ts', 'standalone-link.ts')) {
      const output = ts.transpileModule(readFileSync(join(SRC, name), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText;
      await writeFile(join(build, name.replace(/\.ts$/, '.js')), output);
    }
    const preload = ts.transpileModule(readFileSync(join(SRC, 'standalone-preload.cts'), 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    await writeFile(join(build, 'standalone-preload.cjs'), preload);
    await writeFile(join(build, 'package.json'), '{"type":"module"}');
    await symlink(join(SRC, '..', 'node_modules'), join(build, 'node_modules'), 'dir');
    await writeFile(join(build, 'smoke.js'), SMOKE);
    const chromium = join(root, 'chromium');
    await mkdir(chromium);

    // The store and the account live in the daemon's database: only its own files are compared there.
    const daemonSkip = (rel: string) => /^timon\.db/.test(rel) || rel.startsWith('logs') || rel.startsWith('tmp');
    const before = { data: listing(data), state: listing(state), daemon: listing(daemonHome, daemonSkip) };

    const result = await promisify(execFile)(smokeElectron(), smokeArgs(join(build, 'smoke.js')), {
      env: smokeEnv({
        ...process.env, ELECTRON_RUN_AS_NODE: '', TIMON_HOME: join(root, 'shell-home'), XDG_DATA_HOME: data,
        SMOKE_ORIGIN: origin, SMOKE_STATE: state, SMOKE_BUILD: build, SMOKE_CHROMIUM: chromium,
        SMOKE_COOKIE: SESSION_COOKIE, SMOKE_SESSION: cookie,
      }),
      timeout: 110_000, maxBuffer: 4 * 1024 * 1024,
    }).catch((error) => { throw new Error(`standalone e2e smoke failed (${error.code ?? error.signal}): ${error.stdout}\n${error.stderr}`); });
    const line = /STANDALONE_E2E (.*)/.exec(result.stdout)?.[1];
    assert.ok(line, result.stdout + result.stderr);
    const out = JSON.parse(line) as {
      created: { status: number; id: string; name: string; link: string };
      install: { status: string; iconSource?: string };
      entryName: string;
      link: { kind: string; link: { id: string; window: boolean } };
      window: { path: string; page: string | null; layouts: string[]; mainOnly: number; titleBar: boolean; shell: boolean };
      windowTitle: string;
      uninstall: { status: string; removed: number; kept: number };
      deleted: number;
      windowsAfter: number;
    };
    const id = out.created.id;
    assert.equal(out.created.status, 201);
    assert.match(id, /^app_[a-z0-9]{16}$/);
    assert.equal(out.created.name, 'Timon Mail', 'the plugin\'s default name');
    assert.equal(out.created.link, `timon://app/${id}`);
    assert.deepEqual(out.install, { status: 'installed', iconSource: 'logo' }, 'the launcher wears the plugin\'s icon');
    assert.equal(out.entryName, 'Timon Mail');
    assert.deepEqual(out.link, { kind: 'app', link: { id, window: true } }, 'the launcher\'s command line resolves to the app\'s own window');
    assert.equal(out.window.path, `/standalone/${id}`);
    assert.equal(out.window.page, 'Timon Mail inbox', `Timon Mail's page at /mail, in the window: ${line}`);
    assert.deepEqual(out.window.layouts, ['app-frame'], 'the app frame alone: no Timon layout');
    assert.equal(out.window.mainOnly, 0, 'none of the main window\'s surfaces');
    assert.equal(out.window.titleBar, true, 'the title bar names the app');
    assert.equal(out.uninstall.status, 'uninstalled');
    assert.ok(out.uninstall.removed > 0 && out.uninstall.kept === 0, JSON.stringify(out.uninstall));
    assert.equal(out.deleted, 204);
    assert.equal(out.windowsAfter, 0, 'the app\'s window closed with it');

    // What the install wrote is gone; nothing else moved.
    assert.deepEqual(changes(before.data, listing(data)), [], 'the XDG data folder is as it was');
    assert.deepEqual(changes(before.state, listing(state)).filter((c) => !/^left standalone-(launchers|windows|grants)\.json$/.test(c)), []);
    for (const file of ['standalone-launchers.json', 'standalone-windows.json', 'standalone-grants.json']) {
      let text = '';
      try { text = readFileSync(join(state, file), 'utf8'); } catch { continue; }
      assert.ok(!text.includes(id), `${file} forgets the app`);
    }
    const daemonChanges = changes(before.daemon, listing(daemonHome, daemonSkip));
    assert.deepEqual(daemonChanges.filter((c) => c !== 'left standalone-apps.json'), [], 'the daemon\'s home holds nothing more');
    const stored = JSON.parse(readFileSync(storeFile, 'utf8')) as { apps: unknown[] };
    assert.deepEqual(stored.apps, [], 'the daemon keeps no record of the app');
  } finally {
    ui.close();
    daemonServer.close();
    if (previousHome === undefined) delete process.env.TIMON_HOME; else process.env.TIMON_HOME = previousHome;
    await rm(root, { recursive: true, force: true });
  }
});
