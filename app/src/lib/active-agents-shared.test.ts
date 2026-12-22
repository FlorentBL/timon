/**
 * The shared reader of the agents' states: one read at a time, a state
 * event that lands during a read is read again right after it, a burst asks
 * for one read only, and nothing is read once the last subscriber has left.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

test('a permission raised while a slow read is in flight is read right after it, once', async () => {
  const sources: Source[] = [];
  const globals = globalThis as Record<string, unknown>;
  class Source extends EventTarget {
    static CLOSED = 2;
    readyState = 1;
    constructor(readonly url: string) { super(); sources.push(this); }
    close() { this.readyState = Source.CLOSED; }
  }
  const savedFetch = globalThis.fetch;
  globals.window = {};
  globals.EventSource = Source;
  // Each read waits to be answered: the test decides what the daemon says and when.
  const pending: Array<(agents: unknown[]) => void> = [];
  let reads = 0;
  globalThis.fetch = (async () => {
    reads += 1;
    const agents = await new Promise<unknown[]>((resolve) => { pending.push(resolve); });
    return Response.json({ agents, computed_at: Date.now() });
  }) as typeof fetch;
  try {
    const { subscribeActiveAgents, readActiveAgents } = await import('./active-agents');
    let notified = 0;
    const stop = subscribeActiveAgents(() => { notified += 1; });
    assert.equal(reads, 1, 'the first subscriber reads at once');
    const stream = sources[0]!;

    // The read is slow; a permission card is raised meanwhile, twice over.
    stream.dispatchEvent(new MessageEvent('permission_request', { data: '{}' }));
    stream.dispatchEvent(new MessageEvent('turn_complete', { data: '{}' }));
    assert.equal(reads, 1, 'never two reads at once');
    pending.shift()!([{ name: 'sable', state: 'thinking' }]);
    await sleep(5);
    assert.equal(reads, 2, 'the events that came during the read ask for one more read');
    pending.shift()!([{ name: 'sable', state: 'awaiting_permission' }]);
    await sleep(5);
    assert.equal(readActiveAgents()[0]?.state, 'awaiting_permission', 'the permission is shown without waiting for the next tick');
    assert.equal(notified, 2);
    assert.equal(reads, 2, 'no read owed any more');

    // The same answer twice: subscribers are not woken for nothing.
    stream.dispatchEvent(new MessageEvent('permission_resolved', { data: '{}' }));
    assert.equal(reads, 3);
    pending.shift()!([{ name: 'sable', state: 'awaiting_permission' }]);
    await sleep(5);
    assert.equal(notified, 2, 'an unchanged answer wakes nobody');

    // An event during a read, then the last subscriber leaves: nothing more is read.
    stream.dispatchEvent(new MessageEvent('mission_complete', { data: '{}' }));
    assert.equal(reads, 4);
    stream.dispatchEvent(new MessageEvent('mission_complete', { data: '{}' }));
    stop();
    pending.shift()!([]);
    await sleep(5);
    assert.equal(reads, 4, 'no read for a store nobody listens to');
  } finally {
    globalThis.fetch = savedFetch;
    for (const resolve of pending) resolve([]);
    delete globals.window;
    delete globals.EventSource;
  }
});
