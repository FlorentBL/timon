import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as protocol from './native-browser-protocol.js';
import * as gesture from './native-browser-gesture.js';
import * as driving from './native-browser-driving.js';
import * as credentials from './native-browser-credentials.js';

const nodeRequire = createRequire(import.meta.url);
const source = (await readFile(new URL('./native-browser.ts', import.meta.url), 'utf8'))
  .replaceAll('import.meta.url', JSON.stringify(new URL('./native-browser.ts', import.meta.url).href));
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

class FakeContents extends EventEmitter {
  private url = '';
  private destroyed = false;
  readonly debugger = new EventEmitter();
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  getURL() { return this.url; }
  getTitle() { return ''; }
  isDestroyed() { return this.destroyed; }
  setAudioMuted() {}
  setWindowOpenHandler() {}
  async loadURL(url: string) { this.url = url; this.emit('did-navigate', {}, url); }
  close() { this.destroyed = true; this.emit('destroyed'); }
  async capturePage() {
    const image = { isEmpty: () => false, getSize: () => ({ width: 1366, height: 768 }), resize: () => image, toJPEG: () => Buffer.from('frame') };
    return image;
  }
}

class FakeView {
  readonly webContents = new FakeContents();
  setBounds() {}
  setVisible() {}
}

class FakeWindow {
  private children = new Set<FakeView>();
  readonly contentView = { addChildView: (view: FakeView) => this.children.add(view), removeChildView: (view: FakeView) => this.children.delete(view) };
  destroyed = false;
  // A shown host keeps the agent pointer's path, so a glide can be interrupted between moves.
  isDestroyed() { return this.destroyed; }
  isVisible() { return true; }
  isMinimized() { return false; }
  setContentSize() {}
  destroy() { this.destroyed = true; assert.equal(this.children.size, 0); }
}

interface TestTab { id: string; view: FakeView }
interface TestLane { host: FakeWindow; lastActivity: number; tabs: Map<string, TestTab> }
interface TestProfile { main: TestLane; lanes: Map<string, TestLane> }
interface BrowserStatus { profileId: string; running: boolean; activeTabId: string; tabs: Array<{ id: string }>; warning?: string;
  warningCode?: string; lanes?: Array<{ id: string; tabCount: number; origins: string[] }>; viewToken?: string }
interface TestEngine {
  profiles: Map<string, TestProfile>;
  command(body: Record<string, unknown>, signal?: AbortSignal): Promise<BrowserStatus>;
  cdp(tab: TestTab, method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  reapIdleLanes(profile: TestProfile, now: number): void;
  close(): Promise<void>;
}

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'timon-browser-lanes-'));
  const exports: { NativeBrowserEngine?: new (home: string) => TestEngine } = {};
  const ipcMain = new EventEmitter();
  const session = { fromPath: () => ({ ...new EventEmitter(), on: () => {},
    setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDisplayMediaRequestHandler() {},
    flushStorageData() {}, getUserAgent: () => 'Chrome/145.0.0.0', setUserAgent() {}, webRequest: { onBeforeSendHeaders() {} },
    cookies: { on() {}, get: async () => [], flushStore: async () => {} },
  }) };
  runInNewContext(compiled, {
    exports, console, Buffer, URL, setTimeout, clearTimeout, setInterval, clearInterval,
    process: { env: process.env, platform: process.platform, getSystemVersion: () => '' },
    require: (name: string) => name === 'electron' ? { ipcMain, session, BrowserWindow: FakeWindow, WebContentsView: FakeView }
      : name === './native-browser-protocol.js' ? protocol
        : name === './native-browser-gesture.js' ? gesture
        : name === './native-browser-driving.js' ? driving
        : name === './native-browser-credentials.js' ? credentials : nodeRequire(name),
  });
  const Engine = exports.NativeBrowserEngine;
  assert.ok(Engine);
  const engine = new Engine(home);
  engine.cdp = async (tab, method, params) => {
    if (method === 'Page.navigate') await tab.view.webContents.loadURL(String(params?.url));
    return {};
  };
  const command = (action: string, laneId?: string, params: Record<string, unknown> = {}) =>
    engine.command({ profileId: 'p1', action, laneId, ...params });
  const close = async () => { try { await engine.close(); } finally { await rm(home, { recursive: true, force: true }); } };
  return { engine, command, close };
}

const hasStatus = (status: number) => (error: unknown) => error instanceof protocol.BrowserCommandError && error.statusCode === status;

