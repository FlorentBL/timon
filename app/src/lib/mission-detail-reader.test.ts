import test from 'node:test';
import assert from 'node:assert/strict';
import { createMissionDetailReader } from './mission-detail-reader';

const flush = () => new Promise<void>((done) => setImmediate(done));
const answer = (id: string, n = 1) => Response.json({ id, events: [{ type: 'text', timestamp: n }] });
function setup(id = 'A', timeoutMs = 60_000) {
  const calls: { url: string; signal?: AbortSignal | null; resolve: (r: Response) => void; reject: (e: Error) => void }[] = [];
  const shown: Array<number | null> = [];
  let hidden = false;
  const reader = createMissionDetailReader(id, (data) => shown.push(data?.events[0]?.timestamp ?? null), {
    hidden: () => hidden, timeoutMs,
    read: (input, init) => new Promise<Response>((resolve, reject) => {
      calls.push({ url: String(input), signal: init?.signal, resolve, reject });
    }),
  });
  return { calls, shown, reader, hide: (v: boolean) => { hidden = v; } };
}

test('many list polls while the same detail loads still paint it, then cause one follow-up', async () => {
  const { calls, shown, reader } = setup();
  try {
    for (let i = 0; i < 9; i++) reader.refresh();
    assert.equal(calls.length, 1);
    calls[0]!.resolve(answer('A'));
    await flush();
    assert.deepEqual(shown, [1]);
    assert.equal(calls.length, 2);
    calls[1]!.resolve(answer('A', 2));
    await flush();
    assert.deepEqual(shown, [1, 2]);
    assert.equal(calls.length, 2);
  } finally { reader.dispose(); }
});

test('closing a panel aborts its read and suppresses both late results and queued work', async () => {
  const { calls, shown, reader } = setup();
  reader.refresh(); reader.refresh(); reader.dispose();
  assert.ok(calls[0]!.signal?.aborted);
  calls[0]!.resolve(answer('A')); reader.refresh();
  await flush();
  assert.deepEqual(shown, []);
  assert.equal(calls.length, 1);
});

test('rapid A to B to A never paints an earlier instance or another id', async () => {
  const a = setup(), b = setup('B'), next = setup();
  try {
    a.reader.refresh(); a.reader.dispose(); b.reader.refresh(); b.reader.dispose(); next.reader.refresh();
    a.calls[0]!.resolve(answer('A')); b.calls[0]!.resolve(answer('B')); next.calls[0]!.resolve(answer('B'));
    await flush();
    assert.deepEqual([...a.shown, ...b.shown, ...next.shown], []);
    next.reader.refresh(); next.calls[1]!.resolve(answer('A', 3));
    await flush(); assert.deepEqual(next.shown, [3]);
  } finally { a.reader.dispose(); b.reader.dispose(); next.reader.dispose(); }
});

test('a hidden document skips polls and queued work, and can refresh upon return', async () => {
  const { calls, shown, reader, hide } = setup();
  try {
    reader.refresh(); reader.refresh(); hide(true);
    calls[0]!.resolve(answer('A')); await flush(); reader.refresh();
    assert.equal(calls.length, 1);
    hide(false); reader.refresh();
    calls[1]!.resolve(answer('A', 2)); await flush();
    assert.deepEqual(shown, [1, 2]);
  } finally { reader.dispose(); }
});

test('a refusal or a missing mission clears the visible details', async () => {
  for (const status of [401, 403, 404, 410]) {
    const { calls, shown, reader } = setup();
    try {
      reader.refresh(); calls[0]!.resolve(answer('A')); await flush();
      reader.refresh(); calls[1]!.resolve(new Response(null, {status})); await flush();
      assert.deepEqual(shown, [1, null]);
    } finally { reader.dispose(); }
  }
});

test('a failed fetch, a server error or malformed JSON does not leave a stuck reader', async () => {
  const { calls, shown, reader } = setup('a b?x');
  try {
    reader.refresh(); assert.equal(calls[0]!.url, '/api/ui/missions/a%20b%3Fx');
    calls[0]!.reject(new Error('offline')); await flush();
    reader.refresh(); calls[1]!.resolve(new Response(null, {status:503})); await flush();
    reader.refresh(); calls[2]!.resolve(new Response('{')); await flush();
    reader.refresh(); calls[3]!.resolve(answer('a b?x')); await flush();
    assert.deepEqual(shown, [1]);
  } finally { reader.dispose(); }
});

test('a timeout aborts the read, and a late response is ignored', async () => {
  const { calls, shown, reader } = setup('A', 5);
  try {
    reader.refresh(); await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(calls[0]!.signal?.aborted);
    calls[0]!.resolve(answer('A')); await flush(); assert.deepEqual(shown, []);
  } finally { reader.dispose(); }
});
