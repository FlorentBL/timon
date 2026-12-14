/**
 * `timon task mark-as-done` / `timon task done`: the daemon answers a close 200
 * even when a guard (merge, code-self) keeps the task BLOCKED. The CLI reports
 * the status actually set, not the one it asked for. Witness HTTP server on
 * `127.0.0.1:0`, never the machine's daemon.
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

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-cli-task-close-test-'));

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));

type Result = { code: number | null; stdout: string; stderr: string; urls: string[] };

const GUARD_REASON = 'Code-self guard: this task must merge its own branch. Merge guard: DONE is rejected without merged_commit_sha';

function run(args: string[], task: Record<string, unknown>): Promise<Result> {
  const urls: string[] = [];
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      urls.push(`${req.method} ${req.url}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ task }));
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      const env = { ...process.env, TIMON_API: `http://127.0.0.1:${port}`, TIMON_RESOURCE_GUARD_ENABLED: '0' };
      delete env.TIMON_API_TOKEN;
      const child = spawn(process.execPath, [TIMON, 'task', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer | string) => { stdout += String(c); });
      child.stderr.on('data', (c: Buffer | string) => { stderr += String(c); });
      child.on('error', reject);
      child.on('close', (code) => server.close(() => resolve({ code, stdout, stderr, urls })));
    });
  });
}

test('mark-as-done kept BLOCKED by the guard: real status, reason, non-zero exit', async () => {
  const r = await run(['mark-as-done', 'task-1', '--comment', 'x'], { id: 'task-1', status: 'BLOCKED', blocked_reason: GUARD_REASON });
  assert.deepEqual(r.urls, ['POST /api/tasks/close']);
  assert.notEqual(r.code, 0);
  assert.doesNotMatch(r.stdout, /→ DONE/);
  assert.match(r.stderr, /task task-1 was not closed: it is BLOCKED, not DONE/);
  assert.match(r.stderr, /Merge guard: DONE is rejected without merged_commit_sha/);
});

test('mark-as-done that lands DONE still reports it', async () => {
  const r = await run(['mark-as-done', '--comment', 'x'], { id: 'task-2', status: 'DONE', merged_commit_sha: 'a'.repeat(40) });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `task task-2 → DONE\nmerged sha: ${'a'.repeat(40)}\n`);
  assert.equal(r.stderr, '');
});

test('task done kept BLOCKED by the guard fails the same way', async () => {
  const r = await run(['done', 'task-3', '--comment', 'x'], { id: 'task-3', status: 'BLOCKED', blocked_reason: GUARD_REASON });
  assert.deepEqual(r.urls, ['PUT /api/tasks/task-3']);
  assert.notEqual(r.code, 0);
  assert.doesNotMatch(r.stdout, /→ DONE/);
  assert.match(r.stderr, /it is BLOCKED, not DONE/);
  assert.match(r.stderr, /Code-self guard/);
});

test('task done that lands DONE prints the comment and exits 0', async () => {
  const r = await run(['done', 'task-4', '--comment', 'all good'], { id: 'task-4', status: 'DONE' });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, 'task task-4 → DONE\ncomment: all good\n');
});