const publish = { profileId: 'p1', action: 'input', event: { type: 'click', x: 100, y: 120 } };
const hasCode = (code: string) => (error: unknown) => error instanceof protocol.BrowserCommandError && error.code === code;

test('a gesture expires in the queue or during a glide without ever pressing the button', async t => {
  const pointer = process.env.TIMON_BROWSER_NATURAL_POINTER;
  process.env.TIMON_BROWSER_NATURAL_POINTER = '1';
  t.after(() => {
    if (pointer === undefined) delete process.env.TIMON_BROWSER_NATURAL_POINTER;
    else process.env.TIMON_BROWSER_NATURAL_POINTER = pointer;
  });
  const { engine, command, close } = await fixture();
  t.after(close);
  await command('start');
  const gate = Promise.withResolvers<void>();
  const events: unknown[] = [];
  engine.cdp = async (_, method, params) => {
    if (method === 'Page.navigate') await gate.promise;
    if (method === 'Input.dispatchMouseEvent') events.push(params?.type);
    return {};
  };
  const nav = command('navigate', undefined, { url: 'https://slow.example.test/' });
  const cancelled = new AbortController();
  const queued = engine.command(publish, cancelled.signal);
  cancelled.abort();
  try {
    await assert.rejects(queued, hasCode('browser_command_timeout'));
    await assert.rejects(engine.command({ ...publish, deadlineMs: Date.now() - 1 }), hasCode('browser_command_timeout'));
  } finally { gate.resolve(); }
  await nav;
  const moving = new AbortController();
  engine.cdp = async (_, _method, params) => {
    events.push(params?.type);
    moving.abort();
    return {};
  };
  await assert.rejects(engine.command({ ...publish, event: { ...publish.event, natural: true } }, moving.signal),
    hasCode('browser_command_timeout'));
  assert.deepEqual(events, ['mouseMoved']);
});

for (const phase of ['mousePressed', 'mouseReleased']) {
  test('a lost ' + phase + ' acknowledgement leaves one publication and an unknown outcome', async t => {
    const { engine, command, close } = await fixture();
    t.after(close);
    await command('start');
    let publications = 0;
    const events: unknown[] = [];
    const controller = new AbortController();
    engine.cdp = async (_, _method, params) => {
      events.push(params?.type);
      if (params?.type === 'mouseReleased') publications++;
      if (params?.type === phase) {
        controller.abort();
        if (phase === 'mousePressed') return new Promise<never>(() => {});
      }
      return {};
    };
    await assert.rejects(engine.command(publish, controller.signal), hasCode('browser_result_unknown'));
    assert.deepEqual(events, ['mousePressed', 'mouseReleased']);
    assert.equal(publications, 1);
  });
}

const keyPress = { profileId: 'p1', action: 'input', event: { type: 'key', key: 'Enter' } };

test('a key expired in the queue is never pressed, a lost keyDown acknowledgement leaves an unknown outcome and its keyUp', async t => {
  const { engine, command, close } = await fixture();
  t.after(close);
  await command('start');
  const events: unknown[] = [];
  engine.cdp = async (_, method, params) => {
    if (method === 'Input.dispatchKeyEvent') events.push(params?.type);
    return {};
  };
  await assert.rejects(engine.command({ ...keyPress, deadlineMs: Date.now() - 1 }), hasCode('browser_command_timeout'));
  assert.deepEqual(events, []);
  const controller = new AbortController();
  engine.cdp = async (_, _method, params) => {
    events.push(params?.type);
    if (params?.type === 'keyDown') {
      controller.abort();
      return new Promise<never>(() => {});
    }
    return {};
  };
  await assert.rejects(engine.command(keyPress, controller.signal), hasCode('browser_result_unknown'));
  assert.deepEqual(events, ['keyDown', 'keyUp'], 'the key is released once, after one press');
});

test('a key acknowledged after its deadline reports an unknown outcome, one acknowledged in time answers', async t => {
  const { engine, command, close } = await fixture();
  t.after(close);
  await command('start');
  const events: unknown[] = [];
  engine.cdp = async (_, _method, params) => {
    events.push(params?.type);
    return {};
  };
  await engine.command({ ...keyPress, deadlineMs: Date.now() + 5000 });
  assert.deepEqual(events, ['keyDown', 'keyUp']);
  engine.cdp = async (_, _method, params) => {
    events.push(params?.type);
    if (params?.type === 'keyDown') await new Promise((resolve) => setTimeout(resolve, 80));
    return {};
  };
  events.length = 0;
  await assert.rejects(engine.command({ ...keyPress, deadlineMs: Date.now() + 30 }), hasCode('browser_result_unknown'));
  assert.deepEqual(events, ['keyDown', 'keyUp']);
});

