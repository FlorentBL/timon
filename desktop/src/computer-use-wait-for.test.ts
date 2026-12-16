// wait_for: waits for a change instead of a fixed delay. Every effect is simulated (scripted system answers, a
// fake clock that only the sleeps advance): no window is opened and no real time passes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ComputerUseService, type ComputerUseDeps } from './computer-use-service.js';
import { ComputerCommandError, parseComputerCommand, type AllowedApp } from './computer-use-protocol.js';
import { createFakeA11yBackend } from './computer-use-a11y-fake.js';
import { CHANGE_THUMBNAIL, appMatches, changeThumbnail, firstElementMatching, pollUntil, textMatches } from './computer-use-wait-for.js';
import type { SystemCommand } from './computer-use-input.js';

const display = { width: 1440, height: 900, scaleFactor: 2 };
const TEXTEDIT = { id: '100:1', title: 'Untitled', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: true, bounds: { x: 0, y: 30, width: 800, height: 600 }, pid: 100 };
const MAIL = { id: '200:2', title: 'Inbox', app: 'Mail', bundle: 'com.apple.mail', focused: false, bounds: { x: 0, y: 30, width: 800, height: 600 }, pid: 200 };
const FRONT = { bundle: 'com.apple.TextEdit', name: 'TextEdit', exe: 'TextEdit', title: 'Untitled', pid: 100 };

/** What the scripts answer: the open windows, the application in front, and `true` for everything else (the grant). */
interface Machine { windows: () => unknown[]; front: () => unknown }
const machine = (overrides: Partial<Machine> = {}): Machine => ({ windows: () => [TEXTEDIT, MAIL], front: () => FRONT, ...overrides });

function setup(options: { machine?: Machine; capture?: ComputerUseDeps['capture']; a11y?: ComputerUseDeps['a11y']; sleep?: ComputerUseDeps['sleep'] } = {}) {
  const commands: SystemCommand[] = [];
  const clock = { now: 1_000_000, slept: [] as number[] };
  const scripts = options.machine ?? machine();
  const capture = options.capture ?? (async () => Buffer.from([0xff, 0xd8]));
  const svc = new ComputerUseService({
    platform: 'darwin', env: {},
    display: () => display,
    cursor: () => ({ x: 0, y: 0 }),
    capture,
    captureIsolated: (size) => {
      assert.deepEqual(size, CHANGE_THUMBNAIL);
      return capture(size);
    },
    sampleChange: (picture) => Buffer.alloc(96 * 60, picture.at(-1)),
    screenPermission: () => 'granted',
    // Only a sleep moves the clock: a wait costs no real time, and its duration is read back exactly.
    sleep: options.sleep ?? (async (ms) => { clock.slept.push(ms); clock.now += ms; }),
    now: () => clock.now,
    activeMs: 30,
    a11y: options.a11y ?? createFakeA11yBackend({}),
    exec: async (command) => {
      commands.push(command);
      const script = command.file === 'osascript' ? command.args.join(' ') : '';
      if (script.includes('kCGWindowListOptionOnScreenOnly')) return { stdout: JSON.stringify(scripts.windows()) };
      if (script.includes('frontmostApplication')) return { stdout: JSON.stringify(scripts.front()) };
      return { stdout: 'true' };
    },
  });
  const run = (args: Record<string, unknown>, allowed: readonly (string | AllowedApp)[] = [], actor: 'agent' | 'human' = 'agent') =>
    svc.handle(actor, parseComputerCommand('wait_for', args), allowed) as Promise<Record<string, unknown>>;
  return { svc, run, commands, clock };
}

const refusedWith = (code: string, status: number) => (e: ComputerCommandError) => e instanceof ComputerCommandError && e.code === code && e.statusCode === status;

