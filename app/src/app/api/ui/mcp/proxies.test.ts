/**
 * The check, script and scope proxies: what reaches the daemon is the browser's own
 * request, never the daemon token the app process may hold.
 */
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

(globalThis as unknown as { AsyncLocalStorage: unknown }).AsyncLocalStorage = AsyncLocalStorage;

type Seen = { method: string; url: string; headers: IncomingHttpHeaders; body: string };
const seen: Seen[] = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += String(chunk); });
  req.on('end', () => {
    seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'unauthorized' }));
  });
});

let check!: (req: Request) => Promise<Response>;
let script!: (req: Request) => Promise<Response>;
let scope!: (req: Request, props: { params: Promise<{ id: string }> }) => Promise<Response>;

test.before(async () => {
  process.env.TIMON_DAEMON_TOKEN = 'daemon-token-that-must-not-travel';
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  process.env.ORCHESTRATOR_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  ({ POST: check } = await import('./check/route'));
  ({ POST: script } = await import('./script/route'));
  ({ PUT: scope } = await import('./[id]/scope/route'));
});

test.after(() => {
  server.closeAllConnections();
  server.close();
});

const json = (url: string, method: string, body: unknown): Request =>
  new Request(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('an anonymous check reaches the daemon with no credential, and its refusal comes back', async () => {
  seen.length = 0;
  const draft = { transport: { type: 'http', url: 'https://mcp.example.com/mcp' } };
  const res = await check(json('http://localhost/api/ui/mcp/check', 'POST', draft));
  assert.equal(res.status, 401);
  assert.equal(seen[0]!.method, 'POST');
  assert.equal(seen[0]!.url, '/api/mcp/check');
  assert.deepEqual(JSON.parse(seen[0]!.body), draft);
  assert.equal(seen[0]!.headers.authorization, undefined);
});

test('an anonymous script read reaches the daemon with no credential, and its refusal comes back', async () => {
  seen.length = 0;
  const res = await script(json('http://localhost/api/ui/mcp/script', 'POST', { url: 'https://example.com/install.sh' }));
  assert.equal(res.status, 401);
  assert.equal(seen[0]!.url, '/api/mcp/script');
  assert.deepEqual(JSON.parse(seen[0]!.body), { url: 'https://example.com/install.sh' });
  assert.equal(seen[0]!.headers.authorization, undefined);
});

test('the scope goes to the server named, with no credential of the app', async () => {
  seen.length = 0;
  const res = await scope(json('http://localhost/api/ui/mcp/a%20b/scope', 'PUT', { scope: 'all' }), { params: Promise.resolve({ id: 'a b' }) });
  assert.equal(res.status, 401);
  assert.equal(seen[0]!.method, 'PUT');
  assert.equal(seen[0]!.url, '/api/mcp/a%20b/scope');
  assert.equal(seen[0]!.headers.authorization, undefined);
});
