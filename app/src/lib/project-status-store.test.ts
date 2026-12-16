import { strict as assert } from 'node:assert';
import { afterEach, test } from 'node:test';
import { createProjectStatusStore } from './project-status-store';

type Project = { slug: string; running: boolean };

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const reply = (items: Project[]) => new Response(JSON.stringify({ items }));
const makeStore = () => createProjectStatusStore<Project>({
  url: '/status',
  read: (body) => (body as { items?: Project[] }).items ?? null,
  pollMs: 60_000,
});

test('a state set while a read is in flight survives the older answer', async () => {
  let release!: (response: Response) => void;
  globalThis.fetch = () => new Promise<Response>((resolve) => { release = resolve; });
  const store = makeStore();
  store.resetForTests([{ slug: 'a', running: false }, { slug: 'b', running: false }]);
  const pending = store.refresh();
  store.set({ slug: 'a', running: true });
  release(reply([{ slug: 'a', running: false }, { slug: 'b', running: true }]));
  await pending;
  assert.equal(store.get('a')?.running, true);
  assert.equal(store.get('b')?.running, true, 'the rest of the answer is applied');
});

test('with no write in flight, the answer replaces the list and drops absent projects', async () => {
  globalThis.fetch = async () => reply([{ slug: 'a', running: false }]);
  const store = makeStore();
  store.resetForTests([{ slug: 'a', running: true }, { slug: 'gone', running: true }]);
  await store.refresh();
  assert.equal(store.get('a')?.running, false);
  assert.equal(store.get('gone'), null);
});

test('a write before the read was sent does not outlive the answer', async () => {
  globalThis.fetch = async () => reply([{ slug: 'a', running: false }]);
  const store = makeStore();
  store.set({ slug: 'a', running: true });
  await store.refresh();
  assert.equal(store.get('a')?.running, false);
});

test('two refreshes at once send one request', async () => {
  let requests = 0;
  globalThis.fetch = async () => { requests++; return reply([]); };
  const store = makeStore();
  await Promise.all([store.refresh(), store.refresh()]);
  assert.equal(requests, 1);
});