test('wait_for validates what it waits for, and bounds the delay at 15 s', () => {
  assert.deepEqual(parseComputerCommand('wait_for', { condition: 'window', match: ' Save ' }), { command: 'wait_for', timeoutMs: 10_000, condition: { kind: 'window', match: 'Save', gone: false } });
  assert.deepEqual(parseComputerCommand('wait_for', { condition: 'window', match: 'Save', gone: true, timeoutMs: 15_000 }), { command: 'wait_for', timeoutMs: 15_000, condition: { kind: 'window', match: 'Save', gone: true } });
  assert.deepEqual(parseComputerCommand('wait_for', { condition: 'foreground', app: 'com.apple.TextEdit', timeoutMs: 0 }), { command: 'wait_for', timeoutMs: 0, condition: { kind: 'foreground', app: 'com.apple.TextEdit' } });
  assert.deepEqual(parseComputerCommand('wait_for', { condition: 'element', query: 'Save', windowId: '1:2' }), { command: 'wait_for', timeoutMs: 10_000, condition: { kind: 'element', query: 'Save', windowId: '1:2' } });
  assert.deepEqual(parseComputerCommand('wait_for', { condition: 'stable' }), { command: 'wait_for', timeoutMs: 10_000, condition: { kind: 'stable', quietMs: 300 } });
  assert.deepEqual(parseComputerCommand('wait_for', { condition: 'stable', quietMs: 800, windowId: 'front' }), { command: 'wait_for', timeoutMs: 10_000, condition: { kind: 'stable', quietMs: 800, windowId: 'front' } });
  for (const args of [
    {}, { condition: 'sleep' }, { condition: 'window' }, { condition: 'window', match: '' }, { condition: 'window', match: 'x', gone: 'yes' },
    { condition: 'window', match: 'x', timeoutMs: 15_001 }, { condition: 'window', match: 'x', timeoutMs: -1 }, { condition: 'window', match: 'x', timeoutMs: 1.5 },
    { condition: 'foreground' }, { condition: 'element' }, { condition: 'element', query: 'x', windowId: '../x' },
    { condition: 'stable', quietMs: 10 }, { condition: 'stable', quietMs: 6000 }, { condition: 'window', match: 'a\nb' },
  ]) assert.throws(() => parseComputerCommand('wait_for', args), ComputerCommandError, JSON.stringify(args));
});

test('the matching rules ignore case and accents, and an application is a whole name', () => {
  assert.equal(textMatches('Save as… — Caf\u00e9 editor', 'CAFE'), true);
  assert.equal(textMatches('anything', '  '), false);
  assert.equal(appMatches({ name: 'TextEdit', exe: 'TextEdit', bundle: 'com.apple.TextEdit' }, 'textedit.app'), true);
  assert.equal(appMatches({ name: 'TextEdit', bundle: 'com.apple.TextEdit' }, 'com.apple.textedit'), true);
  assert.equal(appMatches({ name: 'TextEdit' }, 'Text'), false, 'a part of a name is another application');
  assert.equal(appMatches(null, 'TextEdit'), false);
  const node = (name: string, path: string) => ({ path, role: 'AXButton', name, enabled: true, actions: [] });
  assert.equal(firstElementMatching([node('Save dialog', '0'), node('Save', '0.1')], 'save')?.path, '0');
  assert.equal(firstElementMatching([node('Cancel', '0')], 'save'), undefined);
});

test('pollUntil looks once for a timeout of 0 and never sleeps past the deadline', async () => {
  const clock = { t: 0, slept: [] as number[] };
  const tools = { now: () => clock.t, sleep: async (ms: number) => { clock.slept.push(ms); clock.t += ms; } };
  let looks = 0;
  assert.deepEqual(await pollUntil(tools, 0, 100, async () => { looks++; return null; }), { found: null, waitedMs: 0 });
  assert.equal(looks, 1);
  looks = 0;
  const outcome = await pollUntil(tools, 250, 100, async () => { looks++; return null; });
  assert.deepEqual([outcome.found, outcome.waitedMs, clock.slept], [null, 250, [100, 100, 50]]);
  assert.equal(looks, 4, 'a last look at the deadline');
});

test('a window is waited for by polling the window list', async () => {
  let reads = 0;
  const { run, clock } = setup({ machine: machine({ windows: () => (++reads >= 4 ? [TEXTEDIT, MAIL, { ...MAIL, id: '300:3', title: 'Save As', app: 'TextEdit' }] : [TEXTEDIT, MAIL]) }) });
  const reply = await run({ condition: 'window', match: 'save as', timeoutMs: 5000 });
  assert.deepEqual(reply, { met: true, waitedMs: 450, condition: 'window', windowId: '300:3' });
  assert.deepEqual(clock.slept, [150, 150, 150]);

  reads = -1000;
  const missed = await run({ condition: 'window', match: 'Save As', timeoutMs: 400 });
  assert.deepEqual([missed.met, missed.waitedMs, missed.condition], [false, 400, 'window'], 'a deadline is met:false');

  // A window that goes away.
  reads = -1000;
  const closed = setup({ machine: machine({ windows: () => (reads++ < -997 ? [TEXTEDIT, MAIL] : [TEXTEDIT]) }) });
  const answer = await closed.run({ condition: 'window', match: 'Inbox', gone: true, timeoutMs: 5000 });
  assert.deepEqual([answer.met, answer.waitedMs], [true, 450]);
  assert.equal((await closed.run({ condition: 'window', match: 'Inbox', gone: true, timeoutMs: 0 }))['met'], true);
});

