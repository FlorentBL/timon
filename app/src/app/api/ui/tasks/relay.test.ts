/**
 * The task list relay (`route.ts`): only the list's known filters reach the
 * daemon, and a `view` it does not know is refused here instead of being
 * dropped, which would answer the whole board to a caller that asked for less.
 */
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

(globalThis as unknown as { AsyncLocalStorage: unknown }).AsyncLocalStorage = AsyncLocalStorage;

const seen: string[] = [];
const daemon = createServer((req, res) => {
  seen.push(req.url ?? '');
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ tasks: [] }));
});

type Get = (req: Request) => Promise<Response>;
let GET: Get;

test.before(async () => {
  await new Promise<void>((done) => daemon.listen(0, '127.0.0.1', () => done()));
  process.env.ORCHESTRATOR_URL = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`;
  // Under the test loader a module can arrive as its namespace or wrapped in `default`.
  const m = await import('./route') as { default?: { GET: Get }; GET?: Get };
  GET = (m.default?.GET ?? m.GET) as Get;
});

test.after(() => { daemon.closeAllConnections(); daemon.close(); });

const ask = (query: string) => GET(new Request(`http://localhost/api/ui/tasks${query}`));

test('the known filters and views travel to the daemon, nothing else', async () => {
  seen.length = 0;
  assert.equal((await ask('')).status, 200);
  assert.equal((await ask('?view=deps')).status, 200);
  assert.equal((await ask('?view=queue')).status, 200);
  // The queue rail's read: a daemon that does not know the view still gets the cap.
  assert.equal((await ask('?view=queue&done_limit=1')).status, 200);
  assert.equal((await ask('?done_limit=20&secret=x&done_q=word')).status, 200);
  assert.deepEqual(seen, [
    '/api/tasks', '/api/tasks?view=deps', '/api/tasks?view=queue', '/api/tasks?view=queue&done_limit=1',
    '/api/tasks?done_limit=20&done_q=word',
  ]);
});

test('an unknown view is refused before the daemon is asked', async () => {
  seen.length = 0;
  for (const view of ['board', 'DEPS', '']) {
    const res = await ask(`?view=${view}`);
    assert.equal(res.status, 400, view);
    assert.deepEqual(await res.json(), { error: 'view_invalid' });
  }
  assert.deepEqual(seen, []);
});
