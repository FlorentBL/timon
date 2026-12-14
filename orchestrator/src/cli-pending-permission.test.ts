/**
 * TODO #1094: `timon task get` and `timon status` say on stderr that the
 * mission waits on a card, while stdout stays the JSON a script reads. Witness
 * HTTP server on `127.0.0.1:0`, never the machine's daemon.
 */
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-cli-pending-permission-test-'));

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));
const MIN = 60_000;

function run(args: string[], body: unknown): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      const env = { ...process.env, TIMON_API: `http://127.0.0.1:${port}`, TIMON_RESOURCE_GUARD_ENABLED: '0' };
      delete env.TIMON_API_TOKEN;
      const child = spawn(process.execPath, [TIMON, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer | string) => { stdout += String(c); });
      child.stderr.on('data', (c: Buffer | string) => { stderr += String(c); });
      child.on('error', reject);
      child.on('close', (code) => server.close(() => resolve({ code, stdout, stderr })));
    });
  });
}

const waiting = () => ({
  kind: 'permission', tool_name: 'Bash', since: Date.now() - 3 * MIN,
  expires_at: Date.now() + 2 * MIN, remaining_ms: 2 * MIN + 30_000, count: 1,
});

test('task get prints the task on stdout and the wait on stderr', async () => {
  const task = { id: 'task-1', status: 'IN_PROGRESS', pending_permission: waiting() };
  const r = await run(['task', 'get', 'task-1'], { task });
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.stdout), task, 'stdout stays plain JSON');
  assert.match(r.stderr, /waiting for a permission \(Bash\) for 3 min, auto-deny in 2 min/);
});

test('status names a question, an endless wait and the other cards', async () => {
  const pending = { ...waiting(), kind: 'question', tool_name: 'ask_user', expires_at: null, remaining_ms: null, count: 2 };
  const r = await run(['status', 'mission-1'], { id: 'mission-1', pending_permission: pending });
  assert.equal(r.code, 0);
  assert.match(r.stderr, /waiting for an answer for 3 min, 2 cards open/);
  assert.doesNotMatch(r.stderr, /auto-deny/);
});

test('nothing on stderr when no card waits', async () => {
  const r = await run(['status', 'mission-1'], { id: 'mission-1', pending_permission: null });
  assert.equal(r.code, 0);
  assert.equal(r.stderr, '');
});

// #195: a ready task the dispatcher holds says why, on the same stderr line.
test('task get names what holds a ready task from starting', async () => {
  const dispatch_wait = {
    code: 'load', reason: 'high load (load1=9.92 > threshold 5.40)', load1: 9.92, threshold: 5.4,
    since: Date.now() - 7 * MIN, checked_at: Date.now(),
  };
  const task = { id: 'task-2', status: 'PENDING', dispatch_wait };
  const r = await run(['task', 'get', 'task-2'], { task });
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.stdout), task, 'stdout stays plain JSON');
  assert.match(r.stderr, /waiting to start for 7 min: high load \(load1=9\.92 > threshold 5\.40\)/);
});

test('health prints the load threshold and what holds the queue', async () => {
  const side = { unit: 'u', memoryCurrent: null, memoryHigh: null, memoryMax: null, cpuQuotaPct: null, cpuWeight: null, events: null };
  const health = {
    profile: 'day', guardEnabled: true, systemd: true, liveMissions: 4, scopes: [],
    limits: { maxLive: 4, missionMemMaxGb: 4, nice: 10, ioniceClass: 2 },
    loadavg: [9.92, 8, 7], cpuCount: 6, loadThreshold: 5.4, missions: side, service: side,
    dispatchHold: { code: 'global_cap', reason: 'global cap reached (4/4 live missions)', since: Date.now() - 12 * MIN, checked_at: Date.now() },
  };
  const r = await run(['health'], health);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /load1 9\.92 on 6 cores, dispatch threshold 5\.40/);
  assert.match(r.stdout, /dispatch {5}: held for 12 min: global cap reached \(4\/4 live missions\)/);
  const idle = await run(['health'], { ...health, dispatchHold: null });
  assert.doesNotMatch(idle.stdout, /dispatch {5}:/);
});

// #79: the list flags each waiting task too, and the project delay has a CLI.
test('task list names every running task that waits on a card', async () => {
  const tasks = [{ id: 'task-a', status: 'IN_PROGRESS', pending_permission: waiting() }, { id: 'task-b', status: 'PENDING' }];
  const r = await run(['task', 'list'], { tasks });
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.stdout), tasks, 'stdout stays plain JSON');
  assert.match(r.stderr, /task task-a: waiting for a permission \(Bash\)/);
  assert.doesNotMatch(r.stderr, /task-b/);
});

test('project card-timeout prints the project delay', async () => {
  const body = { project: 'lib', card_timeout_ms: 20 * MIN, effective_ms: 20 * MIN };
  const r = await run(['project', 'card-timeout', 'lib'], body);
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.stdout), body);
  assert.equal((await run(['project', 'card-timeout', 'lib', '--minutes', 'x'], body)).code, 64);
});
