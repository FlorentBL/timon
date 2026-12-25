/**
 * `subagent_run` with `tools: "read"`: the folder a caller may hand over, the
 * launch held to reading it, and what stays refused.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import express, { type Request } from 'express';
import { createTestAccount } from '../../../tests/helpers/accounts.js';
// A second account needs a paid seat.
import '../../../tests/helpers/paid-license.js';
import { mountOfficialProviders, stubCliBinaries } from '../../../tests/helpers/official-providers.js';
import { db, dbApi } from '../../db.js';
import { getHost } from '../../host/index.js';
import { agentConfig, agentDir, TIMON_HOME } from '../../paths.js';
import { issueMissionApiToken } from '../../users/api-tokens.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { authorizeSubagent, registerSubagentRoutes } from './subagent-routes.js';
import { assertReadBackend, resolveReadFolder, type ReadAccess } from './subagent-read.js';
import { createSubagentRunner } from './subagents.js';
import type { PromptInput, PromptResult } from './subagent-runner.js';

const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: null, cache_creation_input_tokens: null };
const input = { backend: 'test-backend', model: 'test-model', prompt: 'Read.' };
const signal = new AbortController().signal;

/** A folder of the caller, another one beside it, and links between them. */
function folders() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'timon-read-')));
  const own = join(base, 'own');
  const other = join(base, 'other');
  mkdirSync(join(own, 'sub'), { recursive: true });
  mkdirSync(other);
  writeFileSync(join(own, 'file.txt'), 'x');
  // A junction on Windows, where a plain folder link needs a privilege.
  symlinkSync(other, join(own, 'out'), 'junction');
  symlinkSync(join(own, 'sub'), join(own, 'in'), 'junction');
  return { base, own, other };
}

const bound = (roots: string[]): ReadAccess => ({ roots, viewer: null, confined: false, project: null });
const operator: ReadAccess = { roots: null, viewer: null, confined: false, project: null };

test('a caller hands over its own folders, and nothing absent, outside or reached through a link', () => {
  const { own, other, base } = folders();
  const access = bound([own]);
  assert.equal(resolveReadFolder(own, access), own);
  assert.equal(resolveReadFolder(join(own, 'sub'), access), join(own, 'sub'));
  const refused = (cwd: string | undefined, pattern: RegExp, by = access) =>
    assert.throws(() => resolveReadFolder(cwd, by), { code: 'subagent_refused', message: pattern });
  refused(undefined, /needs a cwd/);
  refused('sub', /absolute/);
  refused(join(own, 'gone'), /does not exist/);
  refused(join(own, 'file.txt'), /not a folder/);
  refused(other, /your working folder/);
  refused(base, /your working folder/);
  refused(join(own, '..', 'other'), /your working folder/);
  refused(join(own, 'out'), /your working folder/);
  refused(join(own, 'in'), /symbolic link/);
  refused(join(own, 'in'), /symbolic link/, operator);
  refused(own, /your working folder/, bound([]));
  assert.equal(resolveReadFolder(other, operator), other);
});

