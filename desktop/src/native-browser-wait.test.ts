import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { BrowserAccessibility } from './native-browser-accessibility.js';
import { BrowserWaits } from './native-browser-wait.js';

const noRenderer = async () => assert.fail('Unexpected renderer call');
const ax = new BrowserAccessibility();

test('URL waits are event driven and bounded independently per tab and request', async () => {
  const first = new BrowserWaits();
  const second = new BrowserWaits();
  const controller = new AbortController();
  const params = { condition: 'url', url: '/done', timeout: 1000 };
  const wait = (tab: BrowserWaits, signal?: AbortSignal) => tab.wait(noRenderer, ax, 'owner', '', params, signal);
  const cancelled = assert.rejects(wait(first, controller.signal), /cancelled/);
  const active = wait(first);
  const unrelated = assert.rejects(wait(second), /cancelled/);
  controller.abort();
  first.navigate('/other');
  first.navigate('/done');
  second.cancelAll();
  assert.deepEqual(await active, { ready: 'url' });
  await Promise.all([cancelled, unrelated]);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  await assert.rejects(wait(first, controller.signal), /cancelled/);
  assert.deepEqual(await first.wait(noRenderer, ax, 'owner', '/done', params), { ready: 'url' });
  const limit = Array.from({ length: 8 }, () => assert.rejects(wait(first), /cancelled/));
  await assert.rejects(wait(first), { statusCode: 429 });
  first.cancelAll();
  await Promise.all(limit);
  await assert.rejects(first.wait(noRenderer, ax, 'owner', '', { ...params, timeout: 10 }), { statusCode: 504 });
});

test('the deadline covers setup and a late reply cannot install an observer', async () => {
  const waits = new BrowserWaits();
  const calls: string[] = [];
  const pending = Promise.withResolvers<unknown>();
  const send = async (method: string) => { calls.push(method); return pending.promise; };
  await assert.rejects(waits.wait(send, ax, 'a', '', { condition: 'stable', timeout: 10 }), { statusCode: 504 });
  pending.resolve({ frameTree: { frame: { id: 'main', loaderId: 'document' } } });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['Page.getFrameTree']);
  await assert.rejects(waits.wait(noRenderer, ax, 'a', '', { condition: 'visible', uid: '123' }), /Stale/);
  for (const body of [{ condition: 'enabled' }, { condition: 'gone', uid: '1', selector: 'button' },
    { condition: 'stable', stableMs: 0 }, { condition: 'url', url: 'ok', timeout: 60001 }]) {
    await assert.rejects(waits.wait(noRenderer, ax, 'a', '', body), { statusCode: 400 });
  }
});
