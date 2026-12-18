// The service with Cua Driver as its engine: what it asks Cua for, what it still refuses before asking, and the
// fallback when Cua is absent. Cua is a scripted port (its real socket is covered in computer-use-cua.test.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { ComputerUseService, type ComputerUseDeps } from './computer-use-service.js';
import { ComputerCommandError, parseComputerCommand, parseComputerRequest } from './computer-use-protocol.js';
import { createFakeA11yBackend } from './computer-use-a11y-fake.js';
import type { A11yRawNode } from './computer-use-a11y.js';
import { captureIsolatedWindow } from './computer-use-capture.js';
import { CuaError, type CuaToolResult } from './computer-use-cua.js';
import type { CuaPort, CuaSessionPort } from './computer-use-cua-engine.js';
import type { AllowedApp } from './computer-use-protocol.js';
import type { SystemCommand } from './computer-use-input.js';
import { decodePng, drawMarks, encodePng } from './computer-use-marks-draw.js';

const display = { width: 1440, height: 900, scaleFactor: 2 };
const CALC = { window_id: 1726, pid: 9883, app_name: 'Calculatrice', title: 'Calculatrice', bounds: { x: 100, y: 200, width: 230, height: 408 }, is_on_screen: true, on_current_space: true, layer: 0, z_index: 5 };
const OWN = { window_id: 2000, pid: 4242, app_name: 'Timon', title: 'Timon', bounds: { x: 0, y: 0, width: 800, height: 600 }, is_on_screen: true, on_current_space: true, layer: 0, z_index: 9 };
const APPS = { apps: [{ name: 'Calculator', bundle_id: 'com.apple.calculator', pid: 9883, running: true, launch_path: '/System/Applications/Calculator.app' }, { name: 'Notes', bundle_id: 'com.apple.Notes', running: false, launch_path: '/System/Applications/Notes.app' }] };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64');

const ok = (data: Record<string, unknown> = {}): CuaToolResult => ({ data, text: '', images: [] });

/** A scripted Cua session: every call is recorded, `script` answers by tool name (a function, an answer or an error). */
function fakeCua(script: Record<string, (args: Record<string, unknown>) => CuaToolResult | Error> = {}, windows: unknown[] = [CALC]) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  let ended = 0;
  const session: CuaSessionPort = {
    async call(tool, args = {}) {
      calls.push({ tool, args });
      const handler = script[tool];
      const answer = handler ? handler(args) : defaults(tool);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    async end() { ended += 1; },
  };
  function defaults(tool: string): CuaToolResult {
    switch (tool) {
      case 'list_windows': return ok({ windows });
      case 'list_apps': return ok(APPS);
      case 'check_permissions': return ok({ accessibility: true, screen_recording: true });
      default: return ok();
    }
  }
  const sessions: string[] = [];
  const port: CuaPort = { ready: async () => 'cua-driver', session: (id) => { sessions.push(id); return session; } };
  return { port, calls, sessions, ended: () => ended, of: (tool: string) => calls.filter((c) => c.tool === tool) };
}

const MAC_ID = `${CALC.pid}:${CALC.window_id}`;
const NATIVE_ELEMENTS: A11yRawNode[] = [
  { path: '0', role: 'window', name: 'Calculatrice', enabled: true, actions: [], bounds: CALC.bounds },
  { path: '0.3', role: 'button', name: '7', enabled: true, actions: ['press'], bounds: { x: 110, y: 300, width: 40, height: 40 } },
  { path: '0.4', role: 'textfield', name: 'Search', value: 'ordinary', enabled: true, actions: ['set_value'], bounds: { x: 110, y: 250, width: 100, height: 20 } },
  { path: '0.5', role: 'textfield', name: 'Password', enabled: true, actions: [] },
];

function setup(cua: CuaPort | undefined, overrides: Partial<ComputerUseDeps> = {}, allowed: readonly AllowedApp[] = [{ app: 'Calculator', mode: 'foreground' }]) {
  const clock = { now: 1_000_000 };
  const platform = overrides.platform ?? 'darwin';
  const nativeId = platform === 'darwin' ? MAC_ID : String(CALC.window_id);
  const a11y = createFakeA11yBackend({ [nativeId]: NATIVE_ELEMENTS });
  const native = { id: nativeId, app: CALC.app_name, title: CALC.title, pid: CALC.pid, focused: true, bounds: CALC.bounds };
  const svc = new ComputerUseService({
    platform: 'darwin', env: {},
    display: () => display,
    cursor: () => ({ x: 0, y: 0 }),
    capture: async () => Buffer.from([0xff, 0xd8]),
    screenPermission: () => 'granted',
    sleep: async (ms) => { clock.now += ms; },
    now: () => clock.now,
    activeMs: 30,
    a11y,
    ownPids: () => [4242],
    ...(cua ? { cua } : {}),
    exec: async (command: SystemCommand) => {
      if (command.args[3]?.includes('CGWindowListCopyWindowInfo(option, 0)')) return { stdout: JSON.stringify([native]) };
      if (command.env?.TIMON_CU_QUERY?.includes('"q":"windows"')) return { stdout: JSON.stringify([native]) };
      if (command.env?.TIMON_CU_QUERY?.includes('"q":"rect"')) return { stdout: JSON.stringify(native.bounds) };
      return { stdout: 'true' };
    },
    ...overrides,
  });
  const run = (name: string, args: Record<string, unknown> = {}, actor: 'agent' | 'human' = 'agent') =>
    svc.handle(actor, parseComputerRequest(name, args), allowed, 'foreground', null, 'coder');
  return { svc, run, clock, a11y };
}

test('a driver approval rejects a newly selected window or a replaced coordinate frame', async () => {
  const other = { ...CALC, window_id: 1, title: 'Second window', z_index: 2 };
  const cua = fakeCua({ get_window_state: () => ok({ screenshot_png_b64: PNG, screenshot_width: 460, screenshot_height: 816 }) }, [CALC, other]);
  const { run, clock } = setup(cua.port);
  const key = { command: 'key', args: { keys: 'Space' } };
  const { approval: keyApproval } = await run('prepare_action', key) as { approval: string };
  await run('focus_window', { id: '1' });
  await assert.rejects(run('confirmed_action', { ...key, approval: keyApproval }), { code: 'computer_action_target_changed' });
  assert.equal(cua.of('press_key').length, 0);

  const click = { command: 'click', args: { x: 100, y: 100 } };
  await run('screenshot', { windowId: '1726' });
  const { approval: clickApproval } = await run('prepare_action', click) as { approval: string };
  await run('screenshot', { windowId: '1726' });
  await assert.rejects(run('confirmed_action', { ...click, approval: clickApproval }), { code: 'computer_action_target_changed' });
  assert.equal(cua.of('click').length, 0);

  const { approval } = await run('prepare_action', click) as { approval: string };
  await assert.rejects(run('confirmed_action', { ...click, args: { x: 101, y: 100 }, approval }), { code: 'computer_action_target_changed' });
  await run('confirmed_action', { ...click, approval });
  assert.deepEqual(cua.of('click').map(({ args }) => args), [{ pid: CALC.pid, window_id: CALC.window_id, x: 100, y: 100, button: 'left' }]);

  const { approval: expired } = await run('prepare_action', click) as { approval: string };
  clock.now += 46_000;
  await assert.rejects(run('confirmed_action', { ...click, approval: expired }), { code: 'computer_action_target_changed' });
  assert.equal(cua.of('click').length, 1);
});