test('Timon\'s home and the credential folders are never handed over', () => {
  const secrets = join(TIMON_HOME, 'agents');
  mkdirSync(secrets, { recursive: true });
  for (const cwd of [TIMON_HOME, secrets, join(TIMON_HOME, '..')]) {
    assert.throws(() => resolveReadFolder(cwd, operator), { message: /Timon's own files/ });
  }
  // A caller whose own folder is inside Timon's home (a task worktree) hands that one over.
  const worktree = join(TIMON_HOME, 'worktrees', randomUUID());
  mkdirSync(worktree, { recursive: true });
  assert.equal(resolveReadFolder(worktree, bound([worktree])), realpathSync(worktree));
  // The home folder holds `.ssh` and the like, whoever asks.
  if (existsSync(join(homedir(), '.ssh'))) {
    assert.throws(() => resolveReadFolder(join(homedir(), '.ssh'), bound([join(homedir(), '.ssh')])), { message: /credentials/ });
  }
});

test('only a backend that can be held to a folder reads', () => {
  assert.throws(() => assertReadBackend('unknown-backend'), { code: 'subagent_backend_unsupported', message: /does not declare/ });
});

test('tools: "read" hands the resolved folder to the run; the tool-free mode is unchanged', async () => {
  await mountOfficialProviders();
  const { own, other } = folders();
  const seen: PromptInput[] = [];
  const execute = async (value: PromptInput): Promise<PromptResult> => { seen.push(value); return { text: 'OK', usage }; };
  const run = createSubagentRunner({ execute, resolveBackend: (name) => name, checkReader: () => {} });
  const caller = { key: 'k', ownerId: null, stillAllowed: () => true, readAccess: () => bound([own]) };

  await run(caller, { ...input, tools: 'read', cwd: own }, signal);
  assert.deepEqual(seen[0]!.read, { cwd: own, confined: false, project: null });
  assert.match(seen[0]!.instructions, /Read, Glob and Grep/);
  await run(caller, input, signal);
  assert.equal('read' in seen[1]!, false);
  assert.equal(seen[1]!.instructions, 'Return a short plain-text answer.');

  for (const extra of [{ cwd: own }, { tools: 'read' }, { tools: 'read', cwd: other }, { tools: 'read', cwd: own, worktree: true },
    { tools: 'read', cwd: own, permission_mode: 'plan' }, { tools: 'code', cwd: own }]) {
    await assert.rejects(run(caller, { ...input, ...extra }, signal), { code: 'subagent_refused' });
  }
  await assert.rejects(run({ key: 'k', ownerId: null, stillAllowed: () => true }, { ...input, tools: 'read', cwd: own }, signal),
    { code: 'subagent_refused' });
  assert.equal(seen.length, 2);

  // Codex declares read-only tools but reads through its shell.
  const codex = createSubagentRunner({ execute, resolveBackend: (name) => name });
  await assert.rejects(codex(caller, { ...input, backend: 'codex', tools: 'read', cwd: own }, signal),
    { code: 'subagent_backend_unsupported', message: /without a shell/ });
  assert.equal(seen.length, 2);
});

/** A CLI that never starts: the test writes its output. */
async function fakeClaude(t: TestContext) {
  await stubCliBinaries('claude');
  await mountOfficialProviders();
  const launches: { args: string[]; cwd: unknown; settings: unknown; child: ChildProcessWithoutNullStreams }[] = [];
  t.mock.method(getHost(), 'spawn', (_cmd: string, args: string[], options: { cwd?: unknown }) => {
    const child = new EventEmitter() as ChildProcessWithoutNullStreams;
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => { setImmediate(() => child.emit('close', null)); return true; };
    // Read now: the launch's scratch files go with the run.
    const settings: unknown = JSON.parse(readFileSync(args[args.lastIndexOf('--settings') + 1]!, 'utf8'));
    launches.push({ args, cwd: options.cwd, settings, child });
    return child;
  });
  return launches;
}

test('the reading launch offers the three readers in the folder, accepts their calls and kills a write', async (t) => {
  const launches = await fakeClaude(t);
  const { own } = folders();
  const run = createSubagentRunner({ resolveBackend: (name) => name });
  const caller = { key: 'k', ownerId: null, stillAllowed: () => true, readAccess: () => bound([own]) };
  const start = async (prompt: string) => {
    const at = launches.length;
    const pending = run(caller, { backend: 'claude', model: 'haiku', prompt, tools: 'read', cwd: own }, signal);
    pending.catch(() => {});
    for (let i = 0; i < 500 && launches.length === at; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(launches.length, at + 1);
    return { pending, ...launches[at]! };
  };
  const emit = (child: ChildProcessWithoutNullStreams, ...lines: object[]) =>
    child.stdout.push(lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  const init = { type: 'system', subtype: 'init', tools: ['Read', 'Glob', 'Grep'], mcp_servers: [] };
  const call = (name: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input: {} }] } });

  const read = await start('Read the file.');
  const args = read.args;
  assert.ok(args.includes('--tools=Read,Glob,Grep'));
  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(args.includes('--restricted'));
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(args.includes('--add-dir'), false);
  assert.equal(args.includes('--allowedTools'), false);
  assert.equal((read.settings as { permissions: { blockReadsOutsideWorkingDirectories: boolean } }).permissions.blockReadsOutsideWorkingDirectories, true);
  emit(read.child, init,
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Let me look.' }] } }, call('Read'),
    { type: 'assistant', message: { content: [{ type: 'text', text: 'The file says x.' }] } },
    { type: 'result', subtype: 'success', is_error: false, result: 'The file says x.', usage });
  assert.equal((await read.pending).data, 'The file says x.');
  assert.ok(existsSync(join(own, 'file.txt')), 'the caller\'s folder outlives the run');

  for (const tool of ['Write', 'Edit', 'Bash', 'WebFetch', 'mcp__timon__kanban_add']) {
    const attempt = await start(`Use ${tool}.`);
    emit(attempt.child, init, call(tool));
    await assert.rejects(attempt.pending, { code: 'subagent_refused' }, tool);
  }
  const offered = await start('A CLI that offers more.');
  emit(offered.child, { ...init, tools: ['Read', 'Write'] });
  await assert.rejects(offered.pending, { code: 'subagent_refused' });
});

