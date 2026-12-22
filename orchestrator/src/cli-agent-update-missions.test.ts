/**
 * `timon agent update` says what it did to the agent's running missions, and
 * restarts them only with `--restart-missions`.
 *
 * HTTP witness on `127.0.0.1:0`, never the daemon of the machine; its answers
 * carry the counters the daemon sends (`_killed`, `_deferred`).
 */
import http from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));

interface Seen { method: string; url: string; body: string }

async function run(args: string[], counters: Record<string, number>, stdin = '') {
  const seen: Seen[] = [];
  const server = http.createServer(async (req, res) => {
    req.setEncoding('utf8');
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method ?? '', url: req.url ?? '', body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ name: 'a', model: 'old', ...(req.method === 'GET' ? {} : counters) }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    const env: NodeJS.ProcessEnv = { ...process.env, TIMON_API: `http://127.0.0.1:${port}` };
    delete env.TIMON_API_TOKEN;
    const child = spawn(process.execPath, [TIMON, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const guard = setTimeout(() => child.kill('SIGKILL'), 8_000);
    try {
      child.stdin.on('error', () => { /* The CLI may close its end first. */ });
      child.stdin.end(stdin);
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
      const [code, signal] = await once(child, 'close');
      assert.equal(signal, null, `CLI did not exit within the test guard. Stderr: ${stderr}`);
      return { code, stdout, stderr, seen };
    } finally {
      clearTimeout(guard);
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

const UPDATE = ['agent', 'update', 'a', '--permission-mode', 'auto'];

test('by default no restart is asked, and stderr says the running missions keep running', async () => {
  const r = await run(UPDATE, { _killed: 0, _deferred: 2, _restart_pending: 0 });
  assert.equal(r.code, 0, r.stderr);
  const patch = r.seen.find((s) => s.method === 'PATCH');
  assert.deepEqual(JSON.parse(patch!.body), { permission_mode: 'auto' });
  assert.match(r.stderr, /2 running missions of this agent keep running; the change applies at their next start/);
  assert.match(r.stderr, /--restart-missions/);
  assert.doesNotMatch(r.stderr, /restarted/);
  assert.equal((JSON.parse(r.stdout) as { _deferred: number })._deferred, 2, 'stdout stays the daemon answer');
});

test('--restart-missions is sent, and stderr says how many were restarted', async () => {
  const r = await run([...UPDATE, '--restart-missions'], { _killed: 1, _deferred: 0, _restart_pending: 0 });
  assert.equal(r.code, 0, r.stderr);
  const patch = r.seen.find((s) => s.method === 'PATCH');
  assert.deepEqual(JSON.parse(patch!.body), { permission_mode: 'auto', restart_missions: true });
  assert.match(r.stderr, /restarted 1 running mission of this agent/);
  assert.doesNotMatch(r.stderr, /keep running/);
});

test('with a prompt, the full upsert carries the same field', async () => {
  const r = await run([...UPDATE, '--restart-missions'], { _killed: 0, _deferred: 0, _restart_pending: 0 }, 'You are a.\n');
  assert.equal(r.code, 0, r.stderr);
  const post = r.seen.find((s) => s.method === 'POST');
  assert.equal((JSON.parse(post!.body) as { restart_missions?: boolean }).restart_missions, true);
});

test('no running mission: nothing is said', async () => {
  const r = await run(UPDATE, { _killed: 0, _deferred: 0, _restart_pending: 0 });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
});

// @ts-expect-error: plain .mjs module, no declarations.
const { handlers, tools } = await import('../bin/mcp-tools-agents.mjs') as {
  handlers: Record<string, (args: Record<string, unknown>, ctx: { call: (m: string, p: string, b?: unknown) => Promise<unknown> }) => Promise<Record<string, unknown>>>;
  tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>;
};

test('the MCP tool agent_update has the same opt-in and reports the counts', async () => {
  assert.ok('restart_missions' in tools.find((t) => t.name === 'agent_update')!.inputSchema.properties);
  const sent: unknown[] = [];
  const call = async (method: string, _path: string, body?: unknown) => {
    if (method === 'PATCH') { sent.push(body); return { _killed: 0, _deferred: 3, _restart_pending: 0 }; }
    return { name: 'a' };
  };
  const quiet = await handlers.agent_update!({ name: 'a', permission_mode: 'auto' }, { call });
  assert.deepEqual(sent[0], { permission_mode: 'auto' });
  assert.equal(quiet.deferred, 3);
  assert.equal(quiet.restarted, 0);
  await handlers.agent_update!({ name: 'a', permission_mode: 'auto', restart_missions: true }, { call });
  assert.deepEqual(sent[1], { permission_mode: 'auto', restart_missions: true });
});
