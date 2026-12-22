import assert from 'node:assert/strict';
import test from 'node:test';
import { BOARD_COALESCE_MS, BOARD_POLL_MS, BOARD_TASK_EVENTS, startBoardRefresh } from './board-refresh';

/**
 * The board's reads: a task event reads it soon, a burst once; a slow poll
 * otherwise; nothing while the tab is hidden, one read when it comes back.
 */

function harness() {
  const listeners = new Map<string, (event: MessageEvent) => void>();
  let now = 0;
  let next = 1;
  const once = new Map<number, { at: number; fn: () => void }>();
  const every = new Map<number, { at: number; ms: number; fn: () => void }>();
  let hidden = false;
  let onVisibility: (() => void) | null = null;
  let reads = 0;
  const options = {
    on: (type: string, fn: (event: MessageEvent) => void) => {
      listeners.set(type, fn);
      return () => { listeners.delete(type); };
    },
    timers: {
      set: (fn: () => void, ms: number) => { const id = next++; once.set(id, { at: now + ms, fn }); return id; },
      clear: (id: unknown) => { once.delete(id as number); },
      every: (fn: () => void, ms: number) => { const id = next++; every.set(id, { at: now + ms, ms, fn }); return id; },
      stopEvery: (id: unknown) => { every.delete(id as number); },
    },
    visibility: {
      hidden: () => hidden,
      onChange: (fn: () => void) => { onVisibility = fn; return () => { onVisibility = null; }; },
    },
  };
  return {
    options,
    reload: () => { reads += 1; },
    emit: (type: string) => listeners.get(type)?.({ data: '{}' } as MessageEvent),
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...once.entries()].map(([id, t]) => ({ id, at: t.at, run: () => { once.delete(id); t.fn(); } }))
          .concat([...every.values()].map((t) => ({ id: -1, at: t.at, run: () => { t.at += t.ms; t.fn(); } })))
          .filter((t) => t.at <= end)
          .sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = due.at;
        due.run();
      }
      now = end;
    },
    setHidden(value: boolean) { hidden = value; onVisibility?.(); },
    get reads() { return reads; },
    get listening() { return listeners.size; },
    get timers() { return once.size + every.size; },
  };
}

test('a burst of task events is one read, after a short wait', () => {
  const h = harness();
  const stop = startBoardRefresh(h.reload, h.options);
  assert.equal(h.listening, BOARD_TASK_EVENTS.length);
  h.emit('task_done');
  h.emit('task_started');
  h.emit('task_blocked');
  assert.equal(h.reads, 0, 'no read before the wait');
  h.advance(BOARD_COALESCE_MS);
  assert.equal(h.reads, 1);
  h.emit('task_done');
  h.advance(BOARD_COALESCE_MS);
  assert.equal(h.reads, 2);
  stop();
});

test('the slow poll reads in front, never every 5 seconds', () => {
  const h = harness();
  const stop = startBoardRefresh(h.reload, h.options);
  h.advance(BOARD_POLL_MS - 1);
  assert.equal(h.reads, 0);
  h.advance(1);
  assert.equal(h.reads, 1);
  h.advance(BOARD_POLL_MS * 2);
  assert.equal(h.reads, 3);
  assert.ok(BOARD_POLL_MS >= 30_000);
  stop();
});

test('a hidden tab reads nothing, then once when shown again', () => {
  const h = harness();
  const stop = startBoardRefresh(h.reload, h.options);
  h.setHidden(true);
  h.advance(BOARD_POLL_MS * 5);
  h.emit('task_done');
  h.advance(BOARD_COALESCE_MS);
  assert.equal(h.reads, 0);
  h.setHidden(false);
  assert.equal(h.reads, 1, 'what it missed, read once');
  h.setHidden(true);
  h.setHidden(false);
  assert.equal(h.reads, 1, 'nothing missed, nothing read');
  stop();
});

test('stop drops the stream, the poll and a read still waiting', () => {
  const h = harness();
  const stop = startBoardRefresh(h.reload, h.options);
  h.emit('task_done');
  stop();
  assert.equal(h.listening, 0);
  assert.equal(h.timers, 0);
  h.advance(BOARD_POLL_MS * 2);
  h.setHidden(false);
  assert.equal(h.reads, 0);
});
