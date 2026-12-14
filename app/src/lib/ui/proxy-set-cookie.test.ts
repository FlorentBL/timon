/**
 * #354 — the daemon re-issues `timon_session` (sliding renewal) on ONE response.
 * Whichever proxy carries that response must hand the cookie to the browser.
 */
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

(globalThis as unknown as { AsyncLocalStorage: unknown }).AsyncLocalStorage = AsyncLocalStorage;

const COOKIE = 'timon_session=renewed; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800';
const server = createServer((req, res) => {
  const type = req.url?.startsWith('/sse') ? 'text/event-stream'
    : req.url?.startsWith('/doc') ? 'text/html'
      : req.url?.startsWith('/img') ? 'image/png' : 'application/json';
  const extra = req.url?.startsWith('/doc')
    ? { 'content-security-policy': "sandbox; default-src 'none'" } : {};
  res.writeHead(200, { 'content-type': type, 'set-cookie': [COOKIE, 'other=1; Path=/'], ...extra });
  res.write(type === 'application/json' ? '{}' : 'x');
  if (type !== 'text/event-stream') res.end();
});
let proxy!: typeof import('./proxy');

test.before(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  process.env.ORCHESTRATOR_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  proxy = await import('./proxy');
});
test.after(() => {
  server.closeAllConnections();
  server.close();
});

function assertRelayed(res: Response): void {
  assert.deepEqual(res.headers.getSetCookie(), [COOKIE, 'other=1; Path=/']);
}

test('the SSE proxy relays the renewed session cookie', async () => {
  const res = await proxy.proxySse('/sse', new Request('http://app/api/ui/stream'));
  assertRelayed(res);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  await res.body?.cancel();
});

test('the media, binary and document proxies relay it too', async () => {
  const req = new Request('http://app/x');
  assertRelayed(await proxy.proxyMedia('/img', req));
  assertRelayed(await proxy.proxyBinary('/img'));
  assertRelayed(await proxy.proxyUiDocument('/doc'));
});

test('withUpstreamCookies copies the daemon cookies onto a hand-made response', async () => {
  const upstream = await proxy.relay('/json', {});
  assertRelayed(proxy.withUpstreamCookies(new Response('ok'), upstream));
});
