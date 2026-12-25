import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { loadRequestScope } from './next-request-scope-test';

(globalThis as unknown as { AsyncLocalStorage: unknown }).AsyncLocalStorage = AsyncLocalStorage;

type Call = { url: string; init: RequestInit };

async function routes() {
  return {
    list: await import('../app/api/ui/kanban/pipelines/route'),
    one: await import('../app/api/ui/kanban/pipelines/[id]/route'),
    duplicate: await import('../app/api/ui/kanban/pipelines/[id]/duplicate/route'),
  };
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });

/**
 * The Kanban pipelines proxy: each verb reaches its daemon route, the id is
 * encoded, and only the session cookie crosses — never a bearer the browser
 * sent, never the daemon token.
 */
test('kanban pipelines: every verb reaches its daemon route with the session cookie only', async (ctx) => {
  const requestAsyncStorage = await loadRequestScope();
  const { list, one, duplicate } = await routes();
  const calls: Call[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ ok: true });
  });
  const store = {
    headers: new Headers({ authorization: 'Bearer untrusted' }),
    cookies: { get: (name: string) => (name === 'timon_session' ? { value: 'session' } : undefined) },
  } as never;
  await requestAsyncStorage.run(store, async () => {
    await list.GET(new Request('http://localhost/'));
    await list.POST(new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ name: 'Mine', steps: [] }) }));
    await one.GET(new Request('http://localhost/'), params('full'));
    await one.PATCH(new Request('http://localhost/', { method: 'PATCH', body: JSON.stringify({ name: 'Renamed', version: 2 }) }), params('mine'));
    await one.DELETE(new Request('http://localhost/'), params('../x'));
    await duplicate.POST(new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ name: 'Copy' }) }), params('code-group'));
  });
  assert.deepEqual(calls.map((c) => [c.init.method, new URL(c.url).pathname]), [
    ['GET', '/api/kanban/pipelines'],
    ['POST', '/api/kanban/pipelines'],
    ['GET', '/api/kanban/pipelines/full'],
    ['PATCH', '/api/kanban/pipelines/mine'],
    ['DELETE', '/api/kanban/pipelines/..%2Fx'],
    ['POST', '/api/kanban/pipelines/code-group/duplicate'],
  ]);
  assert.deepEqual(JSON.parse(String(calls[3]!.init.body)), { name: 'Renamed', version: 2 });
  for (const call of calls) {
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers.cookie, 'timon_session=session');
    assert.equal(headers.authorization, undefined, 'no bearer crosses the proxy');
  }
});

test('kanban pipelines: an anonymous request carries no identity, so the daemon refuses it', async (ctx) => {
  const requestAsyncStorage = await loadRequestScope();
  const { list } = await routes();
  const calls: Call[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  });
  const store = { headers: new Headers(), cookies: { get: () => undefined } } as never;
  const res = await requestAsyncStorage.run(store, () => list.GET(new Request('http://localhost/')));
  assert.equal(res.status, 401);
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.authorization, undefined);
});

test('kanban pipelines: a malformed JSON body is refused with 400 and never forwarded; an empty one means defaults', async (ctx) => {
  const requestAsyncStorage = await loadRequestScope();
  const { list, one, duplicate } = await routes();
  const calls: Call[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ ok: true });
  });
  const store = {
    headers: new Headers(),
    cookies: { get: (name: string) => (name === 'timon_session' ? { value: 'session' } : undefined) },
  } as never;
  const garbled = () => new Request('http://localhost/', { method: 'POST', body: '{"name": "sk_sentinel' });
  await requestAsyncStorage.run(store, async () => {
    for (const res of [
      await duplicate.POST(garbled(), params('full')),
      await list.POST(garbled()),
      await one.PATCH(new Request('http://localhost/', { method: 'PATCH', body: '{oops' }), params('mine')),
    ]) {
      assert.equal(res.status, 400);
      const text = await res.text();
      assert.ok(!text.includes('sk_sentinel'), 'the refusal never repeats the body');
    }
    assert.equal(calls.length, 0, 'nothing reaches the daemon');
    await duplicate.POST(new Request('http://localhost/', { method: 'POST' }), params('full'));
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), {});
});

/**
 * The step library proxy: each verb reaches its daemon route, the id is
 * encoded, only a version number crosses in the query, and only the session
 * cookie crosses — never a bearer the browser sent; a garbled body never
 * leaves the app.
 */