test('a driver approval for a mark is invalidated even if a new capture numbers the same element', async () => {
  const picture = white(230, 408);
  const cua = fakeCua({ get_window_state: () => ok({
    screenshot_png_b64: picture.toString('base64'), screenshot_width: 230, screenshot_height: 408,
  }) });
  const { run } = setup(cua.port);
  const capture = () => run('screenshot', { marks: true });
  const request = { command: 'click', args: { mark: 1 } };
  await capture();
  const { approval } = await run('prepare_action', request) as { approval: string };
  await capture();
  await assert.rejects(run('confirmed_action', { ...request, approval }), { code: 'computer_action_target_changed' });
  assert.equal(cua.of('click').length, 0);
});

test('list_windows comes from Cua: its ids, the front window by z_index, the app Timon calls it', async () => {
  const cua = fakeCua({}, [CALC, { ...CALC, window_id: 1, title: 'behind', z_index: 2 }]);
  const { run, svc } = setup(cua.port);
  const windows = await run('list_windows') as Array<{ id: string; focused: boolean; app: string }>;
  assert.deepEqual(windows.map((w) => [w.id, w.focused, w.app]), [['1726', true, 'Calculatrice'], ['1', false, 'Calculatrice']]);
  assert.equal((await svc.status()).engine, 'cua');
  assert.deepEqual(cua.sessions, ['coder'], 'one Cua session per agent');
});

test('stable polls only the selected Cua window at thumbnail resolution and returns no pixels', async () => {
  const cua = fakeCua({ get_window_state: () => ok({ screenshot_png_b64: PNG, screenshot_width: 27, screenshot_height: 96 }) });
  const { run } = setup(cua.port, { sampleChange: () => Buffer.alloc(96 * 60) });
  const answer = await run('wait_for', { condition: 'stable', windowId: '1726' });
  assert.deepEqual(answer, { met: true, waitedMs: 300, condition: 'stable', quietMs: 300 });
  assert.deepEqual(cua.of('get_window_state').map(({ args }) => args), Array.from({ length: 3 }, () => ({
    pid: CALC.pid, window_id: CALC.window_id, include_accessibility_tree: false, max_dimension: 96,
  })));
});

