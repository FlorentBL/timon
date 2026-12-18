/**
 * The shared states of the agents belong to one account: a page that mounts
 * paints the last known ones at once, which is right for the same account and
 * must never show another account's, even for a moment.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

test('the last known states are kept for the same account and forgotten on a switch', async () => {
  const globals = globalThis as Record<string, unknown>;
  class Source extends EventTarget {
    static CLOSED = 2;
    readyState = 1;
    constructor(readonly url: string) { super(); }
    close() { this.readyState = Source.CLOSED; }
  }
  const savedFetch = globalThis.fetch;
  globals.window = {};
  globals.EventSource = Source;
  const pending: Array<(agents: unknown[]) => void> = [];
  let reads = 0;
  globalThis.fetch = (async () => {
    reads += 1;
    const agents = await new Promise<unknown[]>((resolve) => { pending.push(resolve); });
    return Response.json({ agents, computed_at: Date.now() });
  }) as typeof fetch;
  try {
    const { announceAccount } = await import('./account-change');
    const { subscribeActiveAgents, readActiveAgents } = await import('./active-agents');
    announceAccount('alex');

    // Alex's states are read, then the page goes away and comes back.
    let stop = subscribeActiveAgents(() => {});
    pending.shift()!([{ name: 'sable', state: 'thinking' }]);
    await sleep(5);
    stop();
    assert.equal(readActiveAgents()[0]?.name, 'sable', 'the same account keeps its last known states');
    stop = subscribeActiveAgents(() => {});
    assert.equal(readActiveAgents()[0]?.name, 'sable', 'a page that mounts again paints them at once');
    pending.shift()!([{ name: 'sable', state: 'thinking' }]);
    await sleep(5);

    // A read for Alex is on its way when Indigo signs in.
    let notified = 0;
    stop();
    stop = subscribeActiveAgents(() => { notified += 1; });
    const before = reads;
    announceAccount('indigo');
    assert.deepEqual(readActiveAgents(), [], 'the other account sees none of the previous states');
    assert.equal(notified, 1, 'the mounted page is told to repaint empty');
    pending.shift()!([{ name: 'sable', state: 'awaiting_permission' }]);
    await sleep(5);
    assert.deepEqual(readActiveAgents(), [], 'an answer read for the previous account is dropped');
    assert.equal(reads, before + 1, 'the new account is read right after');
    pending.shift()!([{ name: 'cannelle', state: 'thinking' }]);
    await sleep(5);
    assert.deepEqual(readActiveAgents().map((a) => a.name), ['cannelle'], 'the new account shows its own states');
    stop();
  } finally {
    globalThis.fetch = savedFetch;
    for (const resolve of pending) resolve([]);
    delete globals.window;
    delete globals.EventSource;
  }
});