const typed = { profileId: 'p1', action: 'input', event: { type: 'text', text: 'Ada' } };

test('typed text, which a fill ends with, expires in the queue, and once sent a lost or late acknowledgement is an unknown outcome', async t => {
  const { engine, command, close } = await fixture();
  t.after(close);
  await command('start');
  const sent: unknown[] = [];
  engine.cdp = async (_, method) => {
    if (method === 'Input.insertText') sent.push(method);
    return {};
  };
  await assert.rejects(engine.command({ ...typed, deadlineMs: Date.now() - 1 }), hasCode('browser_command_timeout'));
  assert.deepEqual(sent, [], 'an expired fill types nothing');
  await engine.command({ ...typed, deadlineMs: Date.now() + 5000 });
  assert.deepEqual(sent, ['Input.insertText'], 'within the deadline it answers as before');
  const controller = new AbortController();
  engine.cdp = async (_, method) => {
    if (method === 'Input.insertText') {
      sent.push(method);
      controller.abort();
      return new Promise<never>(() => {});
    }
    return {};
  };
  await assert.rejects(engine.command(typed, controller.signal), hasCode('browser_result_unknown'));
  engine.cdp = async (_, method) => {
    if (method === 'Input.insertText') await new Promise((resolve) => setTimeout(resolve, 80));
    return {};
  };
  await assert.rejects(engine.command({ ...typed, deadlineMs: Date.now() + 30 }), hasCode('browser_result_unknown'));
});

test('a pending navigation cannot block another profile or expose the first profile’s tabs', { timeout: 5000 }, async () => {
  const { engine, command, close } = await fixture();
  const first = await command('start');
  const second = await command('start', undefined, { profileId: 'p2' });
  const renderer = new EventEmitter();
  const entered = new Promise<void>((resolve) => renderer.once('navigating', resolve));
  const released = new Promise<void>((resolve) => renderer.once('release', resolve));
  engine.cdp = async (tab) => {
    if (tab.id === first.activeTabId) {
      renderer.emit('navigating');
      await released;
    }
    return {};
  };
  const pending = engine.command({ profileId: 'p1', action: 'navigate', url: 'https://slow.example.test/' });
  void pending.catch(() => {});
  try {
    await entered;
    const other = await engine.command({ profileId: 'p2', action: 'navigate', url: 'https://fast.example.test/' });
    assert.equal(other.profileId, 'p2');
    assert.equal(other.activeTabId, second.activeTabId);
    assert.equal(other.tabs.length, 1);
    assert.equal(other.tabs[0]?.id, second.activeTabId);
    for (const action of ['activateTab', 'closeTab']) {
      await assert.rejects(engine.command({ profileId: 'p2', action, tabId: first.activeTabId }), hasStatus(404));
    }
  } finally {
    renderer.emit('release');
    await pending.catch(() => {});
    await close();
  }
});

test('active tabs and tab ownership stay local while the same-origin warning allows navigation', { timeout: 5000 }, async () => {
  const { command, close } = await fixture();
  try {
    const main = await command('start');
    const first = await command('laneOpen', 'first');
    const second = await command('laneOpen', 'second');
    assert.equal((await command('laneOpen', 'first')).activeTabId, first.activeTabId);
    const page = await command('newTab', 'first', { url: 'https://example.test/one' });
    assert.notEqual(page.activeTabId, first.activeTabId);
    assert.equal(page.warning, undefined);
    const shared = await command('newTab', 'second', { url: 'https://example.test/two' });
    assert.match(shared.warning ?? '', /share site data/);
    assert.equal(shared.warningCode, 'shared_origin', 'an interface translates the code, not the sentence');
    // Every lane is listed with its sites, origins only, for the owner's panel to choose from.
    // Through JSON, as the daemon reads it: the engine runs in another realm.
    assert.deepEqual(JSON.parse(JSON.stringify((await command('status')).lanes)), [
      { id: 'main', tabCount: 1, origins: [] },
      { id: 'first', tabCount: 2, origins: ['https://example.test'] },
      { id: 'second', tabCount: 2, origins: ['https://example.test'] },
    ]);
    assert.equal((await command('activateTab', 'first', { tabId: first.activeTabId })).activeTabId, first.activeTabId);
    for (const action of ['activateTab', 'closeTab']) {
      await assert.rejects(command(action, 'second', { tabId: first.activeTabId }), (error: unknown) => {
        assert.ok(hasStatus(404)(error));
        assert.match((error as Error).message, /does not belong to this browser lane/);
        return true;
      });
    }
    assert.equal((await command('status')).activeTabId, main.activeTabId);
    assert.equal((await command('status', 'first')).tabs.length, 2);
    assert.equal((await command('status', 'second')).tabs.length, 2);
    assert.notEqual((await command('status', 'second')).activeTabId, second.activeTabId);
    for (const action of ['stop', 'recordStart', 'annotateStart']) {
      await assert.rejects(command(action, 'first', { commandActor: 'human' }), hasStatus(403));
    }
    // The owner's panel may present a mission's lane: the ticket names it.
    assert.match((await command('presentation', 'first', { commandActor: 'human' })).viewToken, /^[a-f0-9]{48}$/);
  } finally { await close(); }
});

