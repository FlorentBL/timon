import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { relayIncomingWrite, relayToDaemon } from './mcp-relay';

const LIMIT = 4 * 1024 * 1024;
const PATH = '/oauth/register';
const URL = `http://127.0.0.1${PATH}`;

function request(body: ReadableStream<Uint8Array>, headers?: HeadersInit): Request {
  const options = { method: 'POST', body, headers, duplex: 'half' };
  return new Request(URL, options);
}

test('an oversized Content-Length is refused before the relay reads the body', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 502 }));
  let pulled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled = true;
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  }, { highWaterMark: 0 });
  const response = await relayToDaemon(request(body, { 'content-length': String(LIMIT + 1) }), PATH);
  assert.equal(response.status, 413);
  assert.equal(pulled, false);
  assert.equal(upstream.mock.callCount(), 0);
});

test('a chunked body is canceled as soon as it crosses 4 MiB', async () => {
  const chunk = new Uint8Array(1024 * 1024);
  let pulled = 0;
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(chunk);
      if (++pulled === 6) controller.close();
    },
    cancel() { canceled = true; },
  }, { highWaterMark: 0 });
  const response = await relayToDaemon(request(body), PATH);
  assert.equal(response.status, 413);
  assert.equal(pulled, 5);
  assert.equal(canceled, true);
});

test('a body of exactly 4 MiB is relayed with its bytes and without the session cookie', async (t) => {
  const first = new Uint8Array(LIMIT / 2).fill(1);
  const second = new Uint8Array(LIMIT / 2).fill(2);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(first);
      controller.enqueue(second);
      controller.close();
    },
  });
  const upstream = t.mock.method(globalThis, 'fetch',
    async (..._args: Parameters<typeof fetch>) => new Response(null, { status: 201 }));
  const response = await relayToDaemon(request(body, {
    'content-length': String(LIMIT), cookie: 'timon_session=private', host: 'box.example',
  }), PATH);
  assert.equal(response.status, 201);
  assert.equal(upstream.mock.callCount(), 1);
  const [, forwarded] = upstream.mock.calls[0]!.arguments;
  assert.deepEqual(forwarded?.body, Uint8Array.from(Buffer.concat([first, second])));
  assert.equal(new Headers(forwarded?.headers).get('cookie'), null);
  assert.equal(new Headers(forwarded?.headers).get('x-forwarded-host'), 'box.example');
});

test('the HTTP relay answers an unfinished upload with 413 and closes the connection', async () => {
  const server = http.createServer((req, res) => {
    const handled = relayIncomingWrite(req, res);
    if (!handled) { res.writeHead(404).end(); return; }
    void handled.catch((error: unknown) => res.destroy(error as Error));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    for (const [path, headers] of [
      [PATH, { 'content-length': String(LIMIT + 1) }],
      ['/mcp', { 'transfer-encoding': 'chunked' }],
    ] as const) {
      const req = http.request({ host: '127.0.0.1', port, path, method: 'POST', headers, signal: AbortSignal.timeout(2000) });
      try {
        const reply = once(req, 'response');
        req.flushHeaders();
        if (path === '/mcp') req.write(Buffer.alloc(LIMIT + 1));
        const [response] = await reply as [http.IncomingMessage];
        response.resume();
        await once(response, 'end');
        assert.equal(response.statusCode, 413);
        assert.equal(response.headers.connection, 'close');
      } finally {
        req.destroy();
      }
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
