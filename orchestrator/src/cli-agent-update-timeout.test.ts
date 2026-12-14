/**
 * The CLI used to wait indefinitely on a pipe or on an incomplete daemon reply.
 *
 * HTTP witness on `127.0.0.1:0`, never the daemon of the machine.
 */
import http from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));
const UPDATE = ['agent', 'update', 'a', '--model', 'new'];
const QUICK_UPDATE = [...UPDATE, '--timeout', '1'];

interface Seen { method: string; url: string; body: string }

async function run(
  args: string[],
  { stdin = '', stall }: { stdin?: string | null; stall?: 'GET' | 'PATCH' | 'POST' } = {},
) {
  const seen: Seen[] = [];
  const server = http.createServer(async (req, res) => {
    req.setEncoding('utf8');
    let body = '';
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method ?? '', url: req.url ?? '', body });
    if (stall === 'GET' && req.method === stall) return;
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.method === stall) {
      // The write reached the daemon, but the client never got a complete reply.
      res.write('{"model":');
      return;
    }
    res.end(JSON.stringify({ name: 'a', model: 'old' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    const env: NodeJS.ProcessEnv = { ...process.env, TIMON_API: `http://127.0.0.1:${port}` };
    delete env.TIMON_API_TOKEN;
    const child = spawn(process.execPath, [TIMON, ...args], { env, stdio: ['pipe', 'ignore', 'pipe'] });
    const guard = setTimeout(() => child.kill('SIGKILL'), 8_000);
    try {
      child.stdin.on('error', () => { /* The CLI may close its end first. */ });
      if (stdin !== null) child.stdin.end(stdin);
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
      const [code, signal] = await once(child, 'close');
      assert.equal(signal, null, `CLI did not exit within the test guard. Stderr: ${stderr}`);
      return { code, stderr, seen };
    } finally {
      clearTimeout(guard);
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

test('a closed empty stdin allows a model-only update', async () => {
  const r = await run(UPDATE);
  assert.equal(r.code, 0, r.stderr);
  const patch = r.seen.find((s) => s.method === 'PATCH');
  assert.ok(patch, 'the config PATCH was sent');
  assert.equal(patch.url, '/api/agents/a/config');
  assert.deepEqual(JSON.parse(patch.body), { model: 'new' });
});

test('a piped prompt is still read', async () => {
  const r = await run(UPDATE, { stdin: 'You are a.\n' });
  assert.equal(r.code, 0, r.stderr);
  const post = r.seen.find((s) => s.method === 'POST');
  assert.ok(post, 'the full upsert was sent');
  const body = JSON.parse(post.body) as { system_prompt: string; config: { model: string } };
  assert.equal(body.system_prompt, 'You are a.\n');
  assert.equal(body.config.model, 'new');
});

test('an unfinished model update reply names the timeout and suggests checking the saved config', async () => {
  const r = await run(QUICK_UPDATE, { stall: 'PATCH' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /did not answer PATCH \/api\/agents\/a\/config within 1 s/);
  assert.match(r.stderr, /Check the agent configuration before retrying/);
  assert.deepEqual(r.seen.map(({ method }) => method), ['GET', 'PATCH']);
});

test('an unanswered agent lookup exits with a clear timeout', async () => {
  const r = await run(QUICK_UPDATE, { stall: 'GET' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /did not answer GET \/api\/agents\/a within 1 s/);
  assert.deepEqual(r.seen.map(({ method }) => method), ['GET']);
});

test('an unfinished prompt update reply also times out', async () => {
  const r = await run(QUICK_UPDATE, { stdin: 'You are a.\n', stall: 'POST' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /did not answer POST \/api\/agents within 1 s/);
  assert.deepEqual(r.seen.map(({ method }) => method), ['GET', 'POST']);
});

test('a stdin pipe left open fails before any write', async () => {
  const r = await run(QUICK_UPDATE, { stdin: null });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /stdin did not close within 1 s/);
  assert.deepEqual(r.seen.map(({ method }) => method), ['GET']);
});

test('missing and out-of-range timeouts are refused before contacting the daemon', async () => {
  for (const timeout of [['--timeout'], ['--timeout=0'], ['--timeout=2147484']]) {
    const r = await run([...UPDATE, ...timeout]);
    assert.equal(r.code, 64);
    assert.match(r.stderr, /--timeout expects a whole number of seconds/);
    assert.deepEqual(r.seen, []);
  }
});
