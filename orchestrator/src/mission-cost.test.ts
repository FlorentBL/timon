import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { tmpdir } from 'node:os';
import { PassThrough } from 'node:stream';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/claude-provider.js');
const { spawnAgent, upsertAgent, killAgent, respawnWithResume, sendToAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { getHost } = await import('./host/index.js');
const { assistantCostDelta, estimateMessageCost, newCostTally, resultCostDelta } = await import('./mission-cost.js');

const AGENT = 'mission-cost-witness';
const SESSION = 'd646104e-012c-4486-a4b4-de2d408ec352';
const children: ChildProcessWithoutNullStreams[] = [];

upsertAgent({
  name: AGENT, system_prompt: 'Cost accounting witness.',
  config: { backend: 'claude', cwd: tmpdir(), skills: [], mcp_servers: [], memory_scope: 'NONE' },
});

const host = getHost();
const originalSpawn = host.spawn;
host.spawn = (() => {
  const child = Object.assign(new EventEmitter(), {
    pid: process.pid,
    exitCode: null,
    signalCode: null as NodeJS.Signals | null,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill(signal: NodeJS.Signals) {
      setImmediate(() => {
        child.signalCode = signal;
        child.emit('exit', null, signal);
        child.emit('close', null, signal);
      });
      return true;
    },
  }) as unknown as ChildProcessWithoutNullStreams;
  children.push(child);
  return child;
}) as typeof host.spawn;
test.after(() => { host.spawn = originalSpawn; });

function emit(event: object): void {
  children.at(-1)!.stdout.write(JSON.stringify(event) + '\n');
}

function result(total: number): void {
  emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1,
    duration_ms: 10, session_id: SESSION, total_cost_usd: total, usage: { input_tokens: 10, output_tokens: 5 } });
}

async function launch(): Promise<string> {
  const id = await spawnAgent(AGENT, 'hello', { channel: 'chat' });
  emit({ type: 'system', subtype: 'init', session_id: SESSION, tools: [], mcp_servers: [] });
  return id;
}

async function stop(id: string): Promise<void> {
  const exit = once(children.at(-1)!, 'exit');
  assert.equal(killAgent(id, { source: 'test' }), 'killed');
  await exit;
}

function assertCost(id: string, expected: number): void {
  const actual = dbApi.getMission(id)?.total_cost_usd;
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) < 1e-9,
    `expected ${expected} USD, got ${actual}`);
}

function message(id: string, output: number) {
  return {
    id, model: 'claude-sonnet-4-5-20250929', role: 'assistant',
    content: [{ type: 'text', text: 'Working' }],
    usage: { input_tokens: 1_000, output_tokens: output, cache_read_input_tokens: 10_000,
      cache_creation_input_tokens: 2_000, cache_creation: { ephemeral_5m_input_tokens: 1_000, ephemeral_1h_input_tokens: 1_000 } },
  };
}

test('a stopped mission keeps its latest usage per message without a result', async (t) => {
  const id = await launch();
  t.after(() => { killAgent(id, { source: 'test cleanup' }); });
  emit({ type: 'assistant', message: message('msg_1', 10) });
  emit({ type: 'assistant', message: message('msg_1', 100) });
  emit({ type: 'assistant', message: message('msg_1', 100) });
  emit({ type: 'assistant', message: message('msg_2', 200) });
  assertCost(id, 0.036);
  await stop(id);
  assertCost(id, 0.036);
  assert.equal(await respawnWithResume(id, 'resume after interruption'), true);
  result(0.5);
  assertCost(id, 0.536);
  await stop(id);
});

test('results reconcile estimates and accumulate across processes of a resumed mission', async (t) => {
  const id = await launch();
  t.after(() => stop(id));
  emit({ type: 'assistant', message: message('msg_1', 100) });
  result(9);
  assertCost(id, 9);
  assert.equal(await sendToAgent(id, 'another turn'), 'delivered');
  result(9.4);
  assertCost(id, 9.4);
  result(9.4);
  assertCost(id, 9.4);
  await stop(id);
  assert.equal(await respawnWithResume(id, 'resume'), true);
  result(0.5);
  assertCost(id, 9.9);
  assert.equal(dbApi.getMission(id)?.tokens_out, 5);
});

test('a later result replaces an estimate retained after a synthetic failure', () => {
  const tally = newCostTally();
  assert.equal(resultCostDelta(tally, { total_cost_usd: 0.5 }), 0.5);
  const estimate = assistantCostDelta(tally, { message: message('msg_9', 100) });
  assert.equal(estimate, 0.01725);
  assert.equal(resultCostDelta(tally, { is_error: true, total_cost_usd: 0 }), 0);
  assert.ok(Math.abs((resultCostDelta(tally, { total_cost_usd: 0.53 }) ?? NaN) - (0.03 - estimate)) < 1e-9);
});

test('per-turn reports add their full costs even when the next turn is cheaper', () => {
  const tally = newCostTally();
  assert.equal(resultCostDelta(tally, { total_cost_usd: 0.5, cost_scope: 'turn' }), 0.5);
  assert.equal(resultCostDelta(tally, { total_cost_usd: 0.3, cost_scope: 'turn' }), 0.3);
});

test('estimates use the base model for snapshots and skip unknown prices', () => {
  const usage = { input_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000 };
  assert.equal(estimateMessageCost({ model: 'us.anthropic.claude-opus-4-1-20250805-v1:0', usage }), 33.75);
  assert.equal(estimateMessageCost({ model: 'claude-opus-4-5@20251101', usage }), 11.25);
  assert.equal(estimateMessageCost({ model: 'claude-opus-5-5[1m]', usage }), 9);
  assert.equal(estimateMessageCost({ model: 'gpt-5', usage: { input_tokens: 1000 } }), null);
  assert.equal(estimateMessageCost({ model: '<synthetic>', usage: { input_tokens: 1000 } }), null);
});

test('Haiku uses the long prompt rate when cached tokens push it over the threshold', () => {
  const cost = estimateMessageCost({
    model: 'claude-haiku-5-5',
    usage: { input_tokens: 10_000, cache_read_input_tokens: 90_001, output_tokens: 1000 },
  });
  assert.ok(Math.abs((cost ?? NaN) - 0.01200005) < 1e-9);
});