test('foreground: read through the scripts, as list_windows is', async () => {
  let reads = 0;
  const { run } = setup({
    machine: machine({ front: () => (++reads >= 3 ? { bundle: 'com.apple.mail', name: 'Mail', exe: 'Mail', title: 'Inbox', pid: 200 } : { bundle: 'com.apple.TextEdit', name: 'TextEdit', exe: 'TextEdit', title: '', pid: 100 }) }),
  });
  assert.deepEqual(await run({ condition: 'foreground', app: 'Mail', timeoutMs: 3000 }), { met: true, waitedMs: 300, condition: 'foreground', app: 'Mail', bundle: 'com.apple.mail', pid: 200 });
  assert.equal((await run({ condition: 'foreground', app: 'Notes', timeoutMs: 300 })).met, false);
});

test('the window and the foreground can be waited on for any application, as list_windows can be read', async () => {
  const { run } = setup({ machine: machine({ front: () => ({ bundle: 'com.apple.mail', name: 'Mail', exe: 'Mail', title: 'Inbox', pid: 200 }) }) });
  assert.equal((await run({ condition: 'window', match: 'Inbox' }, [])).met, true, 'no allowed application at all');
  assert.equal((await run({ condition: 'foreground', app: 'Mail' }, [{ app: 'Notes', mode: 'background' }])).met, true);
});

test('element: found by polling the tree of the window, answered with its element id', async () => {
  const nodes = (extra: boolean) => [
    { path: '0', role: 'AXWindow', name: 'Untitled', enabled: true, actions: [] },
    ...(extra ? [{ path: '0.2.1', role: 'AXButton', name: 'Save', enabled: true, actions: ['press'] }] : []),
  ];
  const a11y = createFakeA11yBackend({ '100:1': nodes(false) });
  const { run, clock } = setup({ a11y });
  // The dialog shows up after three looks.
  let looks = 0;
  const original = a11y.tree;
  a11y.tree = async (args) => { if (++looks === 3) a11y.setTree('100:1', nodes(true)); return original(args); };
  const reply = await run({ condition: 'element', query: 'SAVE', windowId: '100:1', timeoutMs: 5000 }, ['TextEdit']);
  assert.deepEqual(reply, { met: true, waitedMs: 600, condition: 'element', elementId: '100:1#0.2.1' });
  assert.deepEqual(clock.slept, [300, 300]);
  assert.equal(a11y.reads[0]!.query, 'save', 'the backend reads less with the query');

  // Without a window id: the window in front, kept once found.
  a11y.setTree('100:1', nodes(true));
  assert.equal((await run({ condition: 'element', query: 'Save' }, ['TextEdit'])).elementId, '100:1#0.2.1');
  // Nothing matches: met:false at the deadline.
  assert.deepEqual((await run({ condition: 'element', query: 'Print', timeoutMs: 600 }, ['TextEdit'])).met, false);
  // A window that does not exist yet is waited for, not refused.
  assert.equal((await run({ condition: 'element', query: 'Save', windowId: '999:9', timeoutMs: 300 }, ['TextEdit'])).met, false);
});

