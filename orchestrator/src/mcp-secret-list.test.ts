/**
 * `secret_list` (shim MCP) relays to `GET /api/secrets/effective` — the daemon
 * answers for the mission its token names — and hands back names, usage, origin
 * and reasons, never an id or a value, with what to do in each case.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const MCP = fileURLToPath(new URL('../bin/timon-mcp.mjs', import.meta.url));

type Reply = { result?: { isError?: boolean; content?: Array<{ text: string }>; tools?: Array<{ name: string; description: string; inputSchema: { properties: Record<string, unknown> } }> } };

function rpc(base: string, request: Record<string, unknown>, missionId?: string): Promise<Reply> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TIMON_HOME: mkdtempSync(join(tmpdir(), 'timon-mcp-secret-list-')),
    TIMON_API_TOKEN: 'test-token',
    TIMON_ORCH_URL: base,
  };
  delete env.TIMON_TRACE_ID;
  delete env.TIMON_MISSION_ID;
  if (missionId) env.TIMON_MISSION_ID = missionId;
  const child = spawn(process.execPath, [MCP], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('MCP timeout')); }, 5000);
    const lines = readline.createInterface({ input: child.stdout });
    lines.on('line', (line) => { clearTimeout(timer); child.kill(); lines.close(); resolve(JSON.parse(line)); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, ...request }) + '\n');
  });
}

const EFFECTIVE = {
  effective: [
    { name: 'GITHUB_TOKEN', secret_id: 'sid-1', usage: 'inject', via: 'project', shadowed: [], configured: true, expired: false, expires_at: 1900000000000, last_used_at: 5 },
    { name: 'SHOP_API_KEY', secret_id: 'sid-2', usage: 'broker', via: 'agent', shadowed: [], configured: true, expired: false, expires_at: null, last_used_at: null },
  ],
  not_received: [
    { name: 'STAGING_KEY', secret_id: 'sid-3', usage: 'inject', reason: 'backend_condition', backends: ['opencode'], configured: true, expires_at: null },
  ],
};

async function withDaemon(fn: (base: string, seen: Array<{ method: string; url: string }>) => Promise<void>) {
  const seen: Array<{ method: string; url: string }> = [];
  const server = http.createServer((req, res) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '' });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(EFFECTIVE));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen); } finally { server.close(); }
}

test('secret_list is listed, takes no argument and says what to do in each case', async () => {
  await withDaemon(async (base) => {
    const list = await rpc(base, { method: 'tools/list' });
    const tool = list.result!.tools!.find((t) => t.name === 'secret_list');
    assert.ok(tool, 'secret_list must be advertised');
    assert.deepEqual(Object.keys(tool.inputSchema.properties), [], 'the daemon decides the target from the token: nothing to pass');
    for (const hint of ['secret_request', 'secret exec', 'timon_http_call', 'not_received', 'never a value']) {
      assert.ok(tool.description.toLowerCase().includes(hint.toLowerCase()), `the description does not mention ${hint}`);
    }
  });
});

test('secret_list returns names, usage, origin and reasons — no id, no value, no other project', async () => {
  await withDaemon(async (base, seen) => {
    const reply = await rpc(base, { method: 'tools/call', params: { name: 'secret_list', arguments: {} } }, 'm1');
    assert.deepEqual(seen.map((s) => `${s.method} ${s.url}`), ['GET /api/secrets/effective'], 'no target in the query: the token names it');
    const text = reply.result!.content![0]!.text;
    const out = JSON.parse(text) as { secrets: Array<Record<string, unknown>>; not_received: Array<Record<string, unknown>>; next: string };
    assert.deepEqual(out.secrets, [
      { name: 'GITHUB_TOKEN', usage: 'variable', via: 'project', expires_at: 1900000000000 },
      { name: 'SHOP_API_KEY', usage: 'broker', via: 'agent', expires_at: null },
    ]);
    assert.deepEqual(out.not_received, [{ name: 'STAGING_KEY', usage: 'variable', reason: 'backend_condition', backends: ['opencode'], expires_at: null }]);
    assert.ok(!/sid-\d/.test(text), 'a secret id came out');
    assert.match(out.next, /secret_request/);
    assert.match(out.next, /timon secret exec/);
  });
});

test('secret_list only works inside a mission', async () => {
  await withDaemon(async (base, seen) => {
    const reply = await rpc(base, { method: 'tools/call', params: { name: 'secret_list', arguments: {} } });
    assert.equal(reply.result!.isError, true);
    assert.equal(seen.length, 0);
  });
});
