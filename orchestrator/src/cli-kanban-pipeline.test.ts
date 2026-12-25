/**
 * `timon task pipeline create|update|duplicate`: an option that expects a
 * value never takes the next option as its value, and every argument is
 * checked before a request goes out (`delete` included: a misspelt option
 * never deletes a pipeline). A mistake is a usage error (exit 64) with no
 * request at all, and a value the caller typed is never repeated, not even
 * the positional id of a request the daemon refuses.
 *
 * HTTP witness on `127.0.0.1:0`, never the daemon of the machine.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-cli-kanban-pipeline-test-'));

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));
const STEPS_FILE = join(process.env.TIMON_HOME, 'steps.json');
writeFileSync(STEPS_FILE, JSON.stringify([{ id: 'code', kind: 'code', role: 'code', terminal: true }]));

type Run = { code: number | null; stdout: string; stderr: string; requests: { method: string; url: string; body: string }[] };

function run(args: string[], status = 200): Promise<Run> {
  const requests: Run['requests'] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer | string) => { body += String(c); });
    req.on('end', () => {
      requests.push({ method: req.method ?? '', url: req.url ?? '', body });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(status === 200 ? { pipeline: { id: 'sample' } } : { error: 'refused' }));
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      const env = { ...process.env, TIMON_API: `http://127.0.0.1:${port}`, TIMON_RESOURCE_GUARD_ENABLED: '0' };
      delete env.TIMON_API_TOKEN;
      const child = spawn(process.execPath, [TIMON, 'task', 'pipeline', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer | string) => { stdout += String(c); });
      child.stderr.on('data', (c: Buffer | string) => { stderr += String(c); });
      child.on('error', reject);
      child.on('close', (code) => server.close(() => resolve({ code, stdout, stderr, requests })));
    });
  });
}

const typed = 'sk_zq7x9k_typed';

test('an option missing its value never takes the next option, and nothing is sent', async () => {
  const cases: string[][] = [
    ['update', 'sample', '--name', '--version', '2'],
    ['update', 'sample', '--version', '--name', typed],
    ['update', 'sample', '--name', typed, '--version'],
    ['update', 'sample', '--name='],
    ['update', 'sample', '--file', '--name', typed],
    ['create', '--name', '--id', 'sample', '--file', STEPS_FILE],
    ['create', '--name', typed, '--id', '--file', STEPS_FILE],
    ['duplicate', 'sample', '--name', '--id', 'copy'],
    ['duplicate', 'sample', '--id'],
  ];
  for (const args of cases) {
    const r = await run(args);
    assert.equal(r.code, 64, `${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.requests.length, 0, `${args.join(' ')} sent ${JSON.stringify(r.requests)}`);
    assert.equal(r.stderr.includes(typed), false, `${args.join(' ')} echoed: ${r.stderr}`);
  }
});

test('a stray argument, a repeated option or a bad version is refused before any request', async () => {
  const cases: string[][] = [
    ['update', 'sample', '--name', typed, typed],
    ['update', 'sample', '--name', typed, '--nmae', 'x'],
    ['update', 'sample', '--name', 'a', '--name', 'b'],
    ['update', 'sample', '--name', typed, '--version', 'two'],
    ['update', 'sample', '--name', typed, '--version', '0'],
    ['create', '--name', typed, '--file', STEPS_FILE, '--version', '2'],
    ['duplicate', 'sample', '--name', typed, '--force'],
    ['update', '--name', typed],
    ['delete', 'sample', '--forse'],
    ['delete', 'sample', typed],
    ['rm', 'sample', '--force'],
    ['delete', '--force'],
    ['delete'],
  ];
  for (const args of cases) {
    const r = await run(args);
    assert.equal(r.code, 64, `${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.requests.length, 0, `${args.join(' ')} sent ${JSON.stringify(r.requests)}`);
    assert.equal(r.stderr.includes(typed), false, `${args.join(' ')} echoed: ${r.stderr}`);
  }
});

test('well-formed commands send exactly what was asked', async () => {
  const update = await run(['update', 'sample', '--name', 'Renamed', '--version', '2']);
  assert.equal(update.code, 0, update.stderr);
  assert.deepEqual(update.requests.map((q) => [q.method, q.url]), [['PATCH', '/api/kanban/pipelines/sample']]);
  assert.deepEqual(JSON.parse(update.requests[0]!.body), { name: 'Renamed', version: 2 });

  const withFile = await run(['update', 'sample', `--file=${STEPS_FILE}`]);
  assert.equal(withFile.code, 0, withFile.stderr);
  assert.deepEqual(Object.keys(JSON.parse(withFile.requests[0]!.body)), ['steps']);

  const create = await run(['create', '--name', 'Fresh', '--id', 'fresh', '--file', STEPS_FILE]);
  assert.equal(create.code, 0, create.stderr);
  assert.deepEqual(create.requests.map((q) => [q.method, q.url]), [['POST', '/api/kanban/pipelines']]);
  const created = JSON.parse(create.requests[0]!.body) as Record<string, unknown>;
  assert.equal(created.name, 'Fresh');
  assert.equal(created.id, 'fresh');

  const dup = await run(['duplicate', 'review-merge', '--id', 'copy', '--name', 'Copy']);
  assert.equal(dup.code, 0, dup.stderr);
  assert.deepEqual(dup.requests.map((q) => [q.method, q.url]), [['POST', '/api/kanban/pipelines/review-merge/duplicate']]);
  assert.deepEqual(JSON.parse(dup.requests[0]!.body), { id: 'copy', name: 'Copy' });
});

test('the file\'s landing goes with its steps: create, update (null removes it) and propose', async () => {
  const landed = join(process.env.TIMON_HOME!, 'landed.json');
  const steps = [{ id: 'code', kind: 'code', role: 'code', terminal: true }];
  writeFileSync(landed, JSON.stringify({ steps, landing: { branch: 'job', finish: 'keep' } }));
  const create = await run(['create', '--name', 'Fresh', '--file', landed]);
  assert.equal(create.code, 0, create.stderr);
  assert.deepEqual(JSON.parse(create.requests[0]!.body).landing, { branch: 'job', finish: 'keep' });
  const update = await run(['update', 'sample', '--file', landed]);
  assert.deepEqual(JSON.parse(update.requests[0]!.body), { steps, landing: { branch: 'job', finish: 'keep' } });
  const proposal = await run(['propose', '--rationale', 'why', '--pipeline', 'sample', '--version', '1', '--file', landed]);
  assert.equal(proposal.code, 0, proposal.stderr);
  assert.deepEqual(JSON.parse(proposal.requests[0]!.body).landing, { branch: 'job', finish: 'keep' });
  writeFileSync(landed, JSON.stringify({ steps, landing: null }));
  const removal = await run(['update', 'sample', '--file', landed]);
  assert.equal(JSON.parse(removal.requests[0]!.body).landing, null);
});

test('a refused request names a fixed route, never the id the caller typed', async () => {
  const cases: [string[], string][] = [
    [['get', typed], 'GET /api/kanban/pipelines/:id'],
    [['update', typed, '--name', 'Renamed'], 'PATCH /api/kanban/pipelines/:id'],
    [['duplicate', typed], 'POST /api/kanban/pipelines/:id/duplicate'],
    [['delete', typed], 'DELETE /api/kanban/pipelines/:id'],
    [['rm', typed], 'DELETE /api/kanban/pipelines/:id'],
  ];
  for (const [args, route] of cases) {
    const r = await run(args, 404);
    assert.equal(r.code, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.requests.length, 1, `${args.join(' ')} sent ${JSON.stringify(r.requests)}`);
    assert.ok(r.stderr.includes(`${route} → 404`), `${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.stderr.includes(typed), false, `${args.join(' ')} echoed: ${r.stderr}`);
  }
});

test('a well-formed delete sends one DELETE', async () => {
  for (const sub of ['delete', 'rm']) {
    const r = await run([sub, 'sample']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.requests.map((q) => [q.method, q.url]), [['DELETE', '/api/kanban/pipelines/sample']]);
  }
});