test('kanban step library: every verb reaches its daemon route with the session cookie only', async (ctx) => {
  const requestAsyncStorage = await loadRequestScope();
  const list = await import('../app/api/ui/kanban/steps/route');
  const one = await import('../app/api/ui/kanban/steps/[id]/route');
  const duplicate = await import('../app/api/ui/kanban/steps/[id]/duplicate/route');
  const calls: Call[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ ok: true });
  });
  const store = {
    headers: new Headers({ authorization: 'Bearer untrusted' }),
    cookies: { get: (name: string) => (name === 'timon_session' ? { value: 'session' } : undefined) },
  } as never;
  await requestAsyncStorage.run(store, async () => {
    await list.GET();
    await list.POST(new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ name: 'Audit', executor: 'agent', kind: 'review' }) }));
    await one.GET(new Request('http://localhost/api/ui/kanban/steps/review'), params('review'));
    await one.GET(new Request('http://localhost/api/ui/kanban/steps/audit?version=2&token=secret'), params('audit'));
    await one.GET(new Request('http://localhost/api/ui/kanban/steps/audit?version=two'), params('audit'));
    await one.PATCH(new Request('http://localhost/', { method: 'PATCH', body: JSON.stringify({ instructions: 'x', version: 2 }) }), params('audit'));
    await one.DELETE(new Request('http://localhost/'), params('../x'));
    await duplicate.POST(new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ name: 'Copy' }) }), params('review'));
    const garbled = await list.POST(new Request('http://localhost/', { method: 'POST', body: '{"name": "sk_sentinel' }));
    assert.equal(garbled.status, 400);
    assert.ok(!(await garbled.text()).includes('sk_sentinel'));
  });
  assert.deepEqual(calls.map((c) => { const url = new URL(c.url); return [c.init.method, url.pathname + url.search]; }), [
    ['GET', '/api/kanban/steps'],
    ['POST', '/api/kanban/steps'],
    ['GET', '/api/kanban/steps/review'],
    ['GET', '/api/kanban/steps/audit?version=2'],
    ['GET', '/api/kanban/steps/audit'],
    ['PATCH', '/api/kanban/steps/audit'],
    ['DELETE', '/api/kanban/steps/..%2Fx'],
    ['POST', '/api/kanban/steps/review/duplicate'],
  ]);
  assert.deepEqual(JSON.parse(String(calls[5]!.init.body)), { instructions: 'x', version: 2 });
  for (const call of calls) {
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers.cookie, 'timon_session=session');
    assert.equal(headers.authorization, undefined, 'no bearer crosses the proxy');
  }
});

test('kanban step library: an anonymous request carries no identity, so the daemon refuses it', async (ctx) => {
  const requestAsyncStorage = await loadRequestScope();
  const list = await import('../app/api/ui/kanban/steps/route');
  const calls: Call[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  });
  const store = { headers: new Headers(), cookies: { get: () => undefined } } as never;
  const res = await requestAsyncStorage.run(store, () => list.GET());
  assert.equal(res.status, 401);
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.authorization, undefined);
});

/**
 * A person's step: the list, the form and the closing reach their daemon
 * routes with the session cookie only, the id encoded; a garbled body never
 * leaves the app, and an anonymous request carries no identity.
 */
test('person\'s steps: every verb reaches its daemon route with the session cookie only', async (ctx) => {
  const requestAsyncStorage = await loadRequestScope();
  const list = await import('../app/api/ui/kanban/human-steps/route');
  const one = await import('../app/api/ui/kanban/human-steps/[id]/route');
  const close = await import('../app/api/ui/kanban/human-steps/[id]/close/route');
  const calls: Call[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ ok: true });
  });
  const store = {
    headers: new Headers({ authorization: 'Bearer untrusted' }),
    cookies: { get: (name: string) => (name === 'timon_session' ? { value: 'session' } : undefined) },
  } as never;
  await requestAsyncStorage.run(store, async () => {
    await list.GET();
    await one.GET(new Request('http://localhost/'), params('../x'));
    await close.POST(new Request('http://localhost/', { method: 'POST', body: JSON.stringify({ output: { decision: 'ok' } }) }), params('s-1'));
    const garbled = await close.POST(new Request('http://localhost/', { method: 'POST', body: '{"output": "sk_sentinel' }), params('s-1'));
    assert.equal(garbled.status, 400);
    assert.ok(!(await garbled.text()).includes('sk_sentinel'));
  });
  assert.deepEqual(calls.map((c) => [c.init.method, new URL(c.url).pathname]), [
    ['GET', '/api/kanban/human-steps'],
    ['GET', '/api/kanban/human-steps/..%2Fx'],
    ['POST', '/api/kanban/human-steps/s-1/close'],
  ]);
  assert.deepEqual(JSON.parse(String(calls[2]!.init.body)), { output: { decision: 'ok' } });
  for (const call of calls) {
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers.cookie, 'timon_session=session');
    assert.equal(headers.authorization, undefined, 'no bearer crosses the proxy');
  }

  calls.length = 0;
  const anonymous = { headers: new Headers(), cookies: { get: () => undefined } } as never;
  await requestAsyncStorage.run(anonymous, () => list.GET());
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.authorization, undefined);
});

