/**
 * A folder picked in the app's folder browser, read for one file source of
 * the agent import (plugins/agent-import, `src/folder.ts` and `POST
 * folder/stage`, built `lib/index.js`): only the source's files, no link
 * followed, the reader's ceilings, recognised and passed-over files listed;
 * then the route, a person only, staging what it recognised like a zip.
 */
import { createTestAccount, grantTestPermissions } from '../../tests/helpers/accounts.js';
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import express from 'express';
import { Context } from '@deepseek-ai/cordis';
import { createPluginContext, daemonHost } from './context.js';
import { readManifest } from './manifest.js';
import { createHttpPlugin } from '../kernel/http-service.js';
import { createBodyParser } from '../kernel/body-parser.js';
import { dbApi } from '../db.js';
import { mountOfficialProviders } from '../../tests/helpers/official-providers.js';

await mountOfficialProviders();

type Adapter = { id: string; accepts: string[] };
type Listing = { recognised: string[]; passedOver: Array<{ path: string; reason: string }>; more: number };
const pkg = (await import('../../../plugins/agent-import/package.json', { with: { type: 'json' } })).default as { timon: unknown };
const lib = await import('../../../plugins/agent-import/lib/index.js') as unknown as {
  apply(ctx: unknown): void;
  markdownAgentsSource: Adapter;
  yamlAgentsSource: Adapter;
  FOLDER_LIST_MAX: number;
  readAgentFolder(root: string, adapter: Adapter, limits?: Record<string, number>): Promise<{ zip: Uint8Array | null; folder: Listing }>;
};

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0).reverse()) await stop(); });

const agentFile = (name: string): string => `---\nname: ${name}\ndescription: Helps with ${name}.\n---\nDo the work.\n`;

/** A fresh folder holding `files` (relative POSIX path → text). */
function folder(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'agent-import-folder-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    const abs = join(root, ...path.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text);
  }
  return root;
}

/** The entry names of a zip, read from its central directory. */
function entries(zip: Uint8Array | null): string[] {
  if (!zip) return [];
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const names: string[] = [];
  for (let at = 0; at + 46 <= zip.length; at++) {
    if (view.getUint32(at, true) !== 0x02014b50) continue;
    const length = view.getUint16(at + 28, true);
    names.push(new TextDecoder().decode(zip.subarray(at + 46, at + 46 + length)));
  }
  return names.sort();
}

/* ── The folder reader ──────────────────────────────────────────────────── */

test('Markdown: the agent files are recognised and zipped as they are; the rest is listed with why', async () => {
  const root = folder({
    '.tool/agents/reviewer.md': agentFile('reviewer'),
    '.tool/agents/writer.md': agentFile('writer'),
    'README.md': '# A project\n',
    'skills/notes/SKILL.md': agentFile('notes'),
    '.env': 'TOKEN=never-read',
    'src/main.ts': 'export {};\n',
  });
  const { zip, folder: listing } = await lib.readAgentFolder(root, lib.markdownAgentsSource);
  assert.deepEqual(listing.recognised, ['.tool/agents/reviewer.md', '.tool/agents/writer.md']);
  assert.deepEqual(listing.passedOver, [
    { path: '.env', reason: 'blocked' },
    { path: 'README.md', reason: 'not-agent-file' },
    { path: 'skills/notes/SKILL.md', reason: 'skill-file' },
  ]);
  assert.equal(listing.more, 0);
  assert.deepEqual(entries(zip), ['.tool/agents/reviewer.md', '.tool/agents/writer.md']);
});

test('YAML: an agents file and the tasks beside it are recognised; a tasks file alone is passed over', async () => {
  const root = folder({
    'config/agents.yaml': 'researcher:\n  role: Researcher\n',
    'config/tasks.yaml': 'find:\n  agent: researcher\n',
    'old/tasks.yml': 'x:\n  agent: nobody\n',
    'README.md': '# not read by this source\n',
  });
  const { zip, folder: listing } = await lib.readAgentFolder(root, lib.yamlAgentsSource);
  assert.deepEqual(listing.recognised.sort(), ['config/agents.yaml', 'config/tasks.yaml']);
  assert.deepEqual(listing.passedOver, [{ path: 'old/tasks.yml', reason: 'no-agents-file' }]);
  assert.deepEqual(entries(zip), ['config/agents.yaml', 'config/tasks.yaml']);
});

test('nothing recognised: no zip, and the listing says what was passed over', async () => {
  const root = folder({ 'docs/guide.md': '# Guide\n', 'notes.md': '---\ntitle: no agent\n---\n' });
  const { zip, folder: listing } = await lib.readAgentFolder(root, lib.markdownAgentsSource);
  assert.equal(zip, null);
  assert.deepEqual(listing.recognised, []);
  assert.deepEqual(listing.passedOver.map((p) => p.reason), ['not-agent-file', 'not-agent-file']);
});