test('the user’s commands go ahead of an agent’s waiting ones, never the running one, in arrival order', { timeout: 5000 }, async () => {
  const { engine, command, close } = await fixture();
  try {
    await command('start');
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const order: string[] = [];
    engine.cdp = async (_, method, params) => {
      if (method === 'Page.navigate') {
        order.push(new URL(String(params?.url)).hostname.split('.')[0]!);
        if (order.length === 1) { entered.resolve(); await gate.promise; }
      }
      if (method === 'Input.dispatchMouseEvent') order.push(`user-${String(params?.x)}`);
      return {};
    };
    const go = (path: string) => command('navigate', undefined, { url: `https://${path}.example.test/` });
    // Hover moves: they are the user's, and leave the agent's waiting commands allowed.
    const hover = (x: number) => command('input', undefined,
      { event: { type: 'move', x, y: 1, buttons: 0, button: 'none' }, commandActor: 'human' });
    const running = go('running');
    await entered.promise;
    const queued = [go('agent-1'), go('agent-2'), hover(1), hover(2)];
    gate.resolve();
    await Promise.all([running, ...queued]);
    assert.deepEqual(order, ['running', 'user-1', 'user-2', 'agent-1', 'agent-2']);
  } finally { await close(); }
});

/** A page whose input events are listed, with the profile and one mission lane (`a`) open. */
async function drivenLanes() {
  const lanes = await fixture();
  await lanes.command('start');
  await lanes.command('laneOpen', 'a');
  await lanes.command('laneOpen', 'b');
  const sent: string[] = [];
  lanes.engine.cdp = async (tab, method, params) => {
    if (method === 'Page.navigate') await tab.view.webContents.loadURL(String(params?.url));
    if (method.startsWith('Input.')) sent.push(String(params?.type ?? method));
    return {};
  };
  const input = (laneId: string, event: Record<string, unknown>, actor: 'human' | 'agent', extra: Record<string, unknown> = {}) =>
    lanes.command('input', laneId, { event: { x: 10, y: 10, ...event }, commandActor: actor, ...extra });
  return { ...lanes, sent, input };
}
const userDriving = hasCode('browser_user_driving');

test('while the user drives a lane an agent only reads it, then must look again before changing it', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { command, input, sent, close } = await drivenLanes();
  try {
    await input('a', { type: 'click' }, 'human');
    sent.length = 0;
    await assert.rejects(input('a', { type: 'click' }, 'agent'), userDriving);
    await assert.rejects(command('navigate', 'a', { url: 'https://agent.example.test/', commandActor: 'agent' }), userDriving);
    await assert.rejects(command('evaluate', 'a', { expression: '1' }), userDriving, 'no actor is an agent');
    assert.deepEqual(sent, []);
    assert.equal((await command('status', 'a', { commandActor: 'agent' })).running, true);
    await command('screenshot', 'a', { commandActor: 'agent' });
    await assert.rejects(input('a', { type: 'click' }, 'agent'), userDriving, 'looking does not take the lane back');

    // Never the other lane: it keeps working, and it never received the user's click.
    await input('b', { type: 'click' }, 'agent');
    sent.length = 0;

    t.mock.timers.tick(driving.HUMAN_HOLD_MS);
    await input('a', { type: 'click' }, 'agent');

    await input('a', { type: 'key', key: 'Enter' }, 'human');
    t.mock.timers.tick(driving.HUMAN_HOLD_MS);
    await assert.rejects(input('a', { type: 'click' }, 'agent'), userDriving, 'what it saw is stale, however long ago');
    await command('screenshot', 'a', { commandActor: 'human' });
    await assert.rejects(input('a', { type: 'click' }, 'agent'), userDriving, 'the panel’s capture is not the agent’s');
    await command('screenshot', 'a', { commandActor: 'agent' });
    await input('a', { type: 'click' }, 'agent');
  } finally { await close(); }
});

