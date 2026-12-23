/**
 * `/api/ui/marketplace/*`, exercised for real (handlers + proxy + a stubbed
 * daemon). Every allowed path reaches its `/api/marketplace/*` twin with the
 * session cookie and never the daemon token; a path off the list, an id
 * outside the catalog grammar or a query the route does not read never leaves
 * the app; an anonymous request gets the daemon's refusal as it is.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { loadRequestScope } from './next-request-scope-test';

type Call = { url: string; init?: RequestInit };
type Run = <T>(fn: () => Promise<T>, session?: string) => Promise<T>;

async function withRoutes(work: (call: Run, calls: Call[]) => Promise<void>, answer: () => Response = () => Response.json({ ok: true })): Promise<void> {
  const oldAsync = Object.getOwnPropertyDescriptor(globalThis, 'AsyncLocalStorage');
  Object.defineProperty(globalThis, 'AsyncLocalStorage', { value: AsyncLocalStorage, configurable: true });
  const requestScope = await loadRequestScope();
  const previousFetch = globalThis.fetch;
  const oldToken = process.env.TIMON_DAEMON_TOKEN;
  process.env.TIMON_DAEMON_TOKEN = 'must-never-be-forwarded';
  const calls: Call[] = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return answer(); };
  const call: Run = (fn, session) => requestScope.run(
    { headers: new Headers(), cookies: { get: (name: string) => (name === 'timon_session' && session ? { value: session } : undefined) } },
    fn,
  );
  try {
    await work(call, calls);
  } finally {
    globalThis.fetch = previousFetch;
    if (oldToken === undefined) delete process.env.TIMON_DAEMON_TOKEN; else process.env.TIMON_DAEMON_TOKEN = oldToken;
    if (oldAsync) Object.defineProperty(globalThis, 'AsyncLocalStorage', oldAsync);
    else delete (globalThis as Record<string, unknown>).AsyncLocalStorage;
  }
}

const params = (path?: string[]) => ({ params: Promise.resolve(path ? { path } : {}) });
const get = (search = '') => new Request(`http://localhost/api/ui/marketplace${search}`);
const post = (body?: unknown) => new Request('http://localhost/x', {
  method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
});
const put = (body: unknown) => new Request('http://localhost/x', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

async function allowed(call: Run, session?: string): Promise<Response[]> {
  const route = await import('../app/api/ui/marketplace/[[...path]]/route');
  return [
    await call(() => route.GET(get(), params()), session),
    await call(() => route.GET(get('?q=notes&channel=beta&limit=20&offset=0&token=x'), params(['plugins'])), session),
    await call(() => route.GET(get(), params(['plugins', 'acme-notes'])), session),
    await call(() => route.GET(get(), params(['plugins', 'acme-notes', 'versions'])), session),
    await call(() => route.GET(get('?v=1.2.0-beta.1'), params(['plugins', 'acme-notes', 'readme'])), session),
    await call(() => route.GET(get(), params(['publishers', 'acme'])), session),
    await call(() => route.GET(get(), params(['updates'])), session),
    await call(() => route.POST(post(), params(['updates', 'check'])), session),
    await call(() => route.POST(post({}), params(['updates', 'acme-notes', 'prepare'])), session),
    await call(() => route.POST(post(), params(['updates', 'acme-notes', 'rollback'])), session),
    await call(() => route.PUT(put({ enabled: true }), params(['updates', 'acme-notes', 'auto'])), session),
  ];
}

test('every allowed path reaches its daemon twin with the session cookie, never the daemon token', async () => {
  await withRoutes(async (call, calls) => {
    const answers = await allowed(call, 'session-one');
    assert.ok(answers.every((r) => r.status === 200), answers.map((r) => r.status).join(','));
    assert.deepEqual(calls.map((c) => {
      const url = new URL(c.url);
      return `${c.init?.method} ${url.pathname}${url.search}`;
    }), [
      'GET /api/marketplace',
      'GET /api/marketplace/plugins?q=notes&channel=beta&limit=20&offset=0',
      'GET /api/marketplace/plugins/acme-notes',
      'GET /api/marketplace/plugins/acme-notes/versions',
      'GET /api/marketplace/plugins/acme-notes/readme?v=1.2.0-beta.1',
      'GET /api/marketplace/publishers/acme',
      'GET /api/marketplace/updates',
      'POST /api/marketplace/updates/check',
      'POST /api/marketplace/updates/acme-notes/prepare',
      'POST /api/marketplace/updates/acme-notes/rollback',
      'PUT /api/marketplace/updates/acme-notes/auto',
    ]);
    for (const entry of calls) {
      const headers = new Headers(entry.init?.headers);
      assert.equal(headers.get('cookie'), 'timon_session=session-one');
      assert.equal(headers.get('authorization'), null, 'the daemon token is never forwarded by the proxy');
    }
    assert.equal(calls.at(-1)?.init?.body, JSON.stringify({ enabled: true }));
  });
});

test('a path off the list, or an id outside the grammar, never leaves the app', async () => {
  await withRoutes(async (call, calls) => {
    const route = await import('../app/api/ui/marketplace/[[...path]]/route');
    const answers = [
      await call(() => route.GET(get(), params(['install'])), 's'),
      await call(() => route.GET(get(), params(['plugins', '../plugins'])), 's'),
      await call(() => route.GET(get(), params(['plugins', 'Acme'])), 's'),
      await call(() => route.GET(get(), params(['plugins', 'acme-notes', 'download'])), 's'),
      await call(() => route.GET(get('?v=latest'), params(['plugins', 'acme-notes', 'readme'])), 's'),
      await call(() => route.GET(get(), params(['publishers', 'a'])), 's'),
      await call(() => route.GET(get(), params(['plugins', 'acme-notes', 'versions', 'x'])), 's'),
      await call(() => route.POST(post({ id: 'acme-notes' }), params(['install'])), 's'),
      await call(() => route.POST(post(), params(['updates', 'acme-notes', 'auto'])), 's'),
      await call(() => route.PUT(put({ enabled: true }), params(['updates', 'acme-notes', 'prepare'])), 's'),
      await call(() => route.POST(post(), params(['updates', 'x/../y', 'rollback'])), 's'),
    ];
    assert.ok(answers.every((r) => r.status === 404), answers.map((r) => r.status).join(','));
    assert.equal(calls.length, 0);
  });
});

test('images: the plugin\'s own paths only, bytes and sandbox headers relayed, never an address', async () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  await withRoutes(async (call, calls) => {
    const route = await import('../app/api/ui/marketplace/[[...path]]/route');
    const icon = await call(() => route.GET(get('?rev=0123456789abcdef&url=https://evil.example'), params(['plugins', 'acme-notes', 'icon'])), 's');
    await call(() => route.GET(get('?rev=../x'), params(['plugins', 'acme-notes', 'screenshots', '2'])), 's');
    await call(() => route.GET(get('?rev=fedcba9876543210'), params(['plugins', 'acme-notes', 'cover'])), 's');
    assert.deepEqual(calls.map((c) => `${new URL(c.url).pathname}${new URL(c.url).search}`), [
      '/api/marketplace/plugins/acme-notes/icon?rev=0123456789abcdef',
      '/api/marketplace/plugins/acme-notes/screenshots/2',
      '/api/marketplace/plugins/acme-notes/cover?rev=fedcba9876543210',
    ]);
    assert.equal(new Headers(calls[0]?.init?.headers).get('authorization'), null);
    assert.deepEqual(new Uint8Array(await icon.arrayBuffer()), bytes);
    assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
    assert.equal(icon.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(icon.headers.get('content-security-policy'), "default-src 'none'; sandbox");

    const off = [['plugins', 'acme-notes', 'screenshots', '10'], ['plugins', 'acme-notes', 'screenshots'], ['plugins', 'Acme', 'icon'], ['plugins', 'acme-notes', 'cover', '1']];
    for (const path of off) assert.equal((await call(() => route.GET(get(), params(path)), 's')).status, 404, path.join('/'));
    assert.equal(calls.length, 3);
  }, () => new Response(bytes, {
    headers: { 'content-type': 'image/svg+xml', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" },
  }));
});

test('a malformed body is refused here; an anonymous request gets the daemon refusal as it is', async () => {
  await withRoutes(async (call, calls) => {
    const route = await import('../app/api/ui/marketplace/[[...path]]/route');
    const bad = new Request('http://localhost/x', { method: 'PUT', body: '{nope' });
    assert.equal((await call(() => route.PUT(bad, params(['updates', 'acme-notes', 'auto'])), 's')).status, 400);
    assert.equal(calls.length, 0);
    const answers = await allowed(call);
    assert.ok(answers.every((r) => r.status === 401), answers.map((r) => r.status).join(','));
    for (const entry of calls) {
      const headers = new Headers(entry.init?.headers);
      assert.equal(headers.get('cookie'), null);
      assert.equal(headers.get('authorization'), null);
    }
  }, () => Response.json({ error: 'unauthorized' }, { status: 401 }));
});