test('a link inside the folder is never followed, even to agent files outside it', async () => {
  const outside = folder({ 'agents/secret-agent.md': agentFile('secret-agent'), 'agents/x.md': agentFile('x') });
  const root = folder({ 'agents/inside.md': agentFile('inside') });
  // A junction needs no privilege on Windows; elsewhere the type is ignored and a symbolic link is made.
  symlinkSync(join(outside, 'agents'), join(root, 'elsewhere'), 'junction');
  const { zip, folder: listing } = await lib.readAgentFolder(root, lib.markdownAgentsSource);
  assert.deepEqual(listing.recognised, ['agents/inside.md']);
  assert.deepEqual(listing.passedOver, [{ path: 'elsewhere', reason: 'link' }]);
  assert.deepEqual(entries(zip), ['agents/inside.md']);
});

test('the reader\'s ceilings hold: depth and count refuse the folder, a file too large is passed over', async () => {
  const deep = folder({ 'a/b/c/agent.md': agentFile('deep') });
  await assert.rejects(lib.readAgentFolder(deep, lib.markdownAgentsSource, { maxDepth: 2 }), (err: Error) => err.name === 'ReaderError' && /deeper/.test(err.message));
  const many = folder({ 'one.md': agentFile('one'), 'two.md': agentFile('two') });
  await assert.rejects(lib.readAgentFolder(many, lib.markdownAgentsSource, { maxFiles: 1 }), (err: Error) => err.name === 'ReaderError' && /more than 1/.test(err.message));
  const { folder: listing } = await lib.readAgentFolder(many, lib.markdownAgentsSource, { maxFileBytes: 10 });
  assert.deepEqual(listing.passedOver.map((p) => p.reason), ['too-large', 'too-large']);
});

test('the listing is capped, and says how many entries it left out', async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < lib.FOLDER_LIST_MAX + 5; i++) files[`notes/n${String(i).padStart(3, '0')}.md`] = '# note\n';
  const { folder: listing } = await lib.readAgentFolder(folder(files), lib.markdownAgentsSource);
  assert.equal(listing.passedOver.length, lib.FOLDER_LIST_MAX);
  assert.equal(listing.more, 5);
});

/* ── The route ──────────────────────────────────────────────────────────── */

