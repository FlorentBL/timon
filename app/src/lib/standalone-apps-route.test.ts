/**
 * `GET /api/ui/standalone-apps`, the read of a standalone app's window, run
 * for real (handler + proxy + a stubbed daemon): the person's session goes to
 * the daemon, never the daemon token; an anonymous request gets the daemon's
 * 401; a daemon that does not answer is a JSON 502 the window reads as
 * "reconnecting", not an error page.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { loadRequestScope } from './next-request-scope-test';

type Call = { url: string; init?: RequestInit };

type Run = <T>(session: string | undefined, fn: () => Promise<T>) => Promise<T>;

async function withRoute(work: (
  get: (session?: string) => Promise<Response>,
  calls: Call[],
  setUpstream: (fn: () => Response | Promise<Response>) => void,
  run: Run,
) => Promise<void>): Promise<void> {
  const oldAsync = Object.getOwnPropertyDescriptor(globalThis, 'AsyncLocalStorage');
  Object.defineProperty(globalThis, 'AsyncLocalStorage', { value: AsyncLocalStorage, configurable: true });
  const scope = await loadRequestScope();
  const { GET } = await import('../app/api/ui/standalone-apps/route');
  const previousFetch = globalThis.fetch;
  const oldToken = process.env.TIMON_DAEMON_TOKEN;
  process.env.TIMON_DAEMON_TOKEN = 'must-never-be-forwarded';
  const calls: Call[] = [];
  let upstream: () => Response | Promise<Response> = () => Response.json({ eligible: [], apps: [] });
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return upstream(); };
  const run: Run = (session, fn) => scope.run(
    { headers: new Headers(), cookies: { get: (name: string) => (name === 'timon_session' && session ? { value: session } : undefined) } },
    fn,
  );
  const get = (session?: string): Promise<Response> => run(session, () => GET());
  try {
    await work(get, calls, (fn) => { upstream = fn; }, run);
  } finally {
    globalThis.fetch = previousFetch;
    if (oldToken === undefined) delete process.env.TIMON_DAEMON_TOKEN; else process.env.TIMON_DAEMON_TOKEN = oldToken;
    if (oldAsync) Object.defineProperty(globalThis, 'AsyncLocalStorage', oldAsync);
    else delete (globalThis as Record<string, unknown>).AsyncLocalStorage;
  }
}

test('the person\'s session reaches the daemon\'s route, and nothing else does', async () => {
  await withRoute(async (get, calls) => {
    const response = await get('session-one');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { eligible: [], apps: [] });
    assert.equal(calls.length, 1);
    assert.ok(new URL(calls[0]!.url).pathname === '/api/standalone-apps', calls[0]!.url);
    assert.equal(calls[0]!.init?.method, 'GET');
    const headers = new Headers(calls[0]!.init?.headers);
    assert.equal(headers.get('cookie'), 'timon_session=session-one');
    assert.equal(headers.get('authorization'), null, 'the daemon token is never forwarded by the proxy');
  });
});

test('an anonymous request is refused by the daemon, and the refusal passes through', async () => {
  await withRoute(async (get, calls, setUpstream) => {
    setUpstream(() => Response.json({ error: 'unauthorized' }, { status: 401 }));
    const response = await get();
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'unauthorized' });
    assert.equal(new Headers(calls[0]!.init?.headers).get('cookie'), null);
  });
});

test('a daemon that does not answer is a JSON 502, never an error page', async () => {
  await withRoute(async (get, _calls, setUpstream) => {
    setUpstream(() => { throw new TypeError('fetch failed'); });
    const response = await get('session-one');
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { error: 'daemon_unreachable' });
  });
});

const APP_ID = 'app_0123456789abcdef';
const json = (method: string, body: unknown) => new Request('http://timon.localhost/x', {
  method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const params = (id: string) => ({ params: Promise.resolve({ id }) });

test('install, rename, uninstall and logo drafts relay the session and the body to their daemon route', async () => {
  const list = await import('../app/api/ui/standalone-apps/route');
  const one = await import('../app/api/ui/standalone-apps/[id]/route');
  const drafts = await import('../app/api/ui/standalone-apps/logo-drafts/route');
  await withRoute(async (_get, calls, setUpstream, run) => {
    setUpstream(() => Response.json({ ok: true }));
    const cases: [string, string, () => Promise<Response>, unknown][] = [
      ['POST', '/api/standalone-apps', () => list.POST(json('POST', { pluginId: 'acme-mail', name: 'Mail' })), { pluginId: 'acme-mail', name: 'Mail' }],
      ['PATCH', `/api/standalone-apps/${APP_ID}`, () => one.PATCH(json('PATCH', { name: 'Post' }), params(APP_ID)), { name: 'Post' }],
      ['DELETE', `/api/standalone-apps/${APP_ID}`, () => one.DELETE(new Request('http://timon.localhost/x', { method: 'DELETE' }), params(APP_ID)), undefined],
      ['POST', '/api/standalone-apps/logo-drafts', () => drafts.POST(json('POST', { pluginId: 'acme-mail', style: 'flat' })), { pluginId: 'acme-mail', style: 'flat' }],
    ];
    for (const [method, path, call, body] of cases) {
      calls.length = 0;
      const response = await run('session-one', call);
      assert.equal(response.status, 200, path);
      assert.equal(calls.length, 1);
      assert.equal(new URL(calls[0]!.url).pathname, path);
      assert.equal(calls[0]!.init?.method, method);
      const headers = new Headers(calls[0]!.init?.headers);
      assert.equal(headers.get('cookie'), 'timon_session=session-one');
      assert.equal(headers.get('authorization'), null, 'the daemon token is never forwarded by the proxy');
      assert.deepEqual(body === undefined ? undefined : JSON.parse(String(calls[0]!.init?.body)), body);
    }
  });
});

test('an uninstall the daemon answers with its bodiless 204 is a 204, never daemon_unreachable', async () => {
  const one = await import('../app/api/ui/standalone-apps/[id]/route');
  await withRoute(async (_get, calls, setUpstream, run) => {
    setUpstream(() => new Response(null, { status: 204 }));
    const response = await run('session-one', () => one.DELETE(new Request('http://timon.localhost/x', { method: 'DELETE' }), params(APP_ID)));
    assert.equal(response.status, 204);
    assert.equal(response.body, null);
    assert.equal(calls.length, 1);
  });
});

test('a path that is not an app id never reaches the daemon; a refusal and a silent daemon pass through as JSON', async () => {
  const one = await import('../app/api/ui/standalone-apps/[id]/route');
  const list = await import('../app/api/ui/standalone-apps/route');
  await withRoute(async (_get, calls, setUpstream, run) => {
    for (const id of ['../users', 'app_SHORT', `${APP_ID}/x`]) {
      const response = await run('session-one', () => one.PATCH(json('PATCH', { name: 'X' }), params(id)));
      assert.equal(response.status, 404);
      assert.equal((await response.json() as { code: string }).code, 'standalone_app_unknown');
    }
    assert.equal(calls.length, 0);

    setUpstream(() => Response.json({ error: 'unauthorized' }, { status: 401 }));
    assert.equal((await run(undefined, () => list.POST(json('POST', { pluginId: 'acme-mail' })))).status, 401);

    setUpstream(() => { throw new TypeError('fetch failed'); });
    const down = await run('session-one', () => one.DELETE(new Request('http://timon.localhost/x', { method: 'DELETE' }), params(APP_ID)));
    assert.equal(down.status, 502);
    assert.deepEqual(await down.json(), { error: 'daemon_unreachable' });
  });
});
