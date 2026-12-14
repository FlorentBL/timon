import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentHalo, HALO_IDLE_MS } from '../src/agents/halo.js';
import { createAgentTools } from '../src/agents/tools.js';

/** A debugger that records which page script ran (by function name) and with what arguments, and fake timers. */
function rig({ mascotFor, failInPage = false } = {}) {
  const ran = [];
  const cdp = {
    watch: async () => {}, dialog: () => null, dialogError: () => null,
    inPage: async (tabId, func, ...args) => { if (failInPage) throw new Error('cannot script'); ran.push({ tabId, fn: func.name, args }); return func.name === 'pageText' ? { title: 't', url: 'https://a.test/', text: 'x', total: 1 } : true; },
    frames: async () => ({ mainId: 'f', list: [{ id: 'f', parentId: null, url: 'https://a.test/', origin: 'https://a.test', name: '', sessionId: null, rootId: 'f' }] }),
    send: async (tabId, method) => {
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { pageX: 0, pageY: 0, clientWidth: 800, clientHeight: 600 } };
      if (method === 'Runtime.evaluate') return { result: { value: 1 } };
      if (method === 'Page.captureScreenshot') { ran.push({ tabId, fn: 'captureScreenshot' }); return { data: 'abc' }; }
      return {};
    },
  };
  const timers = [];
  const setTimer = (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; };
  const clearTimer = (t) => { if (t) t.cleared = true; };
  const halo = createAgentHalo({ cdp, label: (a) => `${a} is using this tab`, mascotFor, setTimer, clearTimer });
  return { ran, cdp, timers, halo };
}
const lastTimer = (timers) => timers.filter((t) => !t.cleared).at(-1);

test('the halo is drawn with the agent\'s name and mascot, and kept rather than redrawn', async () => {
  const mascot = ['svg', {}];
  const { ran, halo } = rig({ mascotFor: async () => mascot });
  await halo.show('Ada', 5);
  await halo.show('Ada', 5);
  const [first] = ran;
  assert.equal(first.fn, 'haloFn');
  assert.deepEqual(first.args[0], { on: true, keep: true, label: 'Ada is using this tab', mascot });
  assert.equal(ran.length, 2);
});

test('a mascot that cannot be drawn does not stop the halo', async () => {
  const { ran, halo } = rig({ mascotFor: async () => { throw new Error('no offscreen'); } });
  await halo.show('Ada', 5);
  assert.equal(ran[0].args[0].mascot, undefined);
  assert.equal(ran[0].args[0].on, true);
});

test('the halo comes off after the idle delay, and every command restarts that delay', async () => {
  const { ran, timers, halo } = rig();
  await halo.show('Ada', 5);
  assert.equal(lastTimer(timers).ms, HALO_IDLE_MS);
  assert.ok(HALO_IDLE_MS < 30_000, 'before the debugger detaches');
  const first = lastTimer(timers);
  await halo.show('Ada', 5);
  assert.equal(first.cleared, true, 'a new command restarts the delay');
  lastTimer(timers).fn();
  await new Promise((r) => setImmediate(r));
  const off = ran.at(-1);
  assert.equal(off.fn, 'haloFn');
  assert.equal(off.args[0].on, false);
});

test('a page the debugger cannot script gets no halo and no error', async () => {
  const { halo, timers } = rig({ failInPage: true });
  await halo.show('Ada', 5);
  assert.equal(timers.length, 0);
});

test('the halo is hidden while a screenshot is taken and shown again, even when the capture fails', async () => {
  const { ran, halo } = rig();
  await halo.hidden(5, async () => ran.push({ fn: 'capture' }));
  assert.deepEqual(ran.map((r) => r.fn === 'haloVisibleFn' ? r.args[0].visible : r.fn), [false, 'capture', true]);
  await assert.rejects(halo.hidden(5, async () => { throw new Error('boom'); }), /boom/);
  assert.equal(ran.at(-1).args[0].visible, true);
});

function toolsRig() {
  const r = rig({ mascotFor: async () => ['svg', {}] });
  const tabsApi = { onRemoved: { addListener() {} }, onUpdated: { addListener() {}, removeListener() {} }, get: async (id) => ({ id, url: 'https://a.test/', status: 'complete', title: 't' }), update: async () => {} };
  const own = { id: 5, url: 'https://a.test/', title: 't', active: true };
  const sessions = {
    resolve: async (agent, id) => { if (agent !== 'Ada' || (id !== undefined && id !== 5)) throw new Error(`Tab ${id} does not belong to ${agent}.`); return own; },
    live: async () => ({ entry: {}, tabs: [own] }),
  };
  let blocked = false;
  const access = { check: async () => { if (blocked) throw new Error('blocked'); } };
  const tools = createAgentTools({ sessions, access, cdp: r.cdp, halo: r.halo, chromeApi: { tabs: tabsApi }, sleep: async () => {} });
  return { ...r, tools, block: () => { blocked = true; } };
}

test('an autonomous agent\'s command shows the halo on the tab it acts in', async () => {
  const { tools, ran } = toolsRig();
  await tools.get_page_text('Ada', { tabId: 5 });
  assert.ok(ran.some((r) => r.fn === 'haloFn' && r.tabId === 5 && r.args[0].label === 'Ada is using this tab'));
});

test('a click moves the mascot to the point; a screenshot hides the halo around the capture', async () => {
  const { tools, ran } = toolsRig();
  await tools.computer('Ada', { action: 'left_click', coordinate: [120, 80] });
  const move = ran.find((r) => r.fn === 'haloMoveFn');
  assert.deepEqual(move.args[0], { x: 120, y: 80 });
  ran.length = 0;
  await tools.computer('Ada', { action: 'screenshot' });
  const order = ran.map((r) => (r.fn === 'haloVisibleFn' ? `halo:${r.args[0].visible}` : r.fn));
  assert.ok(order.indexOf('halo:false') < order.indexOf('captureScreenshot'));
  assert.ok(order.indexOf('captureScreenshot') < order.lastIndexOf('halo:true'));
});

test('no halo outside the agent\'s own window, and none when the site is refused', async () => {
  const { tools, ran, block } = toolsRig();
  await assert.rejects(tools.get_page_text('Bob', { tabId: 5 }), /does not belong/);
  await assert.rejects(tools.get_page_text('Ada', { tabId: 9 }), /does not belong/);
  assert.equal(ran.length, 0);
  block();
  await assert.rejects(tools.get_page_text('Ada', { tabId: 5 }), /blocked/);
  assert.equal(ran.length, 0);
});