test('a pointer only passing over the page does not take the lane from the agent', { timeout: 5000 }, async () => {
  const { input, close } = await drivenLanes();
  try {
    await input('a', { type: 'move', buttons: 0, button: 'none' }, 'human');
    await input('a', { type: 'click' }, 'agent');
  } finally { await close(); }
});

test('a button the user holds keeps the lane until released, within a bound', { timeout: 5000 }, async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const { command, input, close } = await drivenLanes();
  try {
    await input('a', { type: 'down' }, 'human');
    t.mock.timers.tick(driving.HUMAN_HOLD_MS * 2);
    await command('screenshot', 'a', { commandActor: 'agent' });
    await assert.rejects(input('a', { type: 'click' }, 'agent'), userDriving);
    await input('a', { type: 'up' }, 'human');
    t.mock.timers.tick(driving.HUMAN_HOLD_MS);
    await command('screenshot', 'a', { commandActor: 'agent' });
    await input('a', { type: 'click' }, 'agent');

    // A release that never arrives.
    await input('a', { type: 'down' }, 'human');
    t.mock.timers.tick(driving.HUMAN_PRESS_MAX_MS);
    await command('screenshot', 'a', { commandActor: 'agent' });
    await input('a', { type: 'click' }, 'agent');
  } finally { await close(); }
});

test('an agent’s release of its own button goes before the user’s waiting input and is never refused', { timeout: 5000 }, async () => {
  const { engine, command, input, sent, close } = await drivenLanes();
  try {
    await input('a', { type: 'down' }, 'agent');
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const send = engine.cdp;
    engine.cdp = async (tab, method, params) => {
      if (method === 'Page.navigate') { entered.resolve(); await gate.promise; }
      return send(tab, method, params);
    };
    const running = command('navigate', 'a', { url: 'https://slow.example.test/', commandActor: 'agent' });
    await entered.promise;
    sent.length = 0;
    const click = input('a', { type: 'wheel' }, 'human');
    const release = input('a', { type: 'up' }, 'agent');
    gate.resolve();
    await Promise.all([running, release, click]);
    assert.deepEqual(sent, ['mouseReleased', 'mouseWheel']);

    // Held again, then the user takes the lane: the release still passes.
    await command('screenshot', 'a', { commandActor: 'agent' });
    await assert.rejects(input('a', { type: 'down' }, 'agent'), userDriving);
  } finally { await close(); }
});

test('agent commands already waiting are refused once the user’s input has gone ahead', { timeout: 5000 }, async () => {
  const { engine, command, input, sent, close } = await drivenLanes();
  try {
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const send = engine.cdp;
    engine.cdp = async (tab, method, params) => {
      if (method === 'Page.navigate') { entered.resolve(); await gate.promise; }
      return send(tab, method, params);
    };
    const running = command('navigate', 'a', { url: 'https://slow.example.test/', commandActor: 'agent' });
    await entered.promise;
    const waiting = assert.rejects(input('a', { type: 'click' }, 'agent'), userDriving);
    const click = input('a', { type: 'wheel' }, 'human');
    gate.resolve();
    await Promise.all([running, click, waiting]);
    assert.deepEqual(sent, ['mouseWheel']);
  } finally { await close(); }
});

test('the user’s input aimed at a tab no longer active is refused and touches nothing', { timeout: 5000 }, async () => {
  const { command, input, sent, close } = await drivenLanes();
  try {
    const seen = (await command('status', 'a')).activeTabId;
    await command('newTab', 'a', { commandActor: 'agent' });
    sent.length = 0;
    await assert.rejects(input('a', { type: 'click' }, 'human', { tabId: seen }), hasCode('browser_tab_changed'));
    assert.deepEqual(sent, []);
    await input('a', { type: 'click' }, 'agent');
    await input('a', { type: 'click' }, 'human', { tabId: (await command('status', 'a')).activeTabId });
  } finally { await close(); }
});