test('pipeline extensions: the proxy reaches the daemon route with the session cookie only', async (ctx) => {
  const requestAsyncStorage = await loadRequestScope();
  const extensions = await import('../app/api/ui/kanban/pipeline-extensions/route');
  const calls: Call[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ kinds: [], proofs: [] });
  });
  const store = {
    headers: new Headers({ authorization: 'Bearer untrusted' }),
    cookies: { get: (name: string) => (name === 'timon_session' ? { value: 'session' } : undefined) },
  } as never;
  await requestAsyncStorage.run(store, () => extensions.GET());
  assert.deepEqual(calls.map((c) => [c.init.method, new URL(c.url).pathname]), [['GET', '/api/kanban/pipeline-extensions']]);
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.cookie, 'timon_session=session');
  assert.equal(headers.authorization, undefined, 'no bearer crosses the proxy');
});

test('kanban pipelines: the list forwards an agent name and a project slug, and nothing else from the query', async (ctx) => {
  const requestAsyncStorage = await loadRequestScope();
  const { list } = await routes();
  const calls: string[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown) => {
    calls.push(String(url));
    return Response.json({ pipelines: [] });
  });
  const store = {
    headers: new Headers(),
    cookies: { get: (name: string) => (name === 'timon_session' ? { value: 'session' } : undefined) },
  } as never;
  await requestAsyncStorage.run(store, async () => {
    await list.GET(new Request('http://localhost/api/ui/kanban/pipelines?project=acme&token=secret'));
    await list.GET(new Request('http://localhost/api/ui/kanban/pipelines?project=../etc'));
    await list.GET(new Request('http://localhost/api/ui/kanban/pipelines?agent=acme.coder'));
    await list.GET(new Request('http://localhost/api/ui/kanban/pipelines?agent=../x&project=acme'));
  });
  assert.deepEqual(calls.map((u) => { const url = new URL(u); return url.pathname + url.search; }), [
    '/api/kanban/pipelines?project=acme',
    '/api/kanban/pipelines',
    '/api/kanban/pipelines?agent=acme.coder',
    '/api/kanban/pipelines?project=acme',
  ]);
});

/**
 * A project's pipeline adjustments: each verb reaches its daemon route with
 * the slug and id encoded and the session cookie only; a garbled body never
 * leaves the app; an anonymous request carries no identity.
 */
test('pipeline adjustments: every verb reaches its daemon route with the session cookie only', async (ctx) => {
  const requestAsyncStorage = await loadRequestScope();
  const list = await import('../app/api/ui/kanban/projects/[slug]/pipeline-adjustments/route');
  const one = await import('../app/api/ui/kanban/projects/[slug]/pipeline-adjustments/[id]/route');
  const calls: Call[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ ok: true });
  });
  const store = {
    headers: new Headers({ authorization: 'Bearer untrusted' }),
    cookies: { get: (name: string) => (name === 'timon_session' ? { value: 'session' } : undefined) },
  } as never;
  const at = (slug: string, id?: string) => ({ params: Promise.resolve({ slug, id: id ?? '' }) });
  await requestAsyncStorage.run(store, async () => {
    await list.GET(new Request('http://localhost/'), at('shop'));
    await one.GET(new Request('http://localhost/'), at('shop', 'flow'));
    await one.PUT(new Request('http://localhost/', { method: 'PUT', body: JSON.stringify({ steps: { write: { instructions: 'x' } } }) }), at('shop', 'flow'));
    await one.DELETE(new Request('http://localhost/'), at('../x', 'a/b'));
    const garbled = await one.PUT(new Request('http://localhost/', { method: 'PUT', body: '{"steps": "sk_sentinel' }), at('shop', 'flow'));
    assert.equal(garbled.status, 400);
    assert.ok(!(await garbled.text()).includes('sk_sentinel'));
  });
  assert.deepEqual(calls.map((c) => [c.init.method, new URL(c.url).pathname]), [
    ['GET', '/api/kanban/projects/shop/pipeline-adjustments'],
    ['GET', '/api/kanban/projects/shop/pipeline-adjustments/flow'],
    ['PUT', '/api/kanban/projects/shop/pipeline-adjustments/flow'],
    ['DELETE', '/api/kanban/projects/..%2Fx/pipeline-adjustments/a%2Fb'],
  ]);
  assert.deepEqual(JSON.parse(String(calls[2]!.init.body)), { steps: { write: { instructions: 'x' } } });
  for (const call of calls) {
    const headers = call.init.headers as Record<string, string>;
    assert.equal(headers.cookie, 'timon_session=session');
    assert.equal(headers.authorization, undefined, 'no bearer crosses the proxy');
  }
});

test('pipeline adjustments: an anonymous request carries no identity, so the daemon refuses it', async (ctx) => {
  const requestAsyncStorage = await loadRequestScope();
  const one = await import('../app/api/ui/kanban/projects/[slug]/pipeline-adjustments/[id]/route');
  const calls: Call[] = [];
  ctx.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  });
  const store = { headers: new Headers(), cookies: { get: () => undefined } } as never;
  const res = await requestAsyncStorage.run(store, () => one.PUT(
    new Request('http://localhost/', { method: 'PUT', body: JSON.stringify({ steps: {} }) }),
    { params: Promise.resolve({ slug: 'shop', id: 'flow' }) },
  ));
  assert.equal(res.status, 401);
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.cookie, undefined);
  assert.equal(headers.authorization, undefined);
});
