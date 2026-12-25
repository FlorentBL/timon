/**
 * A task only gets the requested account connectors from its first launch. The dispatcher links
 * the task to the mission row only after `spawnAgent` returns, so the first turn must read the task
 * from the source meta: real registry, the official providers mounted the way the loader mounts
 * them, a real `spawnAgent` with a recording host.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
// The profile exists only when its CLI is found: a stand-in file, nothing here executes it.
const BIN = mkdtempSync(join(tmpdir(), 'timon-task-connectors-bin-'));
writeFileSync(join(BIN, process.platform === 'win32' ? 'claude.cmd' : 'claude'), '', { mode: 0o755 });
process.env.PATH = `${BIN}${delimiter}${process.env.PATH ?? ''}`;
const PROJECT = mkdtempSync(join(tmpdir(), 'timon-task-connectors-project-'));
process.on('exit', () => {
  for (const dir of [BIN, PROJECT]) rmSync(dir, { recursive: true, force: true });
});

const { mountOfficialProviders } = await import('../tests/helpers/official-providers.js');
const { getHost } = await import('./host/index.js');
const { spawnAgent, upsertAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { taskMcpServers } = await import('./dispatcher.js');
const { refreshToolsCacheFromInit } = await import('./mcp.js');
const { taskIdOfMission } = await import('./browser-project.js');
const { setSetting } = await import('./settings.js');

// What a task keeps of the connectors is under test: the global switch leaves them in charge.
delete process.env.TIMON_ACCOUNT_CONNECTORS;
setSetting('TIMON_ACCOUNT_CONNECTORS', 'allowed');

refreshToolsCacheFromInit({
  tools: [],
  mcp_servers: ['Notes', 'Drive', 'Gmail'].map((name) => ({ name: `claude.ai ${name}`, status: 'connected' })),
});
createTestAccount(dbApi, { email: 'task-connectors@example.test', name: 'Owner', passwordHash: 'unused' });
await mountOfficialProviders();

const AGENT = 'acme.coder';
upsertAgent({
  name: AGENT,
  system_prompt: 'coder — does nothing.',
  config: { backend: 'claude', cwd: PROJECT, skills: [], memory_scope: 'NONE', permission_mode: 'auto' },
});

type FakeChild = ChildProcessWithoutNullStreams & { killed: boolean };

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = 4932;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = ((signal?: NodeJS.Signals | number) => {
    child.killed = true;
    child.emit('exit', 0, signal ?? null);
    child.emit('close', 0, signal ?? null);
    return true;
  }) as ChildProcessWithoutNullStreams['kill'];
  return child;
}

async function launch(source?: { channel: string; meta?: unknown }, mcpServersOverride?: string[]) {
  const host = getHost();
  const original = host.spawn;
  const child = fakeChild();
  const seen = { args: [] as string[], env: {} as NodeJS.ProcessEnv, missionId: randomUUID() };
  host.spawn = ((_cmd: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
    seen.args = args;
    seen.env = options?.env ?? {};
    return child;
  }) as typeof host.spawn;
  try {
    await spawnAgent(AGENT, 'ping', source, { missionId: seen.missionId, mcpServersOverride });
    return seen;
  } finally {
    host.spawn = original;
    if (!child.killed) child.kill();
  }
}

const valueOf = (args: string[], flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args[at + 1];
};
const disallowed = (args: string[]): string[] => (valueOf(args, '--disallowedTools') ?? '').split(',').filter(Boolean);
function settingsOf(args: string[]): Record<string, unknown> {
  const raw = args.flatMap((a, i) => (args[i - 1] === '--settings' ? [a] : []));
  return Object.assign({}, ...raw.map((r) => JSON.parse(r) as Record<string, unknown>));
}

async function launchTask(roleServers: string[] = [], extraMcpServers: string[] = []) {
  const id = randomUUID();
  dbApi.createTask(id, 'First launch', AGENT, { type: 'chore', extraMcpServers });
  const task = dbApi.getTask(id);
  assert.ok(task);
  const run = await launch({ channel: 'dispatcher', meta: { task_id: id } }, taskMcpServers(roleServers, task));
  assert.equal(dbApi.getMission(run.missionId)?.task_id, null, 'the dispatcher links the task only after the spawn');
  return run.args;
}

test('a dispatched task excludes the account connectors at its first launch, before the task is linked', async () => {
  const args = await launchTask();
  assert.ok(disallowed(args).includes('mcp__claude_ai_Gmail__*'));
  assert.equal(settingsOf(args).disableClaudeAiConnectors, true);
});

test('the first launch keeps role and task connectors while excluding other account tools', async () => {
  const args = await launchTask(['ext-claude.ai-notes'], ['ext-claude.ai-drive']);
  const blocked = disallowed(args);
  assert.ok(blocked.includes('mcp__claude_ai_Gmail__*'));
  assert.equal(blocked.includes('mcp__claude_ai_Notes__*'), false);
  assert.equal(blocked.includes('mcp__claude_ai_Drive__*'), false);
  assert.equal(settingsOf(args).disableClaudeAiConnectors, undefined);
});

test('a chat mission of the same agent keeps its connectors', async () => {
  const run = await launch();
  assert.equal(disallowed(run.args).includes('mcp__claude_ai_Gmail__*'), false);
  assert.equal(settingsOf(run.args).disableClaudeAiConnectors, undefined);
});

test('blocked globally: the real launch of a task and of a chat cuts them, requested ones included', async () => {
  setSetting('TIMON_ACCOUNT_CONNECTORS', null);
  try {
    const task = await launchTask(['ext-claude.ai-notes'], ['ext-claude.ai-drive']);
    assert.ok(['Notes', 'Drive', 'Gmail'].every((name) => disallowed(task).includes(`mcp__claude_ai_${name}__*`)));
    assert.equal(settingsOf(task).disableClaudeAiConnectors, true);
    const chat = await launch();
    assert.equal(settingsOf(chat.args).disableClaudeAiConnectors, true);
    assert.equal(chat.env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
  } finally {
    setSetting('TIMON_ACCOUNT_CONNECTORS', 'allowed');
  }
});

test('the task of a mission: the row first, then the dispatcher\'s meta only', () => {
  const meta = JSON.stringify({ task_id: 't-1' });
  assert.equal(taskIdOfMission({ task_id: 't-0', source_channel: 'dispatcher', source_meta: meta }), 't-0');
  assert.equal(taskIdOfMission({ task_id: null, source_channel: 'dispatcher', source_meta: meta }), 't-1');
  assert.equal(taskIdOfMission({ task_id: null, source_channel: 'plugin:acme', source_meta: meta }), null,
    'another spawn source naming a task does not widen its write scope');
  assert.equal(taskIdOfMission({ task_id: null, source_channel: 'dispatcher', source_meta: '{not json' }), null);
  assert.equal(taskIdOfMission({ task_id: null, source_channel: 'dispatcher', source_meta: JSON.stringify({ task_id: 7 }) }), null);
  assert.equal(taskIdOfMission(undefined), null);
});
