import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as protocol from './native-browser-protocol.js';

// A download belongs to the lane whose tab started it: another mission lane must neither see, read, cancel nor delete it.
const nodeRequire = createRequire(import.meta.url);
const source = readFileSync(new URL('./native-browser.ts', import.meta.url), 'utf8')
  .replaceAll('import.meta.url', JSON.stringify(new URL('./native-browser.ts', import.meta.url).href));
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const M = '33333333-3333-4333-8333-333333333333';

function laneOf(id: string) {
  const contents = { getURL: () => 'https://example.com/', getTitle: () => id, isDestroyed: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false } };
  const tab = { id: 'tab', view: { webContents: contents }, crashWaiters: new Set(), crash: null, crashes: [] };
  return { id, dialogs: new Map(), tabs: new Map([['tab', tab]]), activeTabId: 'tab', viewport: { width: 640, height: 480, mobile: false },
    fileChooser: null, permissions: new Map(), contextMenu: null, audioMuted: true, lastActivity: Date.now(), stopping: false };
}

function fixture() {
  const exports: Record<string, any> = {};
  runInNewContext(compiled, {
    exports, console, Buffer, URL, setTimeout, clearTimeout,
    require: (name: string) => name === 'electron' ? { ipcMain: new EventEmitter() }
      : name === './native-browser-protocol.js' ? protocol : nodeRequire(name),
  });
  const engine = new exports.NativeBrowserEngine('/unused');
  const directory = mkdtempSync(join(tmpdir(), 'timon-downloads-test-'));
  mkdirSync(join(directory, 'timon-downloads'));
  const main = laneOf('main');
  const profile = { id: 'profile-a', directory, main, lanes: new Map([['mission-a', laneOf('mission-a')], ['mission-b', laneOf('mission-b')]]),
    downloads: new Map(), annotation: null, annotationPicks: [], annotationCapturing: 0, stopping: false };
  engine.profiles.set(profile.id, profile);
  const add = (id: string, laneId: string, content: string) => {
    writeFileSync(join(directory, 'timon-downloads', id), content);
    profile.downloads.set(id, { id, laneId, name: `${laneId}.txt`, mimeType: 'text/plain', size: content.length,
      receivedBytes: content.length, state: 'completed', url: 'https://example.com/f', createdAt: '' });
  };
  const command = (laneId: string, action: string, body: Record<string, unknown> = {}) =>
    engine.command({ profileId: profile.id, laneId: laneId === 'main' ? undefined : laneId, action, ...body });
  const close = async () => { engine.queues.clear(); engine.profiles.clear(); await engine.close(); rmSync(directory, { recursive: true, force: true }); };
  return { engine, profile, directory, add, command, close };
}

const notFound = (error: unknown) => error instanceof protocol.BrowserCommandError && error.statusCode === 404;

test('a mission lane lists only its own downloads; the main lane lists all', async () => {
  const f = fixture();
  try {
    f.add(A, 'mission-a', 'from a'); f.add(B, 'mission-b', 'from b'); f.add(M, 'main', 'from the panel');
    // Spread into this realm's array: the engine runs in a vm context, whose arrays never deep-equal ours.
    const ids = async (lane: string) => [...((await f.command(lane, 'status')) as { downloads: { id: string }[] }).downloads.map(({ id }) => id)].sort();
    assert.deepEqual(await ids('mission-a'), [A]);
    assert.deepEqual(await ids('mission-b'), [B]);
    assert.deepEqual(await ids('main'), [A, B, M].sort());
  } finally { await f.close(); }
});

test('a mission lane cannot read, cancel or delete another lane\'s download, and cannot tell it exists', async () => {
  const f = fixture();
  try {
    f.add(A, 'mission-a', 'secret of a');
    for (const action of ['downloadRead', 'downloadCancel', 'downloadDelete']) {
      await assert.rejects(f.command('mission-b', action, { downloadId: A, offset: 0 }), notFound, action);
    }
    assert.ok(f.profile.downloads.has(A), 'the refused delete left the entry');
    assert.ok(existsSync(join(f.directory, 'timon-downloads', A)), 'the refused delete left the file');
    const own = await f.command('mission-a', 'downloadRead', { downloadId: A, offset: 0 }) as { data: string };
    assert.equal(Buffer.from(own.data, 'base64').toString(), 'secret of a');
  } finally { await f.close(); }
});

test('the main lane reads and deletes the download of any lane', async () => {
  const f = fixture();
  try {
    f.add(A, 'mission-a', 'from a');
    const read = await f.command('main', 'downloadRead', { downloadId: A, offset: 0 }) as { data: string };
    assert.equal(Buffer.from(read.data, 'base64').toString(), 'from a');
    await f.command('main', 'downloadDelete', { downloadId: A });
    assert.equal(f.profile.downloads.has(A), false);
  } finally { await f.close(); }
});

test('a started download records the lane of the tab that started it', async () => {
  const f = fixture();
  try {
    const item = Object.assign(new EventEmitter(), {
      getTotalBytes: () => 4, getReceivedBytes: () => 0, setSavePath: (_path: string) => {}, cancel: () => {},
      getFilename: () => 'report.txt', getMimeType: () => 'text/plain', getURL: () => 'https://example.com/report',
    });
    f.engine.registerDownload(f.profile, 'mission-b', item);
    const [download] = [...f.profile.downloads.values()];
    assert.equal(download!.laneId, 'mission-b');
    const own = await f.command('mission-b', 'status') as { downloads: unknown[] };
    const other = await f.command('mission-a', 'status') as { downloads: unknown[] };
    assert.equal(own.downloads.length, 1);
    assert.equal(other.downloads.length, 0);
  } finally { await f.close(); }
});

test('a download list saved before lanes existed belongs to the main lane', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.directory, 'timon-downloads', A), 'old');
    writeFileSync(join(f.directory, 'timon-downloads.json'), JSON.stringify([{ id: A, name: 'old.txt', mimeType: 'text/plain', state: 'completed', url: '', createdAt: '' }]));
    f.engine.restoreDownloads(f.profile);
    assert.equal(f.profile.downloads.get(A)!.laneId, 'main');
    const status = await f.command('mission-a', 'status') as { downloads: unknown[] };
    assert.equal(status.downloads.length, 0);
  } finally { await f.close(); }
});

test('closing a mission lane removes its downloads and files and keeps the other lanes\' ones', async () => {
  const f = fixture();
  try {
    // The real teardown needs Electron views; this test is about what happens to the downloads.
    f.engine.destroyLane = () => {};
    f.add(A, 'mission-a', 'from a'); f.add(B, 'mission-b', 'from b'); f.add(M, 'main', 'from the panel');
    let cancelled = false;
    f.profile.downloads.get(A).item = { cancel: () => { cancelled = true; } };
    await f.command('mission-a', 'laneClose');
    assert.equal(f.profile.downloads.has(A), false);
    assert.equal(existsSync(join(f.directory, 'timon-downloads', A)), false, 'the file went with the lane');
    assert.ok(cancelled, 'a download still running was cancelled');
    assert.ok(f.profile.downloads.has(B) && existsSync(join(f.directory, 'timon-downloads', B)), 'another mission lane keeps its download');
    assert.ok(f.profile.downloads.has(M) && existsSync(join(f.directory, 'timon-downloads', M)), 'the panel keeps its download');
    const saved = JSON.parse(readFileSync(join(f.directory, 'timon-downloads.json'), 'utf8')) as { id: string }[];
    assert.deepEqual(saved.map(({ id }) => id).sort(), [B, M].sort());
  } finally { await f.close(); }
});
