/**
 * `timon pipeline` (the legacy templates) keeps working, and says once that
 * it is deprecated. The line goes to stderr only: scripts parse what these
 * commands print on stdout, which stays exactly the daemon's JSON.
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

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-cli-pipeline-deprecation-test-'));

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));
const PIPELINES = [{ id: 'p1', name: 'Legacy' }];

type Run = { code: number | null; stdout: string; stderr: string; urls: string[] };

function run(args: string[]): Promise<Run> {
  const urls: string[] = [];
  const server = http.createServer((req, res) => {
    urls.push(`${req.method} ${req.url}`);
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ pipelines: PIPELINES }));
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      const env = { ...process.env, TIMON_API: `http://127.0.0.1:${port}`, TIMON_RESOURCE_GUARD_ENABLED: '0' };
      delete env.TIMON_API_TOKEN;
      const child = spawn(process.execPath, [TIMON, 'pipeline', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer | string) => { stdout += String(c); });
      child.stderr.on('data', (c: Buffer | string) => { stderr += String(c); });
      child.on('error', reject);
      child.on('close', (code) => server.close(() => resolve({ code, stdout, stderr, urls })));
    });
  });
}

test('timon pipeline list prints the deprecation on stderr and leaves stdout parseable', async () => {
  const r = await run(['list']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.urls, ['GET /api/pipelines']);
  assert.deepEqual(JSON.parse(r.stdout), PIPELINES, 'stdout is the JSON alone');
  assert.equal(r.stdout.includes('deprecated'), false);
  const lines = r.stderr.split('\n').filter((l) => /deprecated/i.test(l));
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], /timon task pipeline/);
});

test('a usage error still says it once, on stderr, and sends nothing', async () => {
  const r = await run(['get']);
  assert.equal(r.code, 64);
  assert.equal(r.stdout, '');
  assert.deepEqual(r.urls, []);
  assert.equal(r.stderr.split('\n').filter((l) => /deprecated/i.test(l)).length, 1, r.stderr);
});