test('a pending command cannot stall another lane or act on a reopened lane', { timeout: 5000 }, async () => {
  const { engine, command, close } = await fixture();
  const renderer = new EventEmitter();
  const entered = new Promise<void>((resolve) => renderer.once('navigating', resolve));
  const released = new Promise<void>((resolve) => renderer.once('release', resolve));
  try {
    await command('start');
    const old = await command('laneOpen', 'slow');
    await command('laneOpen', 'fast');
    const navigate = engine.cdp;
    engine.cdp = async (tab, method, params) => {
      if (tab.id === old.activeTabId) {
        renderer.emit('navigating');
        await released;
      }
      return navigate(tab, method, params);
    };
    const pending = assert.rejects(command('navigate', 'slow', { url: 'https://slow.example.test' }), hasStatus(404));
    await entered;
    const queued = assert.rejects(command('newTab', 'slow'), hasStatus(404));
    assert.equal((await command('navigate', 'fast', { url: 'https://fast.example.test' })).running, true);
    assert.equal((await command('laneClose', 'slow')).running, false);
    const fresh = await command('laneOpen', 'slow');
    assert.notEqual(fresh.activeTabId, old.activeTabId);
    renderer.emit('release');
    await Promise.all([pending, queued]);
    assert.equal((await command('status', 'slow')).tabs.length, 1);
  } finally { renderer.emit('release'); await close(); }
});

test('the daemon sets how many lanes a profile holds, within bounds, and a bad value never lifts the default', { timeout: 5000 }, async () => {
  const { command, close } = await fixture();
  try {
    await command('start');
    // The panel's lane counts: a limit of 2 leaves room for one mission.
    await command('laneOpen', 'one', { maxLanes: 2 });
    await assert.rejects(command('laneOpen', 'two', { maxLanes: 2 }), /at most 2 lanes/);
    await command('laneClose', 'one');
    for (const lane of ['one', 'two', 'three', 'four', 'five']) await command('laneOpen', lane, { maxLanes: 6 });
    await assert.rejects(command('laneOpen', 'six', { maxLanes: 6 }), /at most 6 lanes/);
    // Below the floor is raised to it, and a value that is not a number gives the default: never "unlimited".
    await assert.rejects(command('laneOpen', 'seven', { maxLanes: 0 }), /at most 2 lanes/);
    await assert.rejects(command('laneOpen', 'eight', { maxLanes: '99' }), /at most 4 lanes/);
  } finally { await close(); }
});

test('the main lane counts toward the limit of four lanes and the 24-tab profile cap', { timeout: 5000 }, async () => {
  const { command, close } = await fixture();
  try {
    await command('start');
    await Promise.all(['one', 'two', 'three'].map((lane) => command('laneOpen', lane)));
    await assert.rejects(command('laneOpen', 'four'), /at most 4 lanes/);
    for (const lane of ['one', 'two', 'three']) {
      for (let count = 1; count < (lane === 'three' ? 7 : 8); count++) await command('newTab', lane);
    }
    await assert.rejects(command('newTab', 'one'), /tab limit/);
    await assert.rejects(command('newTab'), /tab limit/);
    await assert.rejects(command('laneClose'), /main browser lane/);
    await command('laneClose', 'two');
    await command('laneClose', 'two');
    assert.equal((await command('laneOpen', 'four')).running, true);
    assert.equal((await command('newTab')).tabs.length, 2);
  } finally { await close(); }
});

test('the reaper destroys only an idle lane at the fifteen-minute deadline', { timeout: 5000 }, async () => {
  const { engine, command, close } = await fixture();
  try {
    const main = await command('start');
    await command('laneOpen', 'idle');
    await command('laneOpen', 'recent');
    const profile = engine.profiles.get('p1')!;
    const idle = profile.lanes.get('idle')!;
    const recent = profile.lanes.get('recent')!;
    const tab = idle.tabs.values().next().value!;
    const start = Date.now() - 15 * 60_000;
    idle.lastActivity = recent.lastActivity = profile.main.lastActivity = start;
    await command('status', 'recent');
    engine.reapIdleLanes(profile, start + 15 * 60_000 - 1);
    assert.equal(idle.host.destroyed, false);
    engine.reapIdleLanes(profile, start + 15 * 60_000);
    assert.equal(idle.host.destroyed, true);
    assert.equal(tab.view.webContents.isDestroyed(), true);
    assert.equal((await command('status', 'idle')).running, false);
    assert.equal((await command('status', 'recent')).running, true);
    assert.equal((await command('status')).activeTabId, main.activeTabId);
    await command('stop');
    assert.equal(recent.host.destroyed, true);
    assert.equal(profile.main.host.destroyed, true);
  } finally { await close(); }
});
