/**
 * Opening `/chat` sent `/api/ui/auth/me` eight times and most other reads
 * twice; the duplicates queued in front of the conversation. What this locks:
 * overlapping identical reads leave as ONE request, and nothing settled is
 * ever replayed (a read after a save or a login reaches the daemon).
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { AGENTS_LIST_URL, announceAgentsChanged } from '@/lib/agents-changed';
import { sharedGet } from '@/lib/shared-read';

test('overlapping identical reads share one request, each caller owns its body', async (t) => {
  let calls = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((done) => { release = done; });
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    await gate;
    return Response.json({ user: { id: 'u1' } });
  });
  const reads = Promise.all([sharedGet('/api/ui/auth/me'), sharedGet('/api/ui/auth/me'), sharedGet('/api/ui/auth/me')]);
  release();
  const [a, b, c] = await reads;
  assert.equal(calls, 1);
  assert.deepEqual(await a.json(), { user: { id: 'u1' } });
  assert.deepEqual(await b.json(), { user: { id: 'u1' } });
  assert.deepEqual(await c.json(), { user: { id: 'u1' } });
});

test('a settled read is never replayed, and distinct urls never share', async (t) => {
  const seen: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return Response.json({ n: seen.length });
  });
  await sharedGet('/api/ui/projects');
  await sharedGet('/api/ui/projects');
  await Promise.all([sharedGet('/api/ui/skills'), sharedGet('/api/ui/skills?cwd=x')]);
  assert.deepEqual(seen, ['/api/ui/projects', '/api/ui/projects', '/api/ui/skills', '/api/ui/skills?cwd=x']);
});

test('a failed read is not kept: the next one asks again', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (calls === 1) throw new TypeError('offline');
    return new Response(null, { status: 503 });
  });
  await assert.rejects(sharedGet('/api/ui/mcp'));
  assert.equal((await sharedGet('/api/ui/mcp')).status, 503);
  assert.equal(calls, 2);
});

// Every view that lists the agents mounts its own read; a page opening five of
// them sent `/api/ui/agents` five times, each one a full read of the agents
// folder by the daemon.
test('concurrent agent-list reads leave as one request; a caller that aborts stops only its own wait', async (t) => {
  let calls = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((done) => { release = done; });
  t.mock.method(globalThis, 'fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls++;
    assert.equal(init?.signal, undefined, 'the shared read is never tied to one caller');
    await gate;
    return Response.json({ agents: [{ name: 'Zeus' }] });
  });
  const leaving = new AbortController();
  const left = sharedGet(AGENTS_LIST_URL, { signal: leaving.signal });
  const staying = [sharedGet(AGENTS_LIST_URL), sharedGet(AGENTS_LIST_URL, { signal: new AbortController().signal })];
  leaving.abort();
  await assert.rejects(left, { name: 'AbortError' });
  release();
  for (const read of await Promise.all(staying)) assert.deepEqual(await read.json(), { agents: [{ name: 'Zeus' }] });
  assert.equal(calls, 1);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(sharedGet(AGENTS_LIST_URL, { signal: aborted.signal }), { name: 'AbortError' });
  assert.equal(calls, 1, 'an aborted caller sends nothing');
});

test('a change to the agent list stops sharing the read already in flight', async (t) => {
  const answers = [{ agents: [] }, { agents: [{ name: 'Atlas' }] }];
  const gates: (() => void)[] = [];
  t.mock.method(globalThis, 'fetch', async () => {
    const answer = answers[gates.length]!;
    await new Promise<void>((done) => gates.push(done));
    return Response.json(answer);
  });
  const before = sharedGet(AGENTS_LIST_URL);
  await Promise.resolve();
  announceAgentsChanged();
  const after = sharedGet(AGENTS_LIST_URL);
  await Promise.resolve();
  for (const open of gates) open();
  assert.deepEqual(await (await before).json(), { agents: [] });
  assert.deepEqual(await (await after).json(), { agents: [{ name: 'Atlas' }] }, 'read again after the change');
});
