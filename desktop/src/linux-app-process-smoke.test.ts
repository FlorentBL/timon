/**
 * A standalone app's Linux process in a real Electron, headless, against a
 * small local server standing in for the interface: started as Timon starts
 * it (`--timon-app=<id>`, the handoff on stdin), it makes its window under the
 * app's class in a process of its own, with the person's session; a second
 * start hands an email link over and leaves; a quit handoff ends it. What a
 * dock does with the window is not seen here (no screen): A-TESTER-MULTI-OS.md.
 * Opt-in, like every Electron smoke.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { smokeArgs, smokeElectron, smokeEnv } from './electron-binary.fixture.js';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const ID = 'app_0123456789abcdef';

/** The entry and every local module it reaches, transpiled as they are. */
function closure(entries: string[]): string[] {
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

const ENTRY = `
import { app } from 'electron';
import { appendFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { linuxAppFromArgv } from './linux-app-launch.js';
import { runLinuxAppProcess } from './linux-app-process.js';
const fail = (e) => { writeSync(2, (e && e.stack || String(e)) + '\\n'); app.exit(1); };
process.on('uncaughtException', fail); process.on('unhandledRejection', fail);
app.on('browser-window-created', () => {
  appendFileSync(join(process.env.TIMON_HOME, 'windows.jsonl'), JSON.stringify({ name: app.getName(), desktop: process.env.CHROME_DESKTOP, pid: process.pid }) + '\\n');
});
const id = linuxAppFromArgv(process.argv);
if (id) runLinuxAppProcess(id); else app.exit(3);
`;

const APPS = {
  apps: [{ id: ID, pluginId: 'timon-mail', name: 'Smoke Mail', logo: null, updatedAt: 1797062400000, available: true }],
  eligible: [{ pluginId: 'timon-mail', pagePath: '/mail', permissions: ['badge'], minSize: null }],
};

/** Chromium's lock is a symbolic link to `<host>-<pid>`, which `existsSync` would follow. */
function hasLink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink(); } catch { return false; }
}

function waitFor(check: () => boolean, ms: number, what: string): Promise<void> {
  const deadline = Date.now() + ms;
  return new Promise((done, reject) => {
    const tick = (): void => {
      if (check()) { done(); return; }
      if (Date.now() > deadline) { reject(new Error(`timed out waiting for ${what}`)); return; }
      setTimeout(tick, 100);
    };
    tick();
  });
}

test('a Linux app runs in its own process, under its class, with the person\'s session', {
  skip: process.env.TIMON_ELECTRON_SMOKE !== '1' || process.platform !== 'linux', timeout: 90_000,
}, async () => {
  const home = await mkdtemp(join(tmpdir(), 'timon-linux-app-smoke-'));
  const requests: Array<{ url: string; cookie: string }> = [];
  const server = createServer((req, res) => {
    requests.push({ url: req.url ?? '', cookie: req.headers.cookie ?? '' });
    const path = new URL(req.url ?? '/', 'http://x').pathname;
    if (path === '/api/ui/standalone-apps') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(APPS));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Inbox</title><p>app</p>');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const children: ChildProcess[] = [];
  const output: string[] = [];
  try {
    // The shell's layout: its modules reach `../scripts` and `../../app/src/locales`.
    const dist = join(home, 'repo', 'desktop', 'dist');
    await mkdir(dist, { recursive: true });
    for (const name of closure(['linux-app-process.ts', 'linux-app-launch.ts'])) {
      const text = ts.transpileModule(readFileSync(join(SRC, name), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText;
      await writeFile(join(dist, name.replace(/\.ts$/, '.js')), text);
    }
    const preload = ts.transpileModule(readFileSync(join(SRC, 'standalone-preload.cts'), 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    await writeFile(join(dist, 'standalone-preload.cjs'), preload);
    await writeFile(join(dist, 'package.json'), '{"type":"module"}');
    await symlink(join(SRC, '..', 'scripts'), join(home, 'repo', 'desktop', 'scripts'), 'dir');
    await symlink(join(SRC, '..', 'node_modules'), join(home, 'repo', 'desktop', 'node_modules'), 'dir');
    await symlink(join(SRC, '..', '..', 'app'), join(home, 'repo', 'app'), 'dir');
    await writeFile(join(dist, 'entry.js'), ENTRY);
    // What Timon remembered while the window lived in its own process.
    await writeFile(join(home, 'standalone-grants.json'), JSON.stringify({ [ID]: { notifications: 'granted' } }));

    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const open = { v: 1, origin, locale: 'en', cookies: [{ name: 'timon_session', value: 'tok123', path: '/', secure: false, httpOnly: true, sameSite: 'lax' }] };
    const start = (handoff: unknown): ChildProcess => {
      const child = spawn(smokeElectron(), [...smokeArgs(join(dist, 'entry.js')), `--timon-app=${ID}`], {
        // Chromium's single-instance socket lives in TMPDIR, under a 108-byte path limit a test's own folder may pass.
        env: smokeEnv({ ...process.env, ELECTRON_RUN_AS_NODE: '', TIMON_HOME: home, ...(tmpdir().length > 60 ? { TMPDIR: '/tmp' } : {}) }),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk.toString()));
      child.stdin?.end(JSON.stringify(handoff));
      children.push(child);
      return child;
    };
    const exited = (child: ChildProcess): Promise<number | null> => new Promise((done) => {
      if (child.exitCode !== null) done(child.exitCode);
      else child.once('exit', (code) => done(code));
    });

    const first = start(open);
    const page = `/standalone/${ID}`;
    await waitFor(() => requests.some((r) => r.url.startsWith(page) && r.cookie.includes('timon_session=tok123')), 30_000, 'the app page with the session')
      .catch((error: Error) => { throw new Error(`${error.message}\n${output.join('')}`); });

    const windows = readFileSync(join(home, 'windows.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { name: string; desktop: string; pid: number });
    assert.ok(windows.length >= 1);
    for (const w of windows) {
      assert.equal(w.name, `timon-app-${ID}`, 'X11 WM_CLASS comes from this name');
      assert.equal(w.desktop, `timon-app-${ID}.desktop`, 'Wayland app_id comes from CHROME_DESKTOP');
      assert.equal(w.pid, first.pid, 'the window belongs to the app\'s own process');
    }
    assert.notEqual(first.pid, process.pid);
    const profile = join(home, 'desktop-profile', 'app-profiles', ID);
    assert.ok(hasLink(join(profile, 'SingletonLock')), 'the app holds its own lock');
    assert.ok(existsSync(join(profile, 'standalone-grants.json')), 'what the person answered followed the app');

    // A second start (its launcher again, an email link): the running process gets it, this one leaves.
    const second = start({ ...open, mailto: 'mailto:ada@example.org?subject=Hi' });
    assert.equal(await exited(second), 0);
    await waitFor(() => requests.some((r) => r.url.startsWith(`${page}?mailto=`)), 15_000, 'the email link in the running window');
    assert.equal(first.exitCode, null, 'the first process still runs');

    const reread = start({ v: 1, reread: true });
    assert.equal(await exited(reread), 0);
    assert.equal(first.exitCode, null, 'a rename does not end the app');

    // An uninstall: the app is asked to quit.
    const quit = start({ v: 1, quit: true });
    assert.equal(await exited(quit), 0);
    await Promise.race([exited(first), new Promise((_, reject) => setTimeout(() => reject(new Error('the app did not quit')), 15_000))]);
    assert.equal(hasLink(join(profile, 'SingletonLock')), false, 'its lock is free');
  } finally {
    for (const child of children) if (child.exitCode === null && child.pid) child.kill('SIGKILL');
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});
