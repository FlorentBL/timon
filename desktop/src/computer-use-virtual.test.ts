// The "Foreground, free pointer" mode: each application's mode routes the agent's actions (posted to its window's
// process, or the real pointer), the window is captured alone, nothing is brought forward, the agent's pointer is
// drawn without a glide, and an application that cannot take such events is refused with
// computer_virtual_input_unsupported, never driven with the real pointer instead. The helper is a scripted fake:
// nothing is typed or clicked for real.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MAC_HELPER_BUNDLE_ID } from './computer-use-mac-port.js';
import { ComputerUseService, type MacHelperControl } from './computer-use-service.js';
import { ComputerCommandError, parseComputerCommand, stricterComputerUseMode, type AllowedApp } from './computer-use-protocol.js';
import { createFakeA11yBackend } from './computer-use-a11y-fake.js';
import { appMode } from './computer-use-windows.js';
import { virtualInputSupport } from './computer-use-virtual.js';
import type { PointerEvent } from './computer-use-pointer.js';
import type { SystemCommand } from './computer-use-input.js';

const display = { width: 1440, height: 900, scaleFactor: 2 };
const SAFARI = { id: '200:2', title: 'Docs', app: 'Safari', bundle: 'com.apple.Safari', focused: true, bounds: { x: 0, y: 30, width: 1440, height: 870 }, pid: 200 };
const TEXTEDIT = { id: '100:1', title: 'Untitled', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: false, bounds: { x: 100, y: 100, width: 800, height: 600 }, pid: 100 };
const TIMON = { id: '300:3', title: 'Timon', app: 'Timon', bundle: 'com.timon.desktop', focused: false, bounds: { x: 0, y: 0, width: 400, height: 400 }, pid: 300 };
const FRONT_SAFARI = { bundle: 'com.apple.Safari', name: 'Safari', exe: 'Safari', title: 'Docs', pid: 200 };

type Call = { cmd: string; args: Record<string, unknown> };

/** A helper with the `virtual_input` feature unless told otherwise; Safari is in front, TextEdit behind it. */
function fakeHelper(options: { features?: string[]; effect?: string; windows?: object[]; failInput?: boolean } = {}) {
  const calls: Call[] = [];
  const helper: MacHelperControl & { calls: Call[] } = {
    bundleId: MAC_HELPER_BUNDLE_ID, calls,
    async call(cmd, args) {
      calls.push({ cmd, args: args ?? {} });
      switch (cmd) {
        case 'status': return {
          accessibility: true, screenRecording: true, version: '0.1.15', protocol: 1, pid: 1,
          screen: { locked: false, asleep: false, onConsole: true }, ...(options.features ? { features: options.features } : { features: ['virtual_input'] }),
        };
        case 'a11y_probe': return { check: 'ok' };
        case 'foreground': return FRONT_SAFARI;
        case 'list_windows': return { windows: options.windows ?? [SAFARI, TEXTEDIT] };
        case 'a11y_tree': return { windowId: args?.windowId, truncated: false, nodes: [{ id: `${String(args?.windowId)}#0`, path: '0', role: 'AXWindow', name: 'Untitled', value: '', enabled: true, actions: [] }] };
        case 'keep_awake': return { held: true };
        case 'window_at': return { title: 'Docs', pid: 200 };
        case 'input':
          if (options.failInput) throw new Error('helper failed');
          return { steps: 1, ...(args?.verify ? { effect: options.effect ?? 'changed' } : {}) };
        case 'screenshot': return { mimeType: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 1]).toString('base64'), width: 800, height: 600 };
        case 'focus_window': return { state: 'raised' };
        case 'resolve_app': return { name: 'TextEdit', bundleId: 'com.apple.TextEdit', exe: 'TextEdit', running: true, pid: 100 };
        case 'open_app': return { name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 100, launched: false, windowId: '100:1' };
        default: throw new Error(`unexpected ${cmd}`);
      }
    },
    async restart() { return true; },
  };
  return helper;
}

function setup(helper: MacHelperControl, apps: AllowedApp[], extra: { platform?: NodeJS.Platform; lists?: { works: string[]; refuses: string[] } } = {}) {
  const pointer: PointerEvent[] = [];
  const execs: SystemCommand[] = [];
  const svc = new ComputerUseService({
    platform: extra.platform ?? 'darwin', env: { DISPLAY: ':0' },
    display: () => display,
    cursor: () => ({ x: 5, y: 5 }),
    pointerMotionMs: () => 200,
    capture: async () => Buffer.from([0xff, 0xd8]),
    screenPermission: () => 'granted',
    sleep: async () => undefined,
    a11y: createFakeA11yBackend({
      '100:1': [{ path: '0', role: 'AXWindow', name: 'Untitled', value: '', enabled: true, actions: [] }],
      '200:2': [{ path: '0', role: 'AXWindow', name: 'Docs', value: '', enabled: true, actions: [] }],
    }),
    macHelper: helper,
    bundleId: () => 'com.timon.desktop',
    onPointer: (event) => pointer.push(event),
    ...(extra.lists ? { virtualInputLists: extra.lists } : {}),
    exec: async (command: SystemCommand) => { execs.push(command); return { stdout: 'true' }; },
  });
  const run = (name: string, args: Record<string, unknown> = {}) => svc.handle('agent', parseComputerCommand(name, args), apps, 'foreground', null, 'writer');
  return { svc, run, pointer, execs };
}