test('through the route, a mission hands over its agent\'s folder and no other', async (t) => {
  const { own, other } = folders();
  const agent = 'reader-agent';
  mkdirSync(agentDir(agent), { recursive: true });
  writeFileSync(agentConfig(agent), JSON.stringify({ name: agent, cwd: own }));
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: 'unused', required: false }));
  app.use(express.json());
  const seen: PromptInput[] = [];
  registerSubagentRoutes(app, createSubagentRunner({
    resolveBackend: (name) => name, checkReader: () => {},
    execute: async (value) => { seen.push(value); return { text: 'OK', usage }; },
  }));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));
  await once(server, 'listening');
  const owner = createTestAccount(dbApi, { email: 'reader@example.test', name: 'Reader', passwordHash: 'test', isSuperadmin: true });
  const mission = randomUUID();
  dbApi.createMission(mission, agent, 'test request', undefined, owner.id);
  const authorization = `Bearer ${issueMissionApiToken(mission)}`;
  const { port } = server.address() as AddressInfo;
  const post = (cwd: string) => fetch(`http://127.0.0.1:${port}/api/subagents`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization },
    body: JSON.stringify({ ...input, tools: 'read', cwd }),
  });
  assert.equal((await post(own)).status, 200);
  assert.equal(seen[0]!.read?.cwd, own);
  for (const cwd of [other, join(own, 'out'), join(own, 'gone')]) assert.equal((await post(cwd)).status, 403);
  assert.equal(seen.length, 1);
  // An agent refused a reader, even on some paths only, hands no folder to one.
  writeFileSync(agentConfig(agent), JSON.stringify({ name: agent, cwd: own, disallowed_tools: ['Read(//secret/**)'] }));
  assert.equal((await post(own)).status, 403);
  assert.equal(seen.length, 1);
});

test('a mission its owner can no longer see hands over nothing', () => {
  const { own } = folders();
  const agent = 'hidden-reader-agent';
  mkdirSync(agentDir(agent), { recursive: true });
  writeFileSync(agentConfig(agent), JSON.stringify({ name: agent, cwd: own }));
  const owner = createTestAccount(dbApi, { email: 'hidden@example.test', name: 'Hidden', passwordHash: 'test', isSuperadmin: true });
  const other = createTestAccount(dbApi, { email: 'taker@example.test', name: 'Taker', passwordHash: 'test', isSuperadmin: false });
  const mission = randomUUID();
  dbApi.createMission(mission, agent, 'test request', undefined, owner.id);
  const caller = authorizeSubagent({ auth: { kind: 'api-token', missionId: mission, user: { id: owner.id } } } as unknown as Request);
  assert.deepEqual(caller?.readAccess?.().roots, [own]);
  // The right is lost between the authorization and the read.
  db.prepare('UPDATE missions SET owner_user_id = ? WHERE id = ?').run(other.id, mission);
  assert.throws(() => caller?.readAccess?.(), { code: 'subagent_refused' });
});
