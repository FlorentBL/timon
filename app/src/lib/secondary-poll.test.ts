/**
 * The repeated read of a list: one at a time, a missed tick read as soon as
 * the slow read ends, nothing read behind the Settings window, and an
 * immediate read when it closes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { registerSettingsOverlay, startSecondaryPoll } from './secondary-poll';

const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

test('one read at a time; a tick missed during a slow read is read right after it', async () => {
  let started = 0;
  let inFlight = 0;
  let most = 0;
  const release: (() => void)[] = [];
  const stop = startSecondaryPoll(async () => {
    started += 1;
    inFlight += 1;
    most = Math.max(most, inFlight);
    await new Promise<void>((r) => { release.push(r); });
    inFlight -= 1;
  }, 20);
  try {
    assert.equal(started, 1, 'the first read is immediate');
    await sleep(70);
    assert.equal(started, 1, 'no second read while the first is in flight');
    release.shift()!();
    await sleep(5);
    assert.equal(started, 2, 'the owed read runs as soon as the slow one ends');
    assert.equal(most, 1);
  } finally {
    stop();
    for (const r of release) r();
  }
});

test('Settings open over the page: no read, the read in flight is dropped, one read on close', async () => {
  let started = 0;
  const signals: AbortSignal[] = [];
  const stop = startSecondaryPoll(async (signal) => {
    started += 1;
    signals.push(signal);
    await sleep(1);
  }, 15);
  try {
    assert.equal(started, 1);
    const close = registerSettingsOverlay();
    assert.equal(signals[0]!.aborted, true, 'the read in flight is dropped');
    await sleep(60);
    assert.equal(started, 1, 'nothing is read behind the window');
    close();
    assert.equal(started, 2, 'closing reads at once');
    close();
    await sleep(5);
    assert.equal(started, 2, 'a second close changes nothing');
  } finally {
    stop();
  }
});

test('stopped: the read in flight is aborted and no other starts', async () => {
  let started = 0;
  let signal: AbortSignal | null = null;
  const stop = startSecondaryPoll(async (s) => {
    started += 1;
    signal = s;
    await sleep(50);
  }, 10);
  stop();
  assert.equal((signal as AbortSignal | null)?.aborted, true);
  await sleep(40);
  assert.equal(started, 1);
});
