/**
 * `timon notify`: a disabled notification centre is a logged no-op (exit 0),
 * but a refusal (403) or a server error must exit non-zero — an agent that
 * reports through it has to see the notification was not delivered.
 *
 * HTTP witness on `127.0.0.1:0`, never the daemon of the machine.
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

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-cli-notify-test-'));

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));

type Run = { code: number | null; stdout: string; stderr: string; seen: string[] };

function run(status: number, body: unknown, args: string[] = ['report', 'done']): Promise<Run> {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      const env = { ...process.env, TIMON_API: `http://127.0.0.1:${port}`, TIMON_RESOURCE_GUARD_ENABLED: '0' };
      delete env.TIMON_API_TOKEN;
      const child = spawn(process.execPath, [TIMON, 'notify', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer | string) => { stdout += String(c); });
      child.stderr.on('data', (c: Buffer | string) => { stderr += String(c); });
      child.on('error', reject);
      child.on('close', (code) => server.close(() => resolve({ code, stdout, stderr, seen })));
    });
  });
}

test('notify exits non-zero when the token is refused (403)', async () => {
  const r = await run(403, { error: 'forbidden' });
  assert.equal(r.code, 2);
  assert.ok(r.stderr.includes('403'), r.stderr);
});

test('notify exits non-zero on a server error', async () => {
  const r = await run(500, { error: 'boom' });
  assert.equal(r.code, 2);
});

test('notify stays a no-op when the notification centre is switched off', async () => {
  const r = await run(404, { error: 'not found' });
  assert.equal(r.code, 0);
  assert.ok(r.stdout.includes('notifications module disabled'), r.stdout);
});

test('notify prints the id of the created notification', async () => {
  const r = await run(201, { notification: { id: 'n-1' } });
  assert.equal(r.code, 0);
  assert.ok(r.stdout.includes('notification created: n-1'), r.stdout);
});

test('notify list prints the active cards and filters by type', async () => {
  const notifications = [
    { id: 'n-a', type: 'alert', urgent: 1, title: 'Task blocked: merge', task_id: 'abcdef1234', created_at: 0 },
    { id: 'n-r', type: 'report', urgent: 0, title: 'Done', task_id: null, created_at: 0 },
  ];
  const r = await run(200, { notifications }, ['list', '--type', 'alert']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.seen, ['GET /api/notifications']);
  assert.ok(r.stdout.includes('n-a\talert') && r.stdout.includes('urgent, task abcdef12'), r.stdout);
  assert.ok(!r.stdout.includes('n-r'), r.stdout);

  const j = await run(200, { notifications }, ['list', '--json', '--archived']);
  assert.deepEqual(j.seen, ['GET /api/notifications?archived=true']);
  assert.deepEqual((JSON.parse(j.stdout) as { id: string }[]).map((n) => n.id), ['n-a', 'n-r']);
});

test('notify dismiss closes one card by id, or all of a type', async () => {
  const one = await run(200, { ok: true }, ['dismiss', 'n-1']);
  assert.equal(one.code, 0, one.stderr);
  assert.deepEqual(one.seen, ['POST /api/notifications/n-1/dismiss']);

  const all = await run(200, { ok: true, dismissed: 3 }, ['dismiss', '--all', '--type', 'alert']);
  assert.equal(all.code, 0, all.stderr);
  assert.deepEqual(all.seen, ['POST /api/notifications/dismiss-all']);
  assert.ok(all.stdout.includes('3 notification(s) dismissed'), all.stdout);
});

test('notify dismiss exits non-zero on an unknown id and refuses an empty call', async () => {
  const gone = await run(404, { error: 'already_dismissed' }, ['dismiss', 'n-gone']);
  assert.equal(gone.code, 2);
  assert.ok(gone.stderr.includes('already dismissed'), gone.stderr);

  const empty = await run(200, {}, ['dismiss']);
  assert.equal(empty.code, 64);
  assert.deepEqual(empty.seen, []);
});
