import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { beginBrowserCdp, noteBrowserQueueExit, timeBrowserCommand } from './native-browser-click-timing.js';

test('click timings isolate overlapping lanes, ignore untrusted labels and omit page and error data', async (t) => {
  const previous = process.env.TIMON_BROWSER_CLICK_TIMING;
  t.after(() => {
    if (previous === undefined) delete process.env.TIMON_BROWSER_CLICK_TIMING;
    else process.env.TIMON_BROWSER_CLICK_TIMING = previous;
  });
  const logs: string[] = [];
  t.mock.method(console, 'error', (line: string) => logs.push(line));
  const run = (clickTimingId: string, type: string, fail = false) =>
    timeBrowserCommand({ clickTimingId, action: 'input', url: 'secret' }, async () => {
      await Promise.resolve();
      noteBrowserQueueExit();
      const end = beginBrowserCdp('Input.dispatchMouseEvent', type);
      await Promise.resolve();
      end?.(!fail);
      if (fail) throw new Error('secret');
    });
  delete process.env.TIMON_BROWSER_CLICK_TIMING;
  const a = randomUUID(), b = randomUUID();
  await run(a, 'mouseMoved');
  process.env.TIMON_BROWSER_CLICK_TIMING = '1';
  await run('secret', 'mouseMoved');
  assert.equal(logs.length, 0);
  await Promise.all([run(a, 'mousePressed'), assert.rejects(run(b, 'secret', true), /secret/)]);
  assert.doesNotMatch(logs.join(''), /secret/);
  assert.deepEqual(logs.map(line => {
    const { clickId, cdp, ok, queueMs, ms } = JSON.parse(line);
    assert.ok(ms >= queueMs && queueMs >= 0);
    return [clickId, cdp.length, cdp[0].method, ok];
  }), [[a, 1, 'mousePressed', true], [b, 1, 'Input.dispatchMouseEvent', false]]);
});
