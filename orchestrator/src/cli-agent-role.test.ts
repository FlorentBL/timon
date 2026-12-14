/**
 * `timon agent create|update --role`: an agent created from a terminal without
 * a role is stamped `orchestrator` by the daemon, and then passes for its
 * project's pilot. The flag lets a coder or a reviewer say what it is.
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

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-cli-agent-role-test-'));

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));

type Sent = { method: string; url: string; body: Record<string, unknown> };

/** Runs the CLI against a stub that knows the agent `existing` only. */
function run(args: string[]): Promise<{ code: number | null; sent: Sent[]; stderr: string }> {
  const sent: Sent[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer | string) => { raw += String(c); });
    req.on('end', () => {
      if (req.method === 'GET') {
        const known = req.url === '/api/agents/existing';
        res.writeHead(known ? 200 : 404, { 'content-type': 'application/json' });
        res.end(JSON.stringify(known ? { name: 'existing', backend: 'claude' } : { error: 'agent not found' }));
        return;
      }
      sent.push({ method: req.method ?? '', url: req.url ?? '', body: raw ? JSON.parse(raw) as Record<string, unknown> : {} });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      const env = { ...process.env, TIMON_API: `http://127.0.0.1:${port}`, TIMON_RESOURCE_GUARD_ENABLED: '0' };
      delete env.TIMON_API_TOKEN;
      delete env.TIMON_MISSION_ID;
      const child = spawn(process.execPath, [TIMON, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (c: Buffer | string) => { stderr += String(c); });
      child.on('error', reject);
      child.on('close', (code) => server.close(() => resolve({ code, sent, stderr })));
    });
  });
}

test('agent create sends the role it is given', async () => {
  const r = await run(['agent', 'create', 'acme-reviewer', '--project', 'acme', '--role', 'reviewer', '--prompt-file', fileURLToPath(import.meta.url)]);
  assert.equal(r.code, 0, r.stderr);
  const post = r.sent.find((s) => s.method === 'POST' && s.url === '/api/agents');
  assert.deepEqual((post?.body.config as Record<string, unknown> | undefined)?.role, 'reviewer');
});

test('agent update changes the role alone', async () => {
  const r = await run(['agent', 'update', 'existing', '--role', 'coder']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.sent, [{ method: 'PATCH', url: '/api/agents/existing/config', body: { role: 'coder' } }]);
});
