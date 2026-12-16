import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL, ComputerLease, ComputerLocks, SCREEN, windowLock } from './computer-use-locks.js';

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('two windows are held at once, one window by one command at a time', async () => {
  const locks = new ComputerLocks();
  const a = await locks.acquire([windowLock('1')]);
  await locks.acquire([windowLock('2')]);
  let second = false;
  const waiting = locks.acquire([windowLock('1')]).then((release) => { second = true; return release; });
  await tick();
  assert.equal(second, false);
  a();
  (await waiting)();
  assert.equal(second, true);
});

test('everything waits for what is held, and what comes after it waits its turn, unless it conflicts with nothing ahead', async () => {
  const locks = new ComputerLocks();
  const order: string[] = [];
  const screen = await locks.acquire([SCREEN]);
  const all = locks.acquire([ALL]).then((release) => { order.push('all'); return release; });
  const window = locks.acquire([windowLock('1')]).then((release) => { order.push('window'); return release; });
  await tick();
  assert.deepEqual(order, [], 'a window does not jump ahead of a waiting person\'s gesture');
  screen();
  (await all)();
  (await window)();
  assert.deepEqual(order, ['all', 'window']);
  // A waiter that conflicts with nothing ahead of it passes.
  const held = await locks.acquire([windowLock('1')]);
  const blocked = locks.acquire([windowLock('1')]);
  const free = await locks.acquire([windowLock('2')]);
  free();
  held();
  (await blocked)();
  assert.equal(locks.busy, 0);
});

test('a lease widens by letting go first, and drops everything at the end', async () => {
  const locks = new ComputerLocks();
  const lease = new ComputerLease(locks);
  await lease.hold([windowLock('1')]);
  await lease.hold([windowLock('1')]);
  assert.equal(locks.busy, 1);
  await lease.hold([SCREEN]);
  assert.equal(locks.busy, 1, 'one set: the window and the screen');
  let other = false;
  const waiting = locks.acquire([windowLock('1')]).then((release) => { other = true; release(); });
  await tick();
  assert.equal(other, false, 'the window is still held');
  lease.drop();
  await waiting;
  assert.equal(locks.busy, 0);
});