const inputs = (helper: { calls: Call[] }) => helper.calls.filter((call) => call.cmd === 'input');
const unsupported = (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_virtual_input_unsupported' && e.statusCode === 422
  && /Foreground/.test(e.message) && /real pointer was not used/.test(e.message);

test('the modes rank background < virtual < foreground, and two entries for one application keep the stricter', () => {
  assert.equal(stricterComputerUseMode('foreground', 'virtual'), 'virtual');
  assert.equal(stricterComputerUseMode('virtual', 'background'), 'background');
  const app = { name: 'TextEdit', bundle: 'com.apple.TextEdit' };
  assert.equal(appMode(app, [{ app: 'TextEdit', mode: 'foreground' }, { app: 'com.apple.TextEdit', mode: 'virtual' }]), 'virtual');
  assert.equal(appMode(app, [{ app: 'TextEdit', mode: 'virtual' }, { app: 'com.apple.TextEdit', mode: 'background' }]), 'background');
  assert.equal(appMode(app, [], 'foreground', { mode: 'virtual', excluded: [] }), 'virtual');
});

test('the study lists: TextEdit is known to work, a refused entry wins, anything else is unknown', () => {
  assert.equal(virtualInputSupport({ name: 'TextEdit', bundle: 'com.apple.TextEdit' }), 'works');
  assert.equal(virtualInputSupport({ name: 'Discord', bundle: 'com.hnc.Discord' }), 'unknown');
  assert.equal(virtualInputSupport({ name: 'Odd' }, { works: ['Odd'], refuses: ['odd'] }), 'refuses');
  assert.equal(virtualInputSupport(null), 'unknown');
});

test('an application in the free-pointer mode gets its clicks posted to its window, behind the one in front, with no glide', async () => {
  const helper = fakeHelper();
  const { run, pointer, execs } = setup(helper, [{ app: 'TextEdit', mode: 'virtual' }, { app: 'Safari', mode: 'foreground' }]);
  // Naming the window does not bring it forward: it becomes the agent's window.
  assert.deepEqual(await run('focus_window', { id: '100:1' }), { focused: true, virtual: true });
  assert.ok(!helper.calls.some((call) => call.cmd === 'focus_window'), 'nothing was raised');
  const shot = await run('screenshot') as { width: number; window?: { id: string } };
  const capture = helper.calls.filter((call) => call.cmd === 'screenshot').at(-1)!;
  assert.equal(capture.args.windowId, '100:1');
  assert.equal(capture.args.windowOnly, true, 'the window alone: what covers it never reaches the model');
  assert.equal(shot.window?.id, '100:1');
  await run('click', { x: 10, y: 10 });
  const [click] = inputs(helper);
  assert.deepEqual(click!.args.target, { windowId: '100:1' });
  assert.equal(click!.args.motion, undefined, 'the real pointer does not glide');
  assert.equal((click!.args.action as { kind: string }).kind, 'click');
  assert.ok(!execs.length, 'no script, no real pointer');
  // The agent's pointer appears where it acts, hollow and without a glide; the click halo is drawn too.
  const move = pointer.find((event) => event.t === 'move')!;
  assert.equal(move.t === 'move' && move.virtual, true);
  assert.ok(move.t === 'move' && move.ms === 0 && move.fromX === move.x && move.fromY === move.y);
  assert.ok(pointer.some((event) => event.t === 'click' && event.virtual === true));
  // The cursor the agent reads back is its own, not the person's.
  const cursor = await run('cursor_position') as { x: number; y: number };
  assert.ok(Math.abs(cursor.x - 10) <= 1 && Math.abs(cursor.y - 10) <= 1);
});

test('an application in the foreground mode keeps the real pointer, and naming it drops the free-pointer window', async () => {
  const helper = fakeHelper();
  const { run, pointer } = setup(helper, [{ app: 'TextEdit', mode: 'virtual' }, { app: 'Safari', mode: 'foreground' }]);
  await run('focus_window', { id: '100:1' });
  await run('focus_window', { id: '200:2' });
  assert.ok(helper.calls.some((call) => call.cmd === 'focus_window' && call.args.id === '200:2'), 'a foreground window is raised as before');
  await run('click', { x: 10, y: 10 });
  const [click] = inputs(helper);
  assert.equal(click!.args.target, undefined, 'the real pointer, the application in front');
  assert.ok(click!.args.motion, 'with its glide');
  assert.ok(pointer.every((event) => !('virtual' in event)));
});

test('the window in front is driven with a free pointer when its application is in that mode', async () => {
  const helper = fakeHelper({ windows: [{ ...TEXTEDIT, focused: true }, { ...SAFARI, focused: false }] });
  const { run } = setup(helper, [{ app: 'TextEdit', mode: 'virtual' }]);
  await run('type', { text: 'hello' });
  const [typed] = inputs(helper);
  assert.deepEqual(typed!.args.target, { windowId: '100:1' });
  assert.equal(typed!.args.verify, true, 'a typed text is checked');
});

test('a point outside the agent\'s window is refused before anything is posted', async () => {
  const helper = fakeHelper();
  const { run } = setup(helper, [{ app: 'TextEdit', mode: 'virtual' }]);
  await run('focus_window', { id: '100:1' });
  // No capture of the window yet: the coordinates are read in a picture of the whole screen, and this one
  // lands right of the window (TextEdit covers 100..900 × 100..700 points).
  await assert.rejects(run('click', { x: 1000, y: 600 }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'point_outside_window');
  assert.equal(inputs(helper).length, 0);
});

test('an application that did not take a typed text is refused, for that text and every later action, with no fallback', async () => {
  const helper = fakeHelper({ effect: 'unchanged' });
  const { run, execs } = setup(helper, [{ app: 'TextEdit', mode: 'virtual' }]);
  await run('focus_window', { id: '100:1' });
  await assert.rejects(run('type', { text: 'hello' }), unsupported);
  const posted = inputs(helper).length;
  await assert.rejects(run('click', { x: 10, y: 10 }), unsupported);
  assert.equal(inputs(helper).length, posted, 'refused up front: nothing more is posted');
  assert.ok(!execs.length, 'never the real keyboard instead');
});

test('an application known to ignore posted events is refused up front, with the Foreground mode proposed', async () => {
  const helper = fakeHelper();
  const { run } = setup(helper, [{ app: 'TextEdit', mode: 'virtual' }], { lists: { works: [], refuses: ['com.apple.TextEdit'] } });
  await assert.rejects(run('focus_window', { id: '100:1' }), (e: unknown) => unsupported(e) && (e as ComputerCommandError).app?.needs === 'foreground');
  assert.equal(inputs(helper).length, 0);
});

test('a send that fails leaves no free pointer drawn where it aimed', async () => {
  const helper = fakeHelper({ failInput: true });
  const { run, pointer } = setup(helper, [{ app: 'TextEdit', mode: 'virtual' }]);
  await run('focus_window', { id: '100:1' });
  await run('screenshot');
  await assert.rejects(run('click', { x: 10, y: 10 }));
  assert.equal(inputs(helper).length, 1, 'the send was attempted');
  assert.equal(pointer.length, 0, 'no pointer, no click halo');
});

test('a helper without virtual_input refuses the mode: it would have used the real pointer', async () => {
  const helper = fakeHelper({ features: [] });
  const { run } = setup(helper, [{ app: 'TextEdit', mode: 'virtual' }]);
  await assert.rejects(run('focus_window', { id: '100:1' }), unsupported);
  await assert.rejects(run('screenshot', { windowId: '100:1' }), unsupported);
  assert.equal(inputs(helper).length, 0);
  assert.ok(!helper.calls.some((call) => call.cmd === 'screenshot'));
});

test('open_app in the free-pointer mode leaves the application behind and names its window', async () => {
  const helper = fakeHelper();
  const { run } = setup(helper, [{ app: 'TextEdit', mode: 'virtual' }]);
  const opened = await run('open_app', { app: 'TextEdit' }) as { virtual?: boolean; windowId?: string };
  assert.equal(opened.virtual, true);
  const open = helper.calls.find((call) => call.cmd === 'open_app')!;
  assert.equal(open.args.activate, false);
  await run('key', { keys: 'Enter' });
  assert.deepEqual(inputs(helper)[0]!.args.target, { windowId: '100:1' });
});

test('Timon is never the agent\'s window, with a free pointer or not', async () => {
  const helper = fakeHelper({ windows: [SAFARI, TIMON] });
  const { run } = setup(helper, [{ app: 'Timon', mode: 'virtual' }]);
  await assert.rejects(run('focus_window', { id: '300:3' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_timon_page');
});

test('an agent with no application in that mode takes the usual path, with no extra lookup', async () => {
  const helper = fakeHelper();
  const { run } = setup(helper, [{ app: 'Safari', mode: 'foreground' }]);
  await run('click', { x: 10, y: 10 });
  assert.equal(inputs(helper)[0]!.args.target, undefined);
  assert.equal(helper.calls.filter((call) => call.cmd === 'list_windows').length, 0, 'the free-pointer route is not looked up');
});

test('the probe of an open window offers the free pointer for an application known to take it', async () => {
  const helper = fakeHelper();
  const { svc } = setup(helper, []);
  const answer = await svc.handle('human', parseComputerCommand('a11y_probe_app', { windowId: '100:1' }), []) as { verdict: string; virtualInput?: string };
  assert.equal(answer.virtualInput, 'works');
  const other = await svc.handle('human', parseComputerCommand('a11y_probe_app', { windowId: '200:2' }), []) as { virtualInput?: string };
  assert.equal(other.virtualInput, undefined, 'nothing is suggested for an application the study does not name');
});