async function loaded(): Promise<string> {
  const root = new Context();
  const app = express();
  // What the daemon's auth middleware sets: a session, a mission token, or the daemon token.
  app.use((req, _res, next) => {
    const user = dbApi.getUserById(String(req.headers['x-test-user'] ?? ''));
    if (user) {
      req.auth = req.headers['x-test-mission'] === '1'
        ? { kind: 'api-token', user, isSuperadmin: false, actorId: 'agent', missionId: 'mission-1', permissions: ['*'] }
        : req.headers['x-test-service'] === '1'
          ? { kind: 'daemon-token', user, isSuperadmin: true }
          : { kind: 'session', user, isSuperadmin: user.is_superadmin };
    }
    next();
  });
  app.use(createBodyParser());
  await root.plugin(createHttpPlugin(app));
  let inner!: Context;
  await root.plugin({ name: 'holder', apply(ctx: Context) { inner = ctx; } });
  const manifest = readManifest(pkg);
  assert.ok(manifest.ok, manifest.ok ? '' : manifest.message);
  lib.apply(createPluginContext(inner, { manifest: manifest.manifest, version: '0.1.0' }, daemonHost(root)));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  cleanup.push(async () => {
    await new Promise((resolve) => server.close(resolve));
    await root.fiber.dispose();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plugins/agent-import`;
}

function account(permissions: string[] = ['agents:manage']): string {
  const id = randomUUID();
  createTestAccount(dbApi, { id, email: `folder-${id}@example.test`, name: 'folder', passwordHash: 'unused', status: 'active' });
  grantTestPermissions(dbApi, id, ['plugin:agent-import', ...permissions]);
  return id;
}

/** Only a superadmin stages a folder of the daemon's disk. */
function superadmin(): string {
  const id = randomUUID();
  createTestAccount(dbApi, { id, email: `folder-${id}@example.test`, name: 'folder', passwordHash: 'unused', status: 'active', isSuperadmin: true });
  grantTestPermissions(dbApi, id, ['plugin:agent-import', 'agents:manage']);
  return id;
}

async function post(base: string, route: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${base}/${route}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) as Record<string, unknown> : {} };
}

test('folder/stage: anonymous 401, without agents:manage 403, a mission token or the daemon token 403', async () => {
  const base = await loaded();
  const body = { source: 'markdown-agents', path: folder({ 'a.md': agentFile('a') }) };
  assert.equal((await post(base, 'folder/stage', {}, body)).status, 401);
  assert.equal((await post(base, 'folder/stage', { 'x-test-user': account(['agents:read']) }, body)).status, 403);
  const mission = await post(base, 'folder/stage', { 'x-test-user': account(), 'x-test-mission': '1' }, body);
  assert.equal(mission.status, 403);
  assert.match(String(mission.body.error), /signed-in person/);
  assert.equal((await post(base, 'folder/stage', { 'x-test-user': account(), 'x-test-service': '1' }, body)).status, 403);
});

test('folder/stage: a relative path, an unknown source or a missing folder is refused', async () => {
  const base = await loaded();
  const ada = { 'x-test-user': superadmin() };
  assert.equal((await post(base, 'folder/stage', ada, { source: 'markdown-agents', path: 'agents' })).status, 400);
  assert.equal((await post(base, 'folder/stage', ada, { source: 'openbot', path: tmpdir() })).status, 400);
  const missing = await post(base, 'folder/stage', ada, { source: 'markdown-agents', path: join(tmpdir(), `absent-${randomUUID()}`) });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'not_found');
});

test('folder/stage: what it recognises is staged, then previewed like a zip; nothing recognised stages nothing', async () => {
  const base = await loaded();
  const ada = { 'x-test-user': superadmin() };
  const root = folder({ '.tool/agents/reviewer.md': agentFile('reviewer'), 'README.md': '# A project\n' });
  const staged = await post(base, 'folder/stage', ada, { source: 'markdown-agents', path: root });
  assert.equal(staged.status, 201, JSON.stringify(staged.body));
  const { folder: listing, staged: archive } = staged.body as { folder: Listing; staged: { token: string } };
  assert.deepEqual(listing.recognised, ['.tool/agents/reviewer.md']);
  assert.deepEqual(listing.passedOver, [{ path: 'README.md', reason: 'not-agent-file' }]);
  const preview = await post(base, 'preview', ada, { token: archive.token });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  const agents = (preview.body.preview as { agents: Array<{ sourceRef: string }> }).agents;
  assert.deepEqual(agents.map((a) => a.sourceRef), ['markdown-agent:reviewer']);
  assert.equal((await post(base, 'discard', ada, { token: archive.token })).status, 200);

  const empty = await post(base, 'folder/stage', ada, { source: 'yaml-agents', path: root });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.staged, null);
  assert.deepEqual((empty.body.folder as Listing).recognised, []);
});

test('"Choose a folder" names the same event on both sides of the bridge', async () => {
  // The plugin asks, the app answers (app/src/components/agent-import-folder-picker.tsx): if one copy of the
  // name changed alone, the button would only say the app cannot open its folder browser, and nothing would fail.
  const contract = await import('../../../plugins/agent-import/src/contract.js') as { PICK_FOLDER_EVENT?: string; default?: { PICK_FOLDER_EVENT?: string } };
  const pluginName = contract.PICK_FOLDER_EVENT ?? contract.default?.PICK_FOLDER_EVENT;
  assert.equal(pluginName, 'timon:agent-import:pick-folder');
  const appSource = readFileSync(join(import.meta.dirname, '../../../app/src/components/agent-import-folder-picker.tsx'), 'utf8');
  assert.match(appSource, /export const PICK_FOLDER_EVENT = 'timon:agent-import:pick-folder';/);
  // The app answers only a request that carries `respond`, and cancels it so the plugin knows it was heard.
  assert.match(appSource, /typeof respond !== 'function'\) return;\s*event\.preventDefault\(\);/);
});

/* ── Adversarial pass ───────────────────────────────────────────────────── */

test('a hard link below the folder is passed over, even to an agent file outside it', async () => {
  const outside = folder({ 'private.md': agentFile('private') });
  const root = folder({ 'agents/inside.md': agentFile('inside') });
  linkSync(join(outside, 'private.md'), join(root, 'agents', 'linked.md'));
  const { zip, folder: listing } = await lib.readAgentFolder(root, lib.markdownAgentsSource);
  assert.deepEqual(listing.recognised, ['agents/inside.md']);
  assert.deepEqual(listing.passedOver, [{ path: 'agents/linked.md', reason: 'hard-link' }]);
  assert.deepEqual(entries(zip), ['agents/inside.md']);
});

test('a binary file named .md and an empty agents.yaml are no agents', async () => {
  const binary = folder({ 'agents/blob.md': '' });
  writeFileSync(join(binary, 'agents', 'blob.md'), new Uint8Array([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe, 0x00, 0x01]));
  const md = await lib.readAgentFolder(binary, lib.markdownAgentsSource);
  assert.equal(md.zip, null);
  assert.deepEqual(md.folder.passedOver, [{ path: 'agents/blob.md', reason: 'not-agent-file' }]);

  const base = await loaded();
  const ada = { 'x-test-user': superadmin() };
  const staged = await post(base, 'folder/stage', ada, { source: 'yaml-agents', path: folder({ 'agents.yaml': '' }) });
  assert.equal(staged.status, 201, JSON.stringify(staged.body));
  const preview = await post(base, 'preview', ada, { token: (staged.body.staged as { token: string }).token });
  assert.equal(preview.status, 422);
  assert.match(String(preview.body.error), /holds no agent with a role, a goal or a backstory/);
});

test('folder/stage: a file instead of a folder is refused like a missing one', async () => {
  const base = await loaded();
  const file = join(folder({ 'a.md': agentFile('a') }), 'a.md');
  const res = await post(base, 'folder/stage', { 'x-test-user': superadmin() }, { source: 'markdown-agents', path: file });
  assert.equal(res.status, 404);
  assert.equal(res.body.code, 'not_found');
});

test('folder/stage: the preview reads what was staged, whatever the folder becomes', async () => {
  const base = await loaded();
  const ada = { 'x-test-user': superadmin() };
  const root = folder({ 'agents/keeper.md': agentFile('keeper') });
  const staged = await post(base, 'folder/stage', ada, { source: 'markdown-agents', path: root });
  assert.equal(staged.status, 201, JSON.stringify(staged.body));
  const token = (staged.body.staged as { token: string }).token;
  // Rewritten, then gone: the staged copy is what the person saw listed.
  writeFileSync(join(root, 'agents', 'keeper.md'), agentFile('swapped'));
  writeFileSync(join(root, 'agents', 'added.md'), agentFile('added'));
  const preview = await post(base, 'preview', ada, { token });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.deepEqual((preview.body.preview as { agents: Array<{ sourceRef: string }> }).agents.map((a) => a.sourceRef), ['markdown-agent:keeper']);
  rmSync(root, { recursive: true, force: true });
  const again = await post(base, 'preview', ada, { token });
  assert.equal(again.status, 200, JSON.stringify(again.body));
});

test('folder/stage: another account can neither preview, apply nor discard a staged folder', async () => {
  const base = await loaded();
  const ada = { 'x-test-user': superadmin() };
  const bob = { 'x-test-user': account() };
  const staged = await post(base, 'folder/stage', ada, { source: 'markdown-agents', path: folder({ 'a.md': agentFile('a') }) });
  const token = (staged.body.staged as { token: string }).token;
  for (const route of ['preview', 'apply', 'discard']) {
    const res = await post(base, route, bob, { token });
    assert.equal(res.status, 404, `${route}: ${JSON.stringify(res.body)}`);
  }
  assert.equal((await post(base, 'preview', ada, { token })).status, 200, 'still there for its owner');
});

test('folder/stage: reading files of the disk is a superadmin\'s gesture, like file names in the folder browser', async () => {
  // GET /api/host/directories shows file names to a superadmin only (directory-routes.ts): they say more
  // than folder names. folder/stage gives more than names: every .md name below the folder, the names of
  // the secrets the deny list skipped, and the content of any agent-shaped file, wherever the person points it.
  const base = await loaded();
  const root = folder({ 'notes/agent.md': agentFile('someone-elses'), 'notes/diary.md': '# private\n', '.ssh/id_ed25519': 'key', 'prod.env': 'X=1' });
  const member = await post(base, 'folder/stage', { 'x-test-user': account() }, { source: 'markdown-agents', path: root });
  assert.equal(member.status, 403, `an account that is not a superadmin read: ${JSON.stringify(member.body.folder)}`);
  const id = randomUUID();
  createTestAccount(dbApi, { id, email: `root-${id}@example.test`, name: 'root', passwordHash: 'unused', status: 'active', isSuperadmin: true });
  grantTestPermissions(dbApi, id, ['plugin:agent-import', 'agents:manage']);
  assert.equal((await post(base, 'folder/stage', { 'x-test-user': id }, { source: 'markdown-agents', path: root })).status, 201);
});

test('an agent file with an upper-case extension is not silently invisible', async () => {
  // The source lowers the name before it tests `.md` (and `SKILL.md`), but its `wants` glob is
  // case-sensitive: `Reviewer.MD` never reaches it, and is not even listed as passed over.
  const root = folder({ 'agents/Reviewer.MD': agentFile('reviewer'), 'agents/writer.md': agentFile('writer') });
  const { folder: listing } = await lib.readAgentFolder(root, lib.markdownAgentsSource);
  const seen = [...listing.recognised, ...listing.passedOver.map((p) => p.path)];
  assert.ok(seen.includes('agents/Reviewer.MD'), JSON.stringify(listing));
});