test('element: the application of the window must be allowed, in any mode, like a11y_tree', async () => {
  const a11y = createFakeA11yBackend({ '100:1': [{ path: '0', role: 'AXWindow', name: 'Untitled', enabled: true, actions: [] }, { path: '0.0', role: 'AXButton', name: 'Save', enabled: true, actions: ['press'] }] });
  const { run } = setup({ a11y });
  await assert.rejects(run({ condition: 'element', query: 'Save', windowId: '100:1' }, []), refusedWith('computer_app_not_allowed', 403));
  await assert.rejects(run({ condition: 'element', query: 'Save', windowId: '100:1' }, ['Mail']), refusedWith('computer_app_not_allowed', 403));
  await assert.rejects(run({ condition: 'element', query: 'Save' }, ['Mail']), refusedWith('computer_app_not_allowed', 403), 'the window in front is judged too');
  // In the background an application can be read, so it can be waited on.
  assert.equal((await run({ condition: 'element', query: 'Save', windowId: '100:1' }, [{ app: 'TextEdit', mode: 'background' }])).met, true);
  // A person is never judged by the list.
  assert.equal((await run({ condition: 'element', query: 'Save', windowId: '100:1' }, [], 'human')).met, true);
  // Without the accessibility tree there is nothing to read.
  const none = setup({ a11y: createFakeA11yBackend({}, 'missing') });
  await assert.rejects(none.run({ condition: 'element', query: 'Save', windowId: '100:1' }, ['TextEdit']), refusedWith('a11y_unavailable', 503));
});

test('stable: needs the application in front allowed in the foreground mode, as a screenshot does', async () => {
  let captures = 0;
  const { run } = setup({ capture: async () => { captures += 1; return Buffer.from([0xff, 0xd8]); } });
  await assert.rejects(run({ condition: 'stable' }, []), refusedWith('computer_app_not_allowed', 403));
  await assert.rejects(run({ condition: 'stable' }, [{ app: 'TextEdit', mode: 'background' }]), refusedWith('computer_background_only', 403));
  await assert.rejects(run({ condition: 'stable', windowId: '100:1' }, [{ app: 'TextEdit', mode: 'background' }]), refusedWith('computer_background_only', 403));
  await assert.rejects(run({ condition: 'stable', windowId: '200:2' }, ['TextEdit']), refusedWith('computer_app_not_allowed', 403), 'a window of another application');
  await assert.rejects(run({ condition: 'stable', windowId: '1:1' }, ['TextEdit']), refusedWith('window_not_found', 404));
  assert.equal(captures, 0, 'refused before anything was captured');
  assert.equal((await run({ condition: 'stable' }, ['TextEdit'])).met, true);
  assert.equal((await run({ condition: 'stable', windowId: '100:1' }, ['TextEdit'])).met, true);
  assert.equal((await run({ condition: 'stable' }, [], 'human')).met, true);
});

test('stable, by polling: met once the picture stops changing for quietMs; never an image in the answer', async () => {
  const frames = [1, 2, 3, 3, 3, 3, 3, 3];
  let taken = 0;
  // A small picture per look.
  const shots = (next: () => number): ComputerUseDeps['capture'] => async () => Buffer.from([0xff, 0xd8, next()]);
  const { run, clock } = setup({ capture: shots(() => frames[Math.min(taken++, frames.length - 1)]!) });
  const reply = await run({ condition: 'stable', quietMs: 300, timeoutMs: 5000 }, ['TextEdit']);
  assert.deepEqual(reply, { met: true, waitedMs: 600, condition: 'stable', quietMs: 300 });
  assert.deepEqual(clock.slept, [150, 150, 150, 150], 'the picture was the same from the third look, and stayed so for 300 ms');
  assert.ok(!('data' in reply) && !('image' in reply));

  // A screen that never settles is met:false.
  let n = 0;
  const busy = setup({ capture: shots(() => n++ % 250) });
  const missed = await busy.run({ condition: 'stable', quietMs: 300, timeoutMs: 900 }, ['TextEdit']);
  assert.deepEqual([missed.met, missed.waitedMs], [false, 900]);

  // An empty isolated capture refuses the wait.
  const empty = setup({ capture: async () => Buffer.alloc(0) });
  await assert.rejects(empty.run({ condition: 'stable', timeoutMs: 300 }, ['TextEdit']), refusedWith('computer_capture_isolation_unavailable', 503));
});

test('the change thumbnail contains only luminance, independent of bitmap alpha', () => {
  assert.deepEqual(changeThumbnail(Buffer.from([0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255])), Buffer.from([76, 76, 255]));
});

test('a stop pressed while a wait polls ends it with the stop error', async () => {
  const stopper: { svc?: ComputerUseService } = {};
  const made = setup({ sleep: async () => { stopper.svc?.stop(); } });
  stopper.svc = made.svc;
  await assert.rejects(made.run({ condition: 'window', match: 'Never', timeoutMs: 5000 }), refusedWith('computer_stopped', 409));
});
