/**
 * `/api/ui/google/...`, exercised for real (handlers + proxy + a stubbed
 * daemon). Every route reaches its `/api/google/...` twin with the session
 * cookie and never the daemon token, keeps an id inside its path segment, and
 * relays the daemon's refusal of an anonymous request as it is.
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

const params = <T,>(value: T) => ({ params: Promise.resolve(value) });
const json = (body: unknown) => new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
const none = new Request('http://localhost/x');

/** Every route of the page, as the browser calls it. */
async function everyRoute(call: Run, session?: string): Promise<Response[]> {
  const accounts = await import('../app/api/ui/google/accounts/route');
  const account = await import('../app/api/ui/google/accounts/[id]/route');
  const scopes = await import('../app/api/ui/google/accounts/[id]/scopes/route');
  const plugins = await import('../app/api/ui/google/accounts/[id]/plugins/route');
  const grant = await import('../app/api/ui/google/accounts/[id]/plugins/[plugin]/route');
  const consent = await import('../app/api/ui/google/consents/[id]/route');
  const id = { id: 'a1b2/../x' };
  return [
    await call(() => accounts.GET(), session),
    await call(() => accounts.POST(json({ levels: { gmail: 'read' } })), session),
    await call(() => account.GET(none, params(id)), session),
    await call(() => account.DELETE(none, params(id)), session),
    await call(() => scopes.POST(json({}), params(id)), session),
    await call(() => plugins.GET(none, params(id)), session),
    await call(() => grant.DELETE(none, params({ ...id, plugin: 'timon-mail' })), session),
    await call(() => consent.GET(none, params({ id: 'req-1' })), session),
    await call(() => consent.POST(json({ return_path: '/connectors/google' }), params({ id: 'req-1' })), session),
    await call(() => consent.DELETE(none, params({ id: 'req-1' })), session),
  ];
}

test('every Google route reaches its daemon twin with the session cookie, never the daemon token', async () => {
  await withRoutes(async (call, calls) => {
    const answers = await everyRoute(call, 'session-one');
    assert.ok(answers.every((r) => r.status === 200));
    assert.deepEqual(calls.map((c) => `${c.init?.method} ${new URL(c.url).pathname}`), [
      'GET /api/google/accounts',
      'POST /api/google/accounts',
      'GET /api/google/accounts/a1b2%2F..%2Fx',
      'DELETE /api/google/accounts/a1b2%2F..%2Fx',
      'POST /api/google/accounts/a1b2%2F..%2Fx/scopes',
      'GET /api/google/accounts/a1b2%2F..%2Fx/plugins',
      'DELETE /api/google/accounts/a1b2%2F..%2Fx/plugins/timon-mail',
      'GET /api/google/consents/req-1',
      'POST /api/google/consents/req-1',
      'DELETE /api/google/consents/req-1',
    ]);
    for (const entry of calls) {
      const headers = new Headers(entry.init?.headers);
      assert.equal(headers.get('cookie'), 'timon_session=session-one');
      assert.equal(headers.get('authorization'), null, 'the daemon token is never forwarded by the proxy');
    }
  });
});

test('an anonymous request carries neither cookie nor token, and the daemon refusal comes back as it is', async () => {
  await withRoutes(async (call, calls) => {
    const answers = await everyRoute(call);
    assert.ok(answers.every((r) => r.status === 401), answers.map((r) => r.status).join(','));
    for (const entry of calls) {
      const headers = new Headers(entry.init?.headers);
      assert.equal(headers.get('cookie'), null);
      assert.equal(headers.get('authorization'), null);
    }
  }, () => Response.json({ error: 'unauthorized' }, { status: 401 }));
});
