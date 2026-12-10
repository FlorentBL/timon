/**
 * An agent's model only goes with the agent's own backend (TODO #1259).
 *
 * The case seen on the 0.1.12 release: an agent configured `claude` / `opus`
 * spawned two sub-missions with `backend: codex` and no model. Both handed
 * `opus` to the Codex CLI, which refused it at the first second. A mission, a
 * task or a fork moved onto another backend without a model now runs on that
 * backend's default; an account of the agent's own backend keeps its model.
 *
 * Fake host, stand-in CLIs, throwaway TIMON_HOME.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const { mountOfficialProviders, stubCliBinaries, stubCodexSignIn } = await import('../tests/helpers/official-providers.js');
await stubCliBinaries('claude', 'codex');
await stubCodexSignIn();
await mountOfficialProviders();
const { getHost } = await import('./host/index.js');
const { spawnAgent, upsertAgent, killAgent } = await import('./agent.js');
const { agentModelOn, missionModel } = await import('./agent-config.js');
const { frozenTaskLlm } = await import('./dispatcher.js');
const { catalogBackend } = await import('./backends/catalog.js');
const { dbApi } = await import('./db.js');

const host = getHost();
const originalSpawn = host.spawn;
const launches: { name: string; args: string[] }[] = [];
const children: ChildProcessWithoutNullStreams[] = [];
host.spawn = ((name: string, args: string[]) => {
  launches.push({ name, args: [...args] });
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.pid = 4250 + launches.length; child.exitCode = null; child.signalCode = null;
  child.kill = () => { child.exitCode = 0; child.emit('exit', 0); child.emit('close', 0); return true; };
  children.push(child);
  return child;
}) as typeof host.spawn;
test.after(() => {
  for (const child of children) if (child.exitCode === null) child.kill();
  host.spawn = originalSpawn;
});

upsertAgent({ name: 'opus-agent', system_prompt: 'Test agent.', config: {
  cwd: process.env.TIMON_HOME, backend: 'claude', model: 'opus',
  skills: [], mcp_servers: [], memory_scope: 'NONE', permission_mode: 'acceptEdits',
} });

upsertAgent({ name: 'implicit-agent', system_prompt: 'Test agent.', config: {
  cwd: process.env.TIMON_HOME, model: 'opus',
  skills: [], mcp_servers: [], memory_scope: 'NONE', permission_mode: 'acceptEdits',
} });

/** The arguments of the last launch of `binary` (`claude`, `codex`), stand-ins included. */
function lastArgs(binary: string): string[] {
  // A fenced launch runs the fence launcher (`--policy <file> -- cli …`, Seatbelt's `-f <file> -- cli …`):
  // read the CLI behind its `--`, as on a machine where the launcher is built.
  const unwrapped = launches.map((l) => {
    const at = (l.args[0] === '--policy' || l.args[0] === '-f') ? l.args.indexOf('--') : -1;
    return at >= 0 && l.args[at + 1] ? { name: l.args[at + 1]!, args: l.args.slice(at + 2) } : l;
  });
  const hit = [...unwrapped].reverse().find((l) => l.name === binary || l.name.endsWith(`/${binary}`) || l.name.endsWith(`\\${binary}.cmd`));
  assert.ok(hit, `no ${binary} launch among ${unwrapped.map((l) => l.name).join(', ')}`);
  return hit.args;
}

test('the agent model stays on its own backend, drops elsewhere', () => {
  const cfg = { backend: 'claude', model: 'opus' } as const;
  assert.equal(agentModelOn(cfg, undefined), 'opus');
  assert.equal(agentModelOn(cfg, 'claude'), 'opus');
  // An account of the same backend is the same backend.
  assert.equal(agentModelOn(cfg, 'claude@k3f9a2b1c0'), 'opus');
  assert.equal(agentModelOn({ backend: 'claude@k3f9a2b1c0', model: 'opus' }, 'claude'), 'opus');
  assert.equal(agentModelOn(cfg, 'codex'), null);
  // An agent that names no backend runs on the default (claude here): codex is elsewhere.
  assert.equal(agentModelOn({ model: 'opus' }, 'codex'), null);
  assert.equal(agentModelOn({ model: 'opus' }, undefined), 'opus');
  assert.equal(agentModelOn({ backend: 'claude' }, 'claude'), null);

  assert.equal(missionModel(cfg, { backend_override: 'codex', model_override: null }), null);
  assert.equal(missionModel(cfg, { backend_override: 'codex', model_override: 'gpt-5.5' }), 'gpt-5.5');
  assert.equal(missionModel(cfg, { backend_override: null, model_override: null }), 'opus');
});

test('a task moved onto another backend freezes no agent model on its mission', () => {
  assert.deepEqual(frozenTaskLlm({ backend: 'codex', model: null }, { backend: 'claude', model: 'opus' }), { backend: 'codex', model: null });
  assert.deepEqual(frozenTaskLlm({ backend: null, model: null }, { backend: 'claude', model: 'opus' }), { backend: 'claude', model: 'opus' });
});

test('a codex spawn of a claude/opus agent runs on the codex default model', { timeout: 20000 }, async () => {
  const id = await spawnAgent('opus-agent', 'Hello.', undefined, { backendOverride: 'codex' });
  try {
    const mission = dbApi.getMission(id);
    assert.equal(mission?.backend_override, 'codex');
    assert.equal(mission?.model_override ?? null, null);
    const args = lastArgs('codex');
    assert.ok(!args.includes('opus'), `opus handed to codex: ${args.join(' ')}`);
    const fallback = catalogBackend('codex')?.defaultModel;
    if (fallback) assert.ok(args.includes(fallback), `codex default ${fallback} missing: ${args.join(' ')}`);
  } finally {
    killAgent(id, { source: 'test' });
  }
});

test('the same agent on its own backend still runs its configured model', { timeout: 20000 }, async () => {
  const id = await spawnAgent('opus-agent', 'Hello.');
  try {
    assert.ok(lastArgs('claude').includes('opus'));
  } finally {
    killAgent(id, { source: 'test' });
  }
});

test('an agent with no backend keeps its model on the default, drops it on codex', { timeout: 20000 }, async () => {
  const moved = await spawnAgent('implicit-agent', 'Hello.', undefined, { backendOverride: 'codex' });
  try {
    const args = lastArgs('codex');
    assert.ok(!args.includes('opus'), `opus handed to codex: ${args.join(' ')}`);
  } finally {
    killAgent(moved, { source: 'test' });
  }
  const own = await spawnAgent('implicit-agent', 'Hello.');
  try {
    assert.ok(lastArgs('claude').includes('opus'));
  } finally {
    killAgent(own, { source: 'test' });
  }
});