test('a screen-region copy is refused for screenshots and stability waits', async () => {
  const cua = fakeCua({ get_window_state: () => ok({ screenshot_png_b64: PNG, screenshot_width: 27, screenshot_height: 96, screenshot_composited: true }) });
  const { run } = setup(cua.port);
  for (const [command, args] of [['screenshot', {}], ['wait_for', { condition: 'stable' }]] as const) {
    await assert.rejects(run(command, args), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_capture_isolation_unavailable');
  }
});

test('Windows uses the isolated source even when the driver supplies unlabelled pixels', async () => {
  const cua = fakeCua({ get_window_state: () => ok({ screenshot_png_b64: PNG, screenshot_width: 27, screenshot_height: 96 }) });
  const isolated = Buffer.from([0xff, 0xd8, 0xff]);
  const { run } = setup(cua.port, {
    platform: 'win32',
    captureIsolated: async (size, windowId) => {
      assert.deepEqual(size, { width: 27, height: 96 });
      assert.equal(windowId, String(CALC.window_id));
      return isolated;
    },
  });
  const shot = await run('screenshot') as { data: string; mimeType: string };
  assert.equal(shot.data, isolated.toString('base64'));
  assert.equal(shot.mimeType, 'image/jpeg');
});

test('tree and element searches use native reads while the driver is available', async () => {
  const cua = fakeCua({ get_window_state: () => { throw new Error('The driver must never be asked for accessibility values.'); } });
  const { run, a11y } = setup(cua.port);
  const tree = await run('a11y_tree') as { nodes: { name: string; value?: string }[] };
  assert.deepEqual(tree.nodes.map(({ name, value }) => [name, value]), [
    ['Calculatrice', undefined], ['7', undefined], ['Search', 'ordinary'], ['Password', undefined],
  ]);
  assert.deepEqual(await run('wait_for', { condition: 'element', query: 'ordinary', windowId: '1726' }),
    { met: true, waitedMs: 0, condition: 'element', elementId: `${MAC_ID}#0.4` });
  assert.equal(a11y.reads.length, 2);
  assert.equal(cua.of('get_window_state').length, 0);
});

test('missing native accessibility never falls back to the driver tree for reads or marks', async () => {
  const cua = markedCua();
  const { run } = setup(cua.port, { a11y: createFakeA11yBackend({}, 'missing') });
  const unavailable = (error: unknown) => error instanceof ComputerCommandError && error.code === 'a11y_unavailable';
  await assert.rejects(run('a11y_tree'), unavailable);
  await assert.rejects(run('wait_for', { condition: 'element', query: 'Search', timeoutMs: 0 }), unavailable);
  const screenshot = await run('screenshot', { marks: true }) as Shot;
  assert.deepEqual([screenshot.marks, screenshot.marksUnavailable], [[], true]);
  assert.equal(cua.of('get_window_state').length, 1);
});

test('an application is judged by every name it has: the localized window name, the bundle and Cua\'s own name', async () => {
  for (const app of ['Calculatrice', 'com.apple.calculator', 'Calculator']) {
    const cua = fakeCua();
    const { run } = setup(cua.port, {}, [{ app, mode: 'foreground' }]);
    const tree = await run('a11y_tree', { windowId: '1726' }) as { nodes: unknown[] };
    assert.equal(tree.nodes.length, 4, app);
  }
});

test('a window of an application that is not allowed is refused, and Cua is never asked to read or act in it', async () => {
  const cua = fakeCua();
  const { run } = setup(cua.port, {}, [{ app: 'TextEdit', mode: 'foreground' }]);
  for (const [name, args] of [['a11y_tree', { windowId: '1726' }], ['screenshot', { windowId: '1726' }], ['focus_window', { id: '1726' }]] as const) {
    await assert.rejects(run(name, args), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_app_not_allowed', name);
  }
  assert.equal(cua.of('get_window_state').length, 0);
  assert.equal(cua.of('bring_to_front').length, 0);
});

test('Timon\'s own windows are never driven, whatever the list says', async () => {
  const cua = fakeCua({}, [OWN, CALC]);
  const { run } = setup(cua.port, {}, [{ app: 'Timon', mode: 'foreground' }, { app: 'Calculator', mode: 'foreground' }]);
  await assert.rejects(run('focus_window', { id: '2000' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_timon_page');
  await assert.rejects(run('screenshot', { windowId: '2000' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_timon_page');
  assert.equal(cua.of('get_window_state').length, 0);
});

test('native trees map window bounds and their IDs support background accessibility actions', async () => {
  const cua = fakeCua();
  const { run, a11y } = setup(cua.port);
  const tree = await run('a11y_tree', { windowId: '1726', query: ' SEARCH ' }) as { nodes: Array<{ id: string; actions: string[]; bounds?: unknown }> };
  assert.deepEqual(tree.nodes.map((node) => node.id), [`${MAC_ID}#0`, `${MAC_ID}#0.4`]);
  assert.deepEqual(tree.nodes[1]!.bounds, { x: 10, y: 50, width: 100, height: 20 });
  assert.equal(a11y.reads[0]?.query, 'search');
  assert.deepEqual(await run('a11y_tree', { windowId: MAC_ID, query: 'search' }), { ...tree, unchanged: true });
  await run('a11y_action', { id: tree.nodes[1]!.id, action: 'set_value', value: 'sample' });
  assert.deepEqual(a11y.acts, [{ windowId: MAC_ID, path: '0.4', action: 'set_value', value: 'sample', background: true }]);
  assert.equal(cua.of('set_value').length, 0);
});

test('an element id of a window that was never read is stale, not guessed', async () => {
  const cua = fakeCua();
  const { run } = setup(cua.port);
  await assert.rejects(run('a11y_action', { id: `${MAC_ID}#0.3`, action: 'press' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'a11y_element_stale');
  assert.equal(cua.of('click').length, 0);
});

test('an application allowed in the background only is read and pressed through accessibility, never typed or clicked in', async () => {
  const cua = fakeCua();
  const { run, a11y } = setup(cua.port, {}, [{ app: 'Calculator', mode: 'background' }]);
  await run('a11y_tree', { windowId: '1726' });
  await run('a11y_action', { id: `${MAC_ID}#0.3`, action: 'press' });
  assert.equal(a11y.acts[0]?.background, true);
  await assert.rejects(run('a11y_action', { id: `${MAC_ID}#0.4`, action: 'focus' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_background_only');
  await assert.rejects(run('screenshot', { windowId: '1726' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_background_only');
  await assert.rejects(run('type', { text: 'x' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_background_only');
  assert.equal(cua.of('type_text').length, 0);
});

test('a window capture is Cua\'s picture, and the pixels that follow are sent to Cua as they are, in the background', async () => {
  const cua = fakeCua({ get_window_state: () => ok({ screenshot_png_b64: PNG, screenshot_width: 460, screenshot_height: 816, screenshot_mime_type: 'image/png', capture_id: 'capture_1' }) });
  const { run } = setup(cua.port);
  const shot = await run('screenshot', { windowId: '1726', maxWidth: 800, marks: true }) as { data: string; width: number; height: number; marksUnavailable?: boolean; window: { id: string } };
  assert.equal(shot.data, PNG);
  assert.deepEqual([shot.width, shot.height, shot.window.id, shot.marksUnavailable], [460, 816, '1726', true]);

  await run('click', { x: 120, y: 300 });
  await run('double_click', { x: 10, y: 20 });
  await run('drag', { fromX: 1, fromY: 2, toX: 30, toY: 40 });
  await run('type', { text: 'secret' });
  await run('key', { keys: 'cmd+shift+a' });
  await run('scroll', { x: 5, y: 6, deltaY: 300 });
  const sent = cua.calls.filter((c) => c.tool !== 'list_windows' && c.tool !== 'list_apps' && c.tool !== 'get_window_state' && c.tool !== 'check_permissions' && !/cursor/.test(c.tool)).map((c) => [c.tool, c.args]);
  assert.deepEqual(sent, [
    ['click', { pid: 9883, window_id: 1726, x: 120, y: 300, button: 'left' }],
    ['double_click', { pid: 9883, window_id: 1726, x: 10, y: 20 }],
    ['drag', { pid: 9883, window_id: 1726, from_x: 1, from_y: 2, to_x: 30, to_y: 40 }],
    ['type_text', { pid: 9883, window_id: 1726, text: 'secret' }],
    ['press_key', { pid: 9883, window_id: 1726, key: 'a', modifiers: ['cmd', 'shift'] }],
    ['scroll', { pid: 9883, window_id: 1726, x: 5, y: 6, direction: 'down', amount: 3 }],
  ]);
});

test('a pointer action with no Cua capture of a window takes the usual path (the screen it was aimed on)', async () => {
  const cua = fakeCua();
  const executed: SystemCommand[] = [];
  const { run } = setup(cua.port, { exec: async (command) => { executed.push(command); return { stdout: 'true' }; } });
  await assert.rejects(run('click', { x: 5, y: 5 }), (e: unknown) => e instanceof ComputerCommandError);
  assert.equal(cua.of('click').length, 0, 'Cua did not take it');
});

test('a screen Cua reports as locked refuses with computer_screen_locked, without echoing Cua\'s text', async () => {
  const cua = fakeCua({ list_windows: () => ok({ degraded_reason: 'screen_locked' }) });
  const { run, svc, a11y } = setup(cua.port);
  await assert.rejects(run('a11y_tree', { windowId: '1726' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_screen_locked' && e.statusCode === 409);
  assert.equal((await svc.status()).screenLocked, true);
  assert.equal(a11y.reads.length, 0);

  const refused = fakeCua({ get_window_state: () => new CuaError('refused', 'The screen is locked: password hunter2', { tool: 'get_window_state', degradedReason: 'screen_locked' }) });
  const second = setup(refused.port);
  await assert.rejects(second.run('screenshot', { windowId: '1726' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_screen_locked' && !e.message.includes('hunter2'));
});

test('Cua\'s own refusal code reaches the error code the journal records; the typed text never reaches the message', async () => {
  const cua = fakeCua({
    get_window_state: () => ok({ screenshot_png_b64: PNG, screenshot_width: 10, screenshot_height: 10 }),
    type_text: () => new CuaError('refused', 'Refused to type hunter2', { tool: 'type_text', refusal: 'target_focus_unconfirmed' }),
  });
  const { run } = setup(cua.port);
  await run('screenshot', { windowId: '1726' });
  await assert.rejects(run('type', { text: 'hunter2' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'cua_target_focus_unconfirmed' && !e.message.includes('hunter2'));
});

test('the emergency stop is checked before Cua is asked anything', async () => {
  const cua = fakeCua();
  const { run, svc } = setup(cua.port);
  svc.stop();
  await assert.rejects(run('list_windows'), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_stopped');
  assert.equal(cua.of('list_windows').length, 0);
});

test('open_app launches in the background after judging what the name resolves to; an unknown name is app_not_found', async () => {
  const cua = fakeCua({ launch_app: () => ok({ pid: 777, name: 'Calculator', windows: [{ ...CALC, window_id: 55, pid: 777 }] }) });
  const { run } = setup(cua.port);
  const opened = await run('open_app', { app: 'com.apple.calculator' }) as { windowId?: string; bundleId: string };
  assert.deepEqual(cua.of('launch_app')[0]!.args, { bundle_id: 'com.apple.calculator' });
  assert.equal(opened.windowId, '55');
  await assert.rejects(run('open_app', { app: 'Nope' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'app_not_found');
  const notes = setup(fakeCua().port, {}, [{ app: 'Calculator', mode: 'foreground' }]);
  await assert.rejects(notes.run('open_app', { app: 'Notes' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_app_not_allowed');
});

test('open_app on Linux sends Cua the launch path, never the desktop id it ignores there', async () => {
  const linuxApps = { apps: [
    { name: 'Calculator', bundle_id: 'org.gnome.Calculator', running: false, pid: 0, launch_path: 'gnome-calculator' },
    { name: 'Notes', bundle_id: null, running: false, launch_path: null },
  ] };
  const cua = fakeCua({ list_apps: () => ok(linuxApps), launch_app: () => ok({ pid: 777, name: 'gnome-calculator', windows: [{ ...CALC, window_id: 55, pid: 777 }] }) });
  const { run } = setup(cua.port, { platform: 'linux', env: { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' } }, [{ app: 'Calculator', mode: 'foreground' }, { app: 'Notes', mode: 'foreground' }]);
  for (const app of ['org.gnome.Calculator', 'gnome-calculator', 'Calculator']) {
    const opened = await run('open_app', { app }) as { windowId?: string };
    assert.equal(opened.windowId, '55', app);
  }
  assert.deepEqual(cua.of('launch_app').map((c) => c.args), Array(3).fill({ launch_path: 'gnome-calculator' }));
  await run('open_app', { app: 'Notes' });
  assert.deepEqual(cua.of('launch_app')[3]!.args, { name: 'Notes' }, 'no launch path: the name');
});

// What Cua 0.73 lists on Windows 11: a Store app's bundle_id is its family name alone, its launch path holds the full id.
const WIN_APPS = { apps: [
  { name: 'Paint', bundle_id: 'Microsoft.Paint_8wekyb3d8bbwe', kind: 'uwp', running: false, launch_path: 'shell:appsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App' },
  { name: 'Notepad++', bundle_id: null, kind: 'desktop', running: false, launch_path: 'C:\\Program Files\\Notepad++\\notepad++.exe' },
] };
const PAINT_ALLOWED = [{ app: 'Paint', mode: 'foreground' as const }, { app: 'Notepad++', mode: 'foreground' as const }];

test('open_app on Windows activates a Store application by its full id, never by its family name, which Explorer opens as a folder', async () => {
  // Cua's own answer to an activation: the windows carry neither the process nor the application.
  const cua = fakeCua({ list_apps: () => ok(WIN_APPS), launch_app: () => ok({ pid: 11028, name: 'Microsoft.Paint_8wekyb3d8bbwe!App', windows: [{ window_id: 197008, title: 'Untitled - Paint', is_on_screen: true, layer: 0, z_index: 0 }] }) });
  const { run } = setup(cua.port, { platform: 'win32' }, PAINT_ALLOWED);
  for (const app of ['Paint', 'Microsoft.Paint_8wekyb3d8bbwe']) {
    const opened = await run('open_app', { app }) as { name: string; windowId?: string; pid?: number; launched: boolean };
    assert.deepEqual([opened.name, opened.windowId, opened.pid, opened.launched], ['Paint', '197008', 11028, true], app);
  }
  assert.deepEqual(cua.of('launch_app').map((c) => c.args), Array(2).fill({ aumid: 'Microsoft.Paint_8wekyb3d8bbwe!App' }));
});

test('open_app on Windows waits for a Store application\'s window when the activation answers before it', async () => {
  let looks = 0;
  const paint = { window_id: 197008, pid: 11028, app_name: 'PaintApp.exe', title: 'Untitled - Paint', is_on_screen: true, layer: 0, z_index: 3 };
  const cua = fakeCua({
    list_apps: () => ok(WIN_APPS),
    launch_app: () => ok({ pid: 11028, name: 'Microsoft.Paint_8wekyb3d8bbwe!App', windows: [] }),
    list_windows: () => { looks += 1; return ok({ windows: looks < 3 ? [CALC] : [CALC, paint] }); },
  });
  const { run } = setup(cua.port, { platform: 'win32' }, PAINT_ALLOWED);
  const opened = await run('open_app', { app: 'Paint' }) as { windowId?: string };
  assert.equal(opened.windowId, '197008');
  assert.equal(looks, 3);
});

test('open_app on Windows answers app_launch_failed, not launched, when no window of the Store application appears', async () => {
  for (const launched of [{ pid: 11028, windows: [] }, { pid: 0, name: 'Microsoft.Paint_8wekyb3d8bbwe', windows: [] }]) {
    const cua = fakeCua({ list_apps: () => ok(WIN_APPS), launch_app: () => ok(launched) });
    const { run, clock } = setup(cua.port, { platform: 'win32' }, PAINT_ALLOWED);
    const started = clock.now;
    await assert.rejects(run('open_app', { app: 'Paint' }), (e: unknown) => e instanceof ComputerCommandError && e.code === 'app_launch_failed' && /Paint could not be started/.test(e.message));
    assert.ok(clock.now - started <= 10_000, 'the wait is bounded');
  }
});

test('open_app on Windows still starts a classic application by its path, without waiting for a window', async () => {
  const cua = fakeCua({ list_apps: () => ok(WIN_APPS), launch_app: () => ok({ pid: 5120, name: 'notepad++.exe', windows: [] }) });
  const { run } = setup(cua.port, { platform: 'win32' }, PAINT_ALLOWED);
  const opened = await run('open_app', { app: 'Notepad++' }) as { name: string; pid?: number; windowId?: string };
  assert.deepEqual(cua.of('launch_app')[0]!.args, { name: 'C:\\Program Files\\Notepad++\\notepad++.exe' });
  assert.deepEqual([opened.name, opened.pid, opened.windowId], ['notepad++.exe', 5120, undefined]);
  assert.equal(cua.of('list_windows').length, 0);
});

test('wait_for windows polls the driver and element polling follows the selected native window', async () => {
  const cua = fakeCua();
  const a11y = createFakeA11yBackend({ [MAC_ID]: [] });
  const { run, clock } = setup(cua.port, { a11y, sleep: async (ms) => { clock.now += ms; a11y.setTree(MAC_ID, NATIVE_ELEMENTS); } });
  const w = await run('wait_for', { condition: 'window', match: 'calcul', timeoutMs: 100 }) as { met: boolean; windowId: string };
  assert.deepEqual([w.met, w.windowId], [true, '1726']);
  const e = await run('wait_for', { condition: 'element', query: 'search', windowId: '1726', timeoutMs: 2000 }) as { met: boolean; elementId: string };
  assert.deepEqual([e.met, e.elementId], [true, `${MAC_ID}#0.4`]);
  assert.deepEqual(a11y.reads.map((read) => read.windowId), [MAC_ID, MAC_ID]);
  assert.equal(cua.of('get_window_state').length, 0);
});

test('without Cua (absent, or too old) the usual path answers and the status shows no engine', async () => {
  const absent: CuaPort = { ready: async () => { throw new CuaError('absent', 'none'); }, session: () => { throw new Error('never'); } };
  const { run, svc } = setup(absent, { exec: async () => ({ stdout: 'true' }) });
  assert.deepEqual(await run('list_windows'), []);
  assert.equal((await svc.status()).engine, undefined);
});

test('dispose ends the Cua sessions once', async () => {
  const cua = fakeCua();
  const { run, svc } = setup(cua.port);
  await run('list_windows');
  svc.dispose();
  svc.dispose();
  assert.equal(cua.ended(), 1);
});

// ── The agent's cursor and virtual screen ───────────────────────────────────

import { DEFAULT_CURSOR_SETTINGS, type AgentCursorSettings } from './computer-use-cua-cursor.js';

const SHOT = (): CuaToolResult => ok({ screenshot_png_b64: PNG, screenshot_width: 460, screenshot_height: 816, screenshot_mime_type: 'image/png' });

function cursorStore(initial: Partial<AgentCursorSettings> = {}) {
  let current: AgentCursorSettings = { ...DEFAULT_CURSOR_SETTINGS, ...initial };
  return { read: () => current, write: (patch: Partial<AgentCursorSettings>) => { current = { ...current, ...patch }; } };
}

test('a session starts the cursor under the agent\'s name, leaves the glide to the click, and stops it on Stop', async () => {
  const cua = fakeCua({ get_window_state: SHOT });
  const names: Array<string | undefined> = [];
  const port: CuaPort = { ready: cua.port.ready, session: (id, name) => { names.push(name); return cua.port.session(id, name); } };
  const { svc, run } = setup(port, { cursorSettings: cursorStore() });
  await run('screenshot', { windowId: '1726' });
  assert.deepEqual(names, ['coder']);
  assert.deepEqual(cua.of('set_agent_cursor_enabled').map((c) => c.args), [{ enabled: true }]);
  assert.equal(cua.of('set_agent_cursor_badge').length, 1);
  assert.equal(cua.of('set_agent_cursor_motion')[0]?.args.style, 'adaptive');
  await run('click', { x: 30, y: 40 });
  // The driver glides the cursor by itself inside a click: a move first would play the animation twice.
  assert.equal(cua.of('move_cursor').length, 0);
  await run('move', { x: 50, y: 60 });
  assert.deepEqual(cua.of('move_cursor').map((c) => c.args), [
    { target: { kind: 'window', pid: CALC.pid, window_id: CALC.window_id }, x: 50, y: 60 },
  ]);
  svc.stop();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(cua.of('set_agent_cursor_enabled').map((c) => c.args), [{ enabled: true }, { enabled: false }]);
});

test('Windows glides in absolute screen coordinates but delivers the gestures in capture pixels', async () => {
  const win = { ...CALC };
  const cua = fakeCua({ get_window_state: SHOT }, [win]);
  const { run } = setup(cua.port, {
    platform: 'win32',
    display: () => ({ ...display, originX: -1440, originY: 100 }),
    captureIsolated: async () => Buffer.from(PNG, 'base64'),
  });
  await run('screenshot', { windowId: '1726' });
  // The window moved to a second monitor after the 2x capture.
  win.bounds = { ...CALC.bounds, x: -600, y: 300 };
  await run('move', { x: 50, y: 60 });
  await run('drag', { fromX: 20, fromY: 80, toX: 110, toY: 120 });
  await run('scroll', { x: 100, y: 150, deltaY: 100 });
  const at = { pid: CALC.pid, window_id: CALC.window_id };
  const target = { kind: 'window', ...at };
  assert.deepEqual(cua.calls.filter((c) => ['move_cursor', 'drag', 'scroll'].includes(c.tool)), [
    { tool: 'move_cursor', args: { target, x: -575, y: 330 } },
    { tool: 'move_cursor', args: { target, x: -590, y: 340 } },
    { tool: 'drag', args: { ...at, from_x: 20, from_y: 80, to_x: 110, to_y: 120 } },
    { tool: 'move_cursor', args: { target, x: -550, y: 375 } },
    { tool: 'scroll', args: { ...at, x: 100, y: 150, direction: 'down', amount: 1 } },
  ]);
});

test('Windows skips only the glide when the window has no screen bounds', async () => {
  const cua = fakeCua({ get_window_state: SHOT }, [{ ...CALC, bounds: undefined }]);
  const { run } = setup(cua.port, { platform: 'win32', captureIsolated: async () => Buffer.from(PNG, 'base64') });
  await run('screenshot', { windowId: '1726' });
  await run('scroll', { x: 50, y: 60, deltaY: 100 });
  assert.equal(cua.of('move_cursor').length, 0);
  assert.equal(cua.of('scroll').length, 1);
});

test('with the cursor off nothing is drawn by Cua and the free-pointer drawing stays', async () => {
  const cua = fakeCua({ get_window_state: SHOT });
  const drawn: unknown[] = [];
  const { run } = setup(cua.port, { cursorSettings: cursorStore({ enabled: false }), onPointer: (event) => { drawn.push(event); } });
  await run('screenshot', { windowId: '1726' });
  await run('click', { x: 30, y: 40 });
  assert.equal(cua.of('set_agent_cursor_enabled').length, 0);
  assert.equal(cua.of('move_cursor').length, 0);
  assert.ok(drawn.length > 0);
});

test('with Cua\'s cursor on the macOS free pointer is not drawn', async () => {
  const cua = fakeCua({ get_window_state: SHOT });
  const drawn: unknown[] = [];
  const { run } = setup(cua.port, { cursorSettings: cursorStore(), onPointer: (event) => { drawn.push(event); } });
  await run('screenshot', { windowId: '1726' });
  await run('click', { x: 30, y: 40 });
  assert.equal(cua.of('click').length, 1);
  assert.deepEqual(drawn.filter((e) => (e as { virtual?: boolean }).virtual), []);
});

test('the virtual screen is created, the window placed once, and the screen removed at the end of the burst', async () => {
  const cua = fakeCua({ get_window_state: SHOT, agent_display: (args) => (args.action === 'create' ? ok({ display_id: 7, x: 3000, y: 0, width: 1920, height: 1080 }) : ok()) });
  const { run, clock, svc } = setup(cua.port, { cursorSettings: cursorStore({ virtualDisplay: true }) });
  await run('screenshot', { windowId: '1726' });
  await run('click', { x: 30, y: 40 });
  assert.equal(cua.of('agent_display').filter((c) => c.args.action === 'create').length, 1);
  assert.equal(cua.of('set_window_frame').length, 1);
  assert.equal(cua.of('set_window_frame')[0]?.args.x, 3000);
  clock.now += 60_000;
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(cua.of('agent_display').map((c) => c.args.action), ['create', 'remove']);
  svc.dispose();
});

test('cursor_settings is a person\'s: it reads, validates and stores', async () => {
  const store = cursorStore();
  const { run } = setup(undefined, { cursorSettings: store });
  await assert.rejects(run('cursor_settings', {}), (e: ComputerCommandError) => e.statusCode === 403);
  const read = await run('cursor_settings', {}, 'human') as AgentCursorSettings;
  assert.equal(read.enabled, true);
  await run('cursor_settings', { style: 'signature_arc', virtualDisplay: true, displayWidth: 2560 }, 'human');
  assert.equal(store.read().style, 'signature_arc');
  assert.equal(store.read().displayWidth, 2560);
  assert.throws(() => parseComputerCommand('cursor_settings', { style: 'wild' }), ComputerCommandError);
  assert.throws(() => parseComputerCommand('cursor_settings', { displayWidth: 100 }), ComputerCommandError);
  assert.throws(() => parseComputerCommand('cursor_settings', { extra: 1 }), ComputerCommandError);
});

// ── Marks through Cua ───────────────────────────────────────────────────────

const white = (width: number, height: number): Buffer => encodePng({ width, height, rgba: new Uint8Array(width * height * 4).fill(255) });

function markedCua(windows: unknown[] = [CALC]) {
  const picture = white(460, 816).toString('base64');
  return fakeCua({
    get_window_state: (args) => {
      assert.equal(args.include_accessibility_tree, false, 'a capture must skip the driver accessibility walk');
      return ok({ screenshot_png_b64: picture, screenshot_width: 460, screenshot_height: 816, screenshot_mime_type: 'image/png' });
    },
  }, windows);
}

type Shot = { data: string; mimeType: string; marks: Array<{ n: number; id: string; role: string; name: string; x: number; y: number; w: number; h: number }>; marksUnavailable?: boolean };

test('a capture with marks numbers the actionable elements, in the capture\'s pixels, and draws them on the picture', async () => {
  const cua = markedCua();
  const { run } = setup(cua.port);
  const shot = await run('screenshot', { windowId: '1726', maxWidth: 800, marks: true }) as Shot;
  assert.equal(shot.marksUnavailable, undefined);
  // The window is 230×408 points and the capture 460×816 pixels: ×2, from the window's own corner.
  assert.deepEqual(shot.marks, [
    { n: 1, id: `${MAC_ID}#0.4`, role: 'textfield', name: 'Search', x: 20, y: 100, w: 200, h: 40 },
    { n: 2, id: `${MAC_ID}#0.3`, role: 'button', name: '7', x: 20, y: 200, w: 80, h: 80 },
  ]);
  const read = cua.of('get_window_state')[0]!.args;
  assert.equal(read.include_accessibility_tree, false);
  const image = decodePng(Buffer.from(shot.data, 'base64'))!;
  const at = (x: number, y: number) => [...image.rgba.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
  assert.deepEqual(at(20, 200), [230, 40, 40]);
  assert.deepEqual(at(300, 700), [255, 255, 255]);
});

test('Windows uses the isolated Electron source in JPEG by default and PNG when drawing marks', async () => {
  const cua = fakeCua({ get_window_state: (args) => {
    assert.equal(args.include_accessibility_tree, false);
    return SHOT();
  } });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff]);
  const png = white(460, 816);
  const encoders: string[] = [];
  const image = {
    isEmpty: () => false,
    resize: () => image,
    toJPEG: () => { encoders.push('jpeg'); return jpeg; },
    toPNG: () => { encoders.push('png'); return png; },
  };
  const { run } = setup(cua.port, {
    platform: 'win32',
    captureIsolated: (size, windowId, format) => captureIsolatedWindow(async (options) => {
      assert.deepEqual(options, { types: ['window'], thumbnailSize: { width: 460, height: 816 } });
      const other = { ...image, resize: () => { throw new Error('Other windows must not be encoded.'); } };
      return [{ id: 'window:9:0', thumbnail: other }, { id: 'window:1726:0', thumbnail: image }];
    }, size, windowId, format),
  });
  const plain = await run('screenshot', { windowId: '1726' }) as Shot;
  assert.equal(plain.mimeType, 'image/jpeg');
  assert.equal(plain.data, jpeg.toString('base64'));
  const marked = await run('screenshot', { windowId: '1726', marks: true }) as Shot;
  assert.deepEqual(encoders, ['jpeg', 'png']);
  assert.equal(marked.mimeType, 'image/png');
  assert.equal(marked.marksUnavailable, undefined);
  assert.deepEqual(marked.marks.map(({ id }) => id), ['1726#0.4', '1726#0.3']);
  await run('move', { mark: 1 });
  assert.deepEqual(cua.of('move_cursor').map((c) => c.args), [
    { target: { kind: 'window', pid: CALC.pid, window_id: CALC.window_id }, x: 160, y: 260 },
  ]);
  const picture = decodePng(Buffer.from(marked.data, 'base64'))!;
  const at = (x: number, y: number) => [...picture.rgba.slice((y * picture.width + x) * 4, (y * picture.width + x) * 4 + 3)];
  assert.deepEqual(at(20, 200), [230, 40, 40]);
  assert.deepEqual(at(300, 700), [255, 255, 255]);
});

test('marked accessibility actions use native paths and pointer gestures use the marked pixels', async () => {
  const cua = markedCua();
  const { run, a11y } = setup(cua.port);
  await run('screenshot', { windowId: '1726', maxWidth: 800, marks: true });
  await run('a11y_action', { mark: 2, action: 'press' });
  await run('click', { mark: 2 });
  await run('double_click', { mark: 2 });
  await run('click', { mark: 2, button: 'right' });
  await run('scroll', { mark: 1, deltaY: 100 });
  assert.deepEqual(a11y.acts, [{ windowId: MAC_ID, path: '0.3', action: 'press', background: true }]);
  const sent = cua.calls.filter((c) => ['click', 'double_click', 'scroll'].includes(c.tool)).map((c) => [c.tool, c.args]);
  assert.deepEqual(sent, [
    ['click', { pid: 9883, window_id: 1726, x: 60, y: 240, button: 'left' }],
    ['double_click', { pid: 9883, window_id: 1726, x: 60, y: 240 }],
    ['click', { pid: 9883, window_id: 1726, x: 60, y: 240, button: 'right' }],
    ['scroll', { pid: 9883, window_id: 1726, x: 120, y: 120, direction: 'down', amount: 1 }],
  ]);
});

test('a number refuses when no annotated capture holds it, the window was read again, or the window moved', async () => {
  const stale = (e: unknown) => e instanceof ComputerCommandError && e.code === 'mark_stale';
  const cua = markedCua();
  const { run } = setup(cua.port);
  await assert.rejects(run('click', { mark: 1 }), stale);
  await assert.rejects(run('a11y_action', { mark: 1, action: 'press' }), stale);
  await run('screenshot', { windowId: '1726', maxWidth: 800, marks: true });
  await assert.rejects(run('a11y_action', { mark: 9, action: 'press' }), stale);
  // Reading another set of native paths for the same window invalidates its marks.
  await run('a11y_tree', { windowId: '1726' });
  await assert.rejects(run('click', { mark: 2 }), stale);
  assert.equal(cua.of('click').length, 0);
  // A capture without marks ends the numbers.
  await run('screenshot', { windowId: '1726', maxWidth: 800, marks: true });
  await run('screenshot', { windowId: '1726', maxWidth: 800 });
  await assert.rejects(run('click', { mark: 2 }), stale);

  const moving = [CALC];
  const second = markedCua(moving);
  const { run: runMoving } = setup(second.port);
  await runMoving('screenshot', { windowId: '1726', maxWidth: 800, marks: true });
  moving[0] = { ...CALC, bounds: { ...CALC.bounds, x: 400 } };
  await assert.rejects(runMoving('click', { mark: 2 }), stale);
});

test('a capture with marks and no window numbers the window in front; the ids of its elements stay good', async () => {
  const cua = markedCua();
  const { run, a11y } = setup(cua.port);
  const shot = await run('screenshot', { maxWidth: 800, marks: true }) as Shot;
  assert.equal(shot.marks.length, 2);
  await run('a11y_action', { id: shot.marks[1]!.id, action: 'press' });
  assert.deepEqual(a11y.acts, [{ windowId: MAC_ID, path: '0.3', action: 'press', background: true }]);
});

test('drawMarks gives null for a picture it cannot read, so the capture goes out without marks', () => {
  assert.equal(drawMarks(Buffer.from('not a png'), [{ n: 1, x: 0, y: 0, w: 5, h: 5 }]), null);
  const out = drawMarks(white(40, 40), [{ n: 12, x: 2, y: 2, w: 30, h: 30 }])!;
  assert.deepEqual([decodePng(out)!.width, decodePng(out)!.height], [40, 40]);
});

// ── Linux limits ────────────────────────────────────────────────────────────

test('Linux pointer actions can use a pixel-only driver capture', async () => {
  const cua = markedCua();
  const { run } = setup(cua.port, { platform: 'linux', env: { DISPLAY: ':0' } });
  await run('screenshot', { windowId: '1726' });
  await run('move', { x: 50, y: 230 });
  await run('click', { x: 50, y: 230 });
  await run('double_click', { x: 50, y: 230 });
  await run('click', { x: 50, y: 230, button: 'right' });
  assert.deepEqual(cua.of('click').map(({ args }) => args), [
    { pid: 9883, window_id: 1726, x: 50, y: 230, button: 'left' },
    { pid: 9883, window_id: 1726, x: 50, y: 230, button: 'right' },
  ]);
  assert.deepEqual(cua.of('double_click')[0]!.args, { pid: 9883, window_id: 1726, x: 50, y: 230 });
  assert.deepEqual(cua.of('move_cursor').map((c) => c.args), [
    { target: { kind: 'window', pid: CALC.pid, window_id: CALC.window_id }, x: 50, y: 230 },
  ]);
});

test('Cua refusing background keyboard on X11 becomes a typed refusal that never echoes the text and never goes foreground', async () => {
  const refusal = new CuaError('refused', 'Background keyboard delivery on X11 needs a virtual master keyboard fed by a uinput device (/dev/uinput)… pass delivery_mode foreground', { tool: 'type_text', refusal: 'background_keyboard_unavailable' });
  const cua = fakeCua({ type_text: () => refusal, press_key: () => refusal });
  const { run } = setup(cua.port, { platform: 'linux', env: { DISPLAY: ':0' } });
  for (const [name, args] of [['type', { text: 'hunter2' }], ['key', { keys: 'enter' }]] as const) {
    await assert.rejects(run(name, args), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_background_keyboard_unavailable' && !e.message.includes('hunter2') && /a11y_action/.test(e.message), name);
  }
  assert.ok(cua.calls.every((c) => c.args.delivery_mode === undefined), 'no foreground retry');
});

// The live thumbnail of the conversation card: a small capture of the window an action changed.
const smallOf = () => ({ widths: [] as number[], thumbnail(_picture: Buffer, maxWidth: number) { this.widths.push(maxWidth); return Buffer.from('tiny'); } });

test('an action that changes a window answers with a reduced capture of it for the card, never for the agent', async () => {
  const cua = fakeCua({ get_window_state: () => SHOT() });
  const small = smallOf();
  const { run } = setup(cua.port, { thumbnail: (p, w) => small.thumbnail(p, w) });
  const answer = await run('type', { text: 'hi' }) as { thumbData?: string };
  assert.equal(Buffer.from(answer.thumbData ?? '', 'base64').toString(), 'tiny');
  assert.equal(cua.of('type_text').length, 1);
  const read = cua.of('get_window_state')[0]!;
  assert.equal(read.args.include_accessibility_tree, false, 'only the picture is read');
  assert.equal(read.args.max_dimension, 640);
  assert.deepEqual(small.widths, [460], 'a picture already under 640 px is not enlarged');
});

test('a window is captured at most once every 1.5 s, and again after that', async () => {
  const cua = fakeCua({ get_window_state: () => SHOT() });
  const { run, clock } = setup(cua.port, { thumbnail: () => Buffer.from('tiny') });
  assert.ok(((await run('type', { text: 'a' })) as { thumbData?: string }).thumbData);
  clock.now += 500;
  assert.equal(((await run('type', { text: 'b' })) as { thumbData?: string }).thumbData, undefined);
  clock.now += 1_100;
  assert.ok(((await run('key', { keys: 'enter' })) as { thumbData?: string }).thumbData);
  assert.equal(cua.of('get_window_state').length, 2);
});

test('a failing or locked capture leaves the action successful, and a window gets no picture without an encoder', async () => {
  const failing = fakeCua({ get_window_state: () => new CuaError('timeout', 'slow') });
  const a = setup(failing.port, { thumbnail: () => Buffer.from('tiny') });
  assert.deepEqual(await a.run('type', { text: 'a' }), {});
  const locked = fakeCua({ get_window_state: () => ok({ degraded_reason: 'screen_locked' }) });
  const b = setup(locked.port, { thumbnail: () => Buffer.from('tiny') });
  assert.deepEqual(await b.run('type', { text: 'a' }), {});
  const bare = fakeCua({ get_window_state: () => SHOT() });
  const c = setup(bare.port);
  assert.deepEqual(await c.run('type', { text: 'a' }), {});
  assert.equal(bare.of('get_window_state').length, 0);
});

test('an application that is not allowed is refused before any capture is taken', async () => {
  const cua = fakeCua({ get_window_state: () => SHOT() });
  const { run } = setup(cua.port, { thumbnail: () => Buffer.from('tiny') }, [{ app: 'Notes', mode: 'foreground' }]);
  await assert.rejects(run('type', { text: 'a' }), (e: unknown) => e instanceof ComputerCommandError);
  assert.equal(cua.of('get_window_state').length, 0);
});

test('a11y_action and a plain move: the press carries a picture, the move none', async () => {
  const cua = fakeCua({ get_window_state: () => SHOT() });
  const { run, clock } = setup(cua.port, { thumbnail: () => Buffer.from('tiny') });
  await run('a11y_tree', { windowId: '1726' });
  const pressed = await run('a11y_action', { id: `${MAC_ID}#0.3`, action: 'press' }) as { ok: boolean; thumbData?: string };
  assert.equal(pressed.ok, true);
  assert.ok(pressed.thumbData);
  clock.now += 2_000;
  await run('screenshot', { windowId: '1726' });
  const moved = await run('move', { x: 10, y: 10 }) as { thumbData?: string };
  assert.equal(moved.thumbData, undefined);
});

// ── Several agents at once ─────────────────────────────────────────────────

const PAINT = { window_id: 1800, pid: 7000, app_name: 'Paint', title: 'Untitled - Paint', bounds: { x: 400, y: 100, width: 600, height: 500 }, is_on_screen: true, on_current_space: true, layer: 0, z_index: 4 };
const PAINT_APP = { name: 'Paint', bundle_id: 'com.example.paint', pid: 7000, running: true, launch_path: '/Applications/Paint.app' };
const BOTH: readonly AllowedApp[] = [{ app: 'Calculator', mode: 'foreground' }, { app: 'Paint', mode: 'foreground' }];
/** How long a capture or a click takes on the simulated driver, in real time. */
const LATENCY_MS = 60;
const SLOW = new Set(['get_window_state', 'click']);

/**
 * A driver with one session per agent, whose captures and clicks take `LATENCY_MS`: every call with the session
 * that made it, and the most captures and clicks seen in flight at once, overall and on one window.
 * It proves what Timon itself lets overlap. The real driver adds a rule of its own: one daemon runs one action
 * (click, set_value, type_text…) at a time for every session, the cursor's glide included (its `DesktopLane`),
 * so on a real machine two agents' reads overlap and their actions take turns.
 */
function slowCua() {
  const calls: Array<{ session: string; tool: string; args: Record<string, unknown> }> = [];
  let inFlight = 0;
  let most = 0;
  let clicking = 0;
  let mostClicks = 0;
  const onWindow = new Map<number, number>();
  let mostOnOneWindow = 0;
  const port: CuaPort = {
    ready: async () => 'cua-driver',
    session: (id): CuaSessionPort => ({
      async call(tool, args = {}) {
        calls.push({ session: id, tool, args });
        if (SLOW.has(tool)) {
          const win = Number(args.window_id);
          const click = tool === 'click';
          inFlight += 1;
          most = Math.max(most, inFlight);
          if (click) { clicking += 1; mostClicks = Math.max(mostClicks, clicking); }
          onWindow.set(win, (onWindow.get(win) ?? 0) + 1);
          mostOnOneWindow = Math.max(mostOnOneWindow, onWindow.get(win)!);
          try { await new Promise((resolve) => setTimeout(resolve, LATENCY_MS)); } finally {
            inFlight -= 1;
            if (click) clicking -= 1;
            onWindow.set(win, onWindow.get(win)! - 1);
          }
        }
        switch (tool) {
          case 'list_windows': return ok({ windows: [CALC, PAINT] });
          case 'list_apps': return ok({ apps: [...APPS.apps, PAINT_APP] });
          case 'check_permissions': return ok({ accessibility: true, screen_recording: true });
          case 'get_window_state': return ok({ screenshot_png_b64: PNG, screenshot_width: 400, screenshot_height: 300, screenshot_mime_type: 'image/png' });
          default: return ok();
        }
      },
      async end() {},
    }),
  };
  return {
    port, calls, most: () => most, mostClicks: () => mostClicks, mostOnOneWindow: () => mostOnOneWindow,
    of: (session: string, tool: string) => calls.filter((c) => c.session === session && c.tool === tool),
  };
}

/** The commands of one agent, by its name, with `allowed` as its list. */
function agentOf(svc: ComputerUseService, name: string, allowed: readonly AllowedApp[] = BOTH) {
  return (command: string, args: Record<string, unknown> = {}) => svc.handle('agent', parseComputerCommand(command, args), allowed, 'foreground', null, name);
}

/** A capture of `windowId`, then two clicks in it: three slow calls. */
async function burst(run: ReturnType<typeof agentOf>, windowId: string): Promise<void> {
  await run('screenshot', { windowId });
  await run('click', { x: 10, y: 10 });
  await run('click', { x: 20, y: 20 });
}

test('two agents in two windows run at once: the time of both is well under the sum, and nothing of one reaches the other', async () => {
  const alone = slowCua();
  const one = setup(alone.port, {}, BOTH);
  let started = Date.now();
  await burst(agentOf(one.svc, 'alpha'), '1726');
  const single = Date.now() - started;

  const cua = slowCua();
  const { svc } = setup(cua.port, {}, BOTH);
  started = Date.now();
  await Promise.all([burst(agentOf(svc, 'alpha'), '1726'), burst(agentOf(svc, 'beta'), '1800')]);
  const both = Date.now() - started;
  assert.equal(cua.most(), 2, 'a capture or a click of each agent was in flight at the same time');
  assert.ok(both < single * 1.6, `both took ${both} ms, one alone ${single} ms`);
  // Each session acted in its own window, with its own capture, under its own cursor.
  assert.deepEqual(cua.of('alpha', 'click').map((c) => c.args.window_id), [1726, 1726]);
  assert.deepEqual(cua.of('beta', 'click').map((c) => c.args.window_id), [1800, 1800]);
  assert.equal(cua.of('alpha', 'set_agent_cursor_enabled').length, 1);
  assert.equal(cua.of('beta', 'set_agent_cursor_enabled').length, 1);
  assert.deepEqual(new Set(cua.calls.map((c) => c.session)), new Set(['alpha', 'beta']), 'one Cua session per agent, none shared');
});

test('two agents in the same window take turns: never two of their captures or clicks there at once', async () => {
  const cua = slowCua();
  const { svc } = setup(cua.port, {}, BOTH);
  const started = Date.now();
  await Promise.all([burst(agentOf(svc, 'alpha'), '1726'), burst(agentOf(svc, 'beta'), '1726')]);
  assert.equal(cua.mostOnOneWindow(), 1);
  assert.ok(Date.now() - started >= 6 * LATENCY_MS - 10, 'the six slow calls ran one after the other');
  assert.deepEqual([cua.of('alpha', 'click').length, cua.of('beta', 'click').length], [2, 2]);
});

test('Linux X11: two agents in the Foreground mode take turns even in two windows; with a free pointer they run at once', async () => {
  const linux = { platform: 'linux' as const, env: { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' } };
  const cua = slowCua();
  const { svc } = setup(cua.port, linux, BOTH);
  await Promise.all([burst(agentOf(svc, 'alpha'), '1726'), burst(agentOf(svc, 'beta'), '1800')]);
  assert.equal(cua.of('alpha', 'click').length + cua.of('beta', 'click').length, 4);
  assert.equal(cua.mostClicks(), 1, 'the real events of two agents never interleave');
  assert.equal(cua.most(), 2, 'captures of two windows still run at once');
  const free: readonly AllowedApp[] = [{ app: 'Calculator', mode: 'virtual' }, { app: 'Paint', mode: 'virtual' }];
  const freeCua = slowCua();
  const other = setup(freeCua.port, linux, free);
  await Promise.all([burst(agentOf(other.svc, 'alpha', free), '1726'), burst(agentOf(other.svc, 'beta', free), '1800')]);
  assert.equal(freeCua.mostClicks(), 2, 'with a free pointer no real event is used');
});

test('a person\'s stop stops every agent: the commands queued or waiting for a window are refused and reach no session', async () => {
  const cua = slowCua();
  const { svc } = setup(cua.port, {}, BOTH);
  const alpha = agentOf(svc, 'alpha');
  const beta = agentOf(svc, 'beta');
  const gamma = agentOf(svc, 'gamma');
  await Promise.all([alpha('screenshot', { windowId: '1726' }), beta('screenshot', { windowId: '1800' })]);
  const firstClicks = [alpha('click', { x: 1, y: 1 }), beta('click', { x: 1, y: 1 })];
  const queued = [alpha('click', { x: 2, y: 2 }), beta('click', { x: 2, y: 2 })];
  while (cua.calls.filter((c) => c.tool === 'click').length < 2) await new Promise((resolve) => setTimeout(resolve, 2));
  // Gamma wants alpha's window, held by alpha's click.
  const waiting = gamma('screenshot', { windowId: '1726' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(await svc.handle('human', parseComputerCommand('stop', {})), { stopped: true });
  // A gesture already sent stays done; nothing sent before the stop runs after it.
  await Promise.all(firstClicks);
  for (const refused of [...queued, waiting]) {
    await assert.rejects(refused, (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_stopped');
  }
  assert.equal(cua.calls.filter((c) => c.tool === 'click').length, 2);
  assert.equal(cua.of('gamma', 'get_window_state').length, 0);
  // A resume lets the agents work again, each on its own.
  await svc.handle('human', parseComputerCommand('resume', {}));
  await Promise.all([alpha('click', { x: 3, y: 3 }), beta('click', { x: 3, y: 3 })]);
  assert.deepEqual([cua.of('alpha', 'click').length, cua.of('beta', 'click').length], [2, 2]);
});
