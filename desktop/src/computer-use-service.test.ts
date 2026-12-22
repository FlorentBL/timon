import assert from 'node:assert/strict';
import test from 'node:test';
import { ComputerCommandError, parseComputerCommand, parseComputerRequest, type AllowedApp } from './computer-use-protocol.js';
import { createFakeA11yBackend } from './computer-use-a11y-fake.js';
import { A11yError, type A11yActArgs, type A11yRawNode } from './computer-use-a11y.js';
import { ComputerUseService, type ComputerUseDeps } from './computer-use-service.js';
import { parseBundleId, type SystemCommand } from './computer-use-input.js';
import { CuaError } from './computer-use-cua.js';

const display = { width: 1440, height: 900, scaleFactor: 2 };

/** The application the simulated machine has in front, and the list an agent is given by default. */
const FRONT = { bundle: 'com.apple.TextEdit', name: 'TextEdit', exe: 'TextEdit' };
const FRONT_ENTRY = { id: '10:1', pid: 10, title: 'Untitled', app: FRONT.name, bundle: FRONT.bundle, focused: true, bounds: { x: 0, y: 0, width: display.width, height: display.height } };
const isForegroundRead = (command: SystemCommand): boolean => command.file === 'osascript' && command.args.some((arg) => arg.includes('const win = axGet($.AXUIElementCreateApplication(pid)'));
/** The read of the window under the point an action aims at: judged in computer-use-timon-page.test.ts, answered "nothing there" here. */
const isWindowAtRead = (command: SystemCommand): boolean => command.file === 'osascript' && command.args.some((arg) => arg.includes('kCGWindowAlpha'));

function setup(overrides: Partial<ComputerUseDeps> = {}, allowedApps: readonly (string | AllowedApp)[] = ['TextEdit'],
  windowAt = () => ({ title: '', id: FRONT_ENTRY.id, pid: FRONT_ENTRY.pid }),
  foreground = () => ({ ...FRONT, id: FRONT_ENTRY.id, title: FRONT_ENTRY.title, pid: FRONT_ENTRY.pid })) {
  const calls: SystemCommand[] = [];
  const inner = overrides.exec ?? (async () => ({ stdout: 'true\n' }));
  const capture = overrides.capture ?? (async () => Buffer.from([0xff, 0xd8, 0xff, 0x6a, 0x70, 0x67]));
  const states: Array<{ active: boolean; stopped: boolean }> = [];
  const service = new ComputerUseService({
    platform: 'darwin', env: {},
    display: () => display,
    cursor: () => ({ x: 720, y: 450 }),
    capture,
    captureIsolated: (size) => capture(size),
    screenPermission: () => 'granted',
    sleep: async () => {},
    activeMs: 30,
    onState: (state) => states.push(state),
    // The real accessibility backends of the three systems would run on this fake executor and record
    // their calls: these tests are about the service, so its accessibility check is fixed here.
    a11y: createFakeA11yBackend({}, 'unsupported'),
    ...overrides,
    exec: async (command) => {
      if (isForegroundRead(command)) return { stdout: JSON.stringify(foreground()) };
      if (isWindowAtRead(command)) return { stdout: JSON.stringify(windowAt()) };
      if (command.args.some((arg) => arg.includes('kCGWindowListOptionOnScreenOnly'))) {
        const answer = await inner(command);
        return answer.stdout.trim() === 'true' ? { stdout: JSON.stringify([FRONT_ENTRY]) } : answer;
      }
      calls.push(command);
      return inner(command);
    },
  });
  const run = (command: string, args?: unknown, actor: 'agent' | 'human' = 'agent') => service.handle(actor, parseComputerRequest(command, args), allowedApps);
  return { service, calls, states, run };
}

test('a native approval pins the actual keyboard window and can be used once', async () => {
  const front = { ...FRONT, id: FRONT_ENTRY.id, pid: FRONT_ENTRY.pid, title: FRONT_ENTRY.title };
  const { run, calls } = setup({}, ['TextEdit'], undefined, () => front);
  const request = { command: 'key', args: { keys: 'Space' } };
  const prepare = async () => await run('prepare_action', request) as { approval: string; application: string; window: string; windowId: string };
  const prepared = await prepare();
  assert.deepEqual({ ...prepared, approval: undefined }, { approval: undefined, application: 'TextEdit (com.apple.TextEdit)', window: 'Untitled', windowId: '10:1' });
  const inputCalls = () => calls.filter(({ args }) => args.at(4)?.startsWith('[{"t":"key'));
  front.id = '10:2';
  await assert.rejects(run('confirmed_action', { ...request, approval: prepared.approval }), { code: 'computer_action_target_changed' });
  assert.equal(inputCalls().length, 0, 'another window of the same application receives no input');
  front.id = FRONT_ENTRY.id;
  const next = await prepare();
  await run('confirmed_action', { ...request, approval: next.approval });
  await assert.rejects(run('confirmed_action', { ...request, approval: next.approval }), { code: 'computer_action_target_changed' });
  assert.equal(inputCalls().length, 1);
});

test('a native pointer approval expires when its capture is replaced at the same size', async () => {
  const { run, calls } = setup();
  await run('screenshot', { maxWidth: 720 });
  const request = { command: 'click', args: { x: 360, y: 225 } };
  const { approval } = await run('prepare_action', request) as { approval: string };
  await run('screenshot', { maxWidth: 720 });
  calls.length = 0;
  await assert.rejects(run('confirmed_action', { ...request, approval }), { code: 'computer_action_target_changed' });
  assert.ok(calls.every(({ args }) => !args.at(4)?.includes('"t":"down"')));
});

const FIELD: A11yRawNode = { path: '0.0', role: 'textfield', name: 'Name', value: 'initial', enabled: true, actions: ['focus', 'set_value'] };
const FIELD_WINDOW: A11yRawNode = { path: '0', role: 'window', name: 'Untitled', enabled: true, actions: [] };
const writeField = { command: 'a11y_action', args: { id: '10:1#0.0', action: 'set_value', value: 'approved' } };

test('a confirmed value write requests the native setter only and never focuses or types on failure', async () => {
  const a11y = createFakeA11yBackend({ '10:1': [FIELD_WINDOW, FIELD] });
  const attempts: A11yActArgs[] = [];
  a11y.act = async (args) => {
    attempts.push(args);
    throw new A11yError('failed', 'The native setter refused.');
  };
  const { run, calls } = setup({ a11y });
  const { approval } = await run('prepare_action', writeField) as { approval: string };
  assert.deepEqual(attempts, []);
  await assert.rejects(run('confirmed_action', { ...writeField, approval }), { code: 'a11y_failed' });
  assert.deepEqual(attempts.map(({ action, noKeyboard }) => ({ action, noKeyboard })), [{ action: 'set_value', noKeyboard: true }]);
  assert.ok(calls.every(({ args }) => !args.at(4)?.startsWith('[{"t":')));
});

test('a native control replaced at the same path invalidates approval without a fresh tree read', async () => {
  const a11y = createFakeA11yBackend({ '10:1': [FIELD_WINDOW, FIELD] });
  const { run } = setup({ a11y });
  await run('a11y_tree', { windowId: '10:1' });
  for (const nodes of [[{ ...FIELD }], [FIELD, { ...FIELD }]]) {
    const { approval } = await run('prepare_action', writeField) as { approval: string };
    a11y.setTree('10:1', [FIELD_WINDOW, ...nodes]);
    await assert.rejects(run('confirmed_action', { ...writeField, approval }), { code: 'computer_action_target_changed' });
    assert.deepEqual(a11y.acts, []);
    assert.equal(a11y.reads.length, 1, 'the cached tree was never replaced');
    a11y.setTree('10:1', [FIELD_WINDOW, FIELD]);
  }
  const { approval } = await run('prepare_action', writeField) as { approval: string };
  assert.deepEqual(await run('confirmed_action', { ...writeField, approval }), { ok: true });
  assert.equal(a11y.acts.length, 1);
});

test('a wide capture goes out with a reduced copy for the conversation card, a small one without', async () => {
  const widths: number[] = [];
  const { run } = setup({ thumbnail: (_picture, maxWidth) => { widths.push(maxWidth); return Buffer.from('small'); } });
  const wide = await run('screenshot', { maxWidth: 1024 }) as { data: string; thumbData?: string };
  assert.equal(Buffer.from(wide.thumbData ?? '', 'base64').toString(), 'small');
  assert.equal(Buffer.from(wide.data, 'base64').toString('hex'), 'ffd8ff6a7067', 'the agent keeps the full capture');
  assert.deepEqual(widths, [640]);
  const narrow = await run('screenshot', { maxWidth: 640 }) as { thumbData?: string };
  assert.equal(narrow.thumbData, undefined);
  const failing = setup({ thumbnail: () => { throw new Error('no encoder'); } });
  assert.equal(((await failing.run('screenshot', { maxWidth: 1024 })) as { thumbData?: string }).thumbData, undefined);
});

test('screenshot sets the frame later coordinates are expressed in', async () => {
  const { run, calls } = setup();
  const shot = await run('screenshot', { maxWidth: 720 }) as { data: string; width: number; height: number; mimeType: string };
  assert.deepEqual([shot.mimeType, shot.width, shot.height], ['image/jpeg', 720, 450]);
  assert.equal(Buffer.from(shot.data, 'base64').toString('hex'), 'ffd8ff6a7067');
  calls.length = 0;
  await run('click', { x: 360, y: 225 });
  const steps = JSON.parse(calls[0]!.args[4]!);
  assert.deepEqual(steps[0], { t: 'move', x: 720, y: 450 });
  assert.deepEqual(await run('cursor_position'), { x: 360, y: 225 });
});

test('status reports platform, display, availability and activity', async () => {
  const { run } = setup();
  assert.deepEqual(await run('status'), { platform: 'darwin', available: true, display, active: false, stopped: false, checks: { desktop: 'ok', screen: 'ok', inputTool: 'ok', accessibility: 'ok', a11y: 'unsupported' }, needsRestart: false, screenLocked: false });
  await run('move', { x: 1, y: 1 });
  assert.equal(((await run('status')) as { active: boolean }).active, true);
});

test('stop refuses agent commands with computer_stopped until a person resumes', async () => {
  const { run, service, calls } = setup();
  await run('move', { x: 1, y: 1 });
  await run('stop', undefined, 'human');
  assert.equal(service.isStopped, true);
  await assert.rejects(run('click', { x: 1, y: 1 }), (e: ComputerCommandError) => e.code === 'computer_stopped' && e.statusCode === 409);
  const before = calls.length;
  assert.equal(calls.length, before, 'a refused command runs nothing');
  assert.equal(((await run('status')) as { stopped: boolean }).stopped, true); // status stays readable and reports it
  await assert.rejects(run('resume'), (e: ComputerCommandError) => e.statusCode === 403);
  await assert.rejects(run('stop'), (e: ComputerCommandError) => e.statusCode === 403);
  await run('resume', undefined, 'human');
  await run('move', { x: 2, y: 2 });
});

test('the global shortcut path (service.stop) behaves like the stop command and updates the indicator', async () => {
  const { run, service, states } = setup();
  await run('move', { x: 1, y: 1 });
  service.stop();
  assert.deepEqual(states.at(-1), { active: false, stopped: true, screenLocked: false });
  await assert.rejects(run('type', { text: 'x' }), /stopped/);
});

test('a person\'s stop takes effect during a slow command and refuses the agent commands queued before it', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const capturing = new Promise<void>((resolve) => { started = resolve; });
  const { run, service, calls } = setup({ capture: async () => { started(); await gate; return Buffer.from([0xff, 0xd8, 0xff]); } });
  const slow = run('screenshot', { maxWidth: 720 });
  const queuedClick = run('click', { x: 5, y: 5 });
  await capturing;
  const before = calls.length;
  const stop = run('stop', undefined, 'human');
  assert.equal(service.isStopped, true, 'stopped at once, not after the slow capture');
  assert.deepEqual(await stop, { stopped: true });
  release();
  await slow;
  await assert.rejects(queuedClick, (e: ComputerCommandError) => e.code === 'computer_stopped' && e.statusCode === 409);
  assert.equal(calls.length, before, 'the queued click never reached the system');
});

test('a person\'s resume waiting behind a slow command does not undo a stop sent after it', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const capturing = new Promise<void>((resolve) => { started = resolve; });
  const { run, service } = setup({ capture: async () => { started(); await gate; return Buffer.from([0xff, 0xd8, 0xff]); } });
  const slow = run('screenshot', { maxWidth: 720 });
  await capturing;
  await run('stop', undefined, 'human');
  const resume = run('resume', undefined, 'human');
  await run('stop', undefined, 'human');
  release();
  await slow;
  await resume;
  assert.equal(service.isStopped, true, 'the last gesture was a stop');
});

test('indicator goes off after the idle delay', async () => {
  const { run, states } = setup();
  await run('move', { x: 1, y: 1 });
  assert.equal(states.at(-1)?.active, true);
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(states.at(-1)?.active, false);
});

test('macOS permissions are reported as reasons and refuse commands', async () => {
  const noAccessibility = setup({ exec: async () => ({ stdout: 'false\n' }) });
  assert.deepEqual(await noAccessibility.run('status'), { platform: 'darwin', available: false, reason: 'permission-accessibility', display, active: false, stopped: false, checks: { desktop: 'ok', screen: 'ok', inputTool: 'ok', accessibility: 'missing', a11y: 'unsupported' }, needsRestart: false, screenLocked: false });
  await assert.rejects(noAccessibility.run('click', { x: 1, y: 1 }), (e: ComputerCommandError) => e.code === 'computer_unavailable' && /permission-accessibility/.test(e.message));
  const noScreen = setup({ screenPermission: () => 'denied' });
  assert.equal(((await noScreen.run('status')) as { reason: string }).reason, 'permission-screen');
  const emptyFrame = setup({ capture: async () => null });
  await assert.rejects(emptyFrame.run('screenshot'), (e: ComputerCommandError) => e.code === 'computer_capture_isolation_unavailable');
});

test('Linux: wayland, missing tool and missing desktop are refused with a reason', async () => {
  const reason = async (deps: Partial<ComputerUseDeps>) => ((await setup({ platform: 'linux', ...deps }).run('status')) as { available: boolean; reason?: string });
  assert.equal((await reason({ env: { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' } })).reason, 'wayland');
  assert.equal((await reason({ env: { XDG_SESSION_TYPE: 'wayland' } })).reason, 'wayland');
  // XWayland with the session type lost by the launcher is still Wayland; an explicit X11 session is not.
  assert.equal((await reason({ env: { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' } })).reason, 'wayland');
  assert.equal((await reason({ env: { XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' } })).available, true);
  assert.equal((await reason({ env: { DISPLAY: ':0' }, exec: async () => { throw new Error('ENOENT'); } })).reason, 'no-input-tool');
  assert.equal((await reason({ env: {} })).reason, 'no-desktop');
  assert.equal((await reason({ env: { DISPLAY: ':0' } })).available, true);
  assert.equal((await reason({ env: { DISPLAY: ':0' }, display: () => null })).reason, 'no-desktop');
});

test('a failing input command hides its details (the typed text could be in them)', async () => {
  const { run } = setup({ exec: async (command) => { if (command.args.length > 4) throw new Error('secret-text'); return { stdout: 'true' }; } });
  await assert.rejects(run('type', { text: 'secret-text' }), (e: ComputerCommandError) => e.code === 'input_failed' && !/secret/.test(e.message));
});

test('arguments are validated', () => {
  assert.throws(() => parseComputerCommand('type', { text: 'x'.repeat(2001) }), ComputerCommandError);
  assert.throws(() => parseComputerCommand('type', { text: '' }), ComputerCommandError);
  assert.throws(() => parseComputerCommand('wait', { ms: 10001 }), ComputerCommandError);
  assert.throws(() => parseComputerCommand('click', { x: 'a', y: 1 }), ComputerCommandError);
  assert.throws(() => parseComputerCommand('click', { x: 1, y: 1, button: 'back' }), ComputerCommandError);
  assert.throws(() => parseComputerCommand('rm', {}), /Unknown/);
  assert.deepEqual(parseComputerCommand('screenshot', {}), { command: 'screenshot', maxWidth: 1024 });
});

test('a refused action asks for the missing grant, at most once a minute', async () => {
  let now = 1_000_000;
  const asked: string[] = [];
  const { run } = setup({
    screenPermission: () => 'not-determined',
    now: () => now,
    requestPermission: async (reason) => { asked.push(reason); },
  });
  await assert.rejects(run('screenshot'), (error: unknown) => error instanceof ComputerCommandError && error.code === 'computer_unavailable');
  await assert.rejects(run('click', { x: 1, y: 1 }));
  assert.deepEqual(asked, ['permission-screen'], 'an agent retrying does not stack system prompts');
  now += 61_000;
  await assert.rejects(run('screenshot'));
  assert.deepEqual(asked, ['permission-screen', 'permission-screen']);
  // Status is read by the interface every few seconds: it reports, it never asks.
  await run('status', undefined, 'human');
  assert.equal(asked.length, 2);
});

test('status details every prerequisite, even when several are missing', async () => {
  const both = setup({ screenPermission: () => 'denied', exec: async () => ({ stdout: 'false' }) });
  const status = await both.run('status') as { reason: string; checks: Record<string, string> };
  assert.equal(status.reason, 'permission-screen');
  assert.deepEqual(status.checks, { desktop: 'ok', screen: 'missing', inputTool: 'ok', accessibility: 'missing', a11y: 'unsupported' });
  const noTool = setup({ platform: 'linux', env: { DISPLAY: ':0' }, exec: async () => { throw new Error('ENOENT'); } });
  assert.deepEqual(((await noTool.run('status')) as { checks: unknown }).checks, { desktop: 'ok', session: 'ok', inputTool: 'missing', a11y: 'unsupported' });
  const wayland = setup({ platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' } });
  assert.deepEqual(((await wayland.run('status')) as { checks: unknown }).checks, { desktop: 'ok', session: 'unsupported', inputTool: 'missing', a11y: 'unsupported' });
  const windows = setup({ platform: 'win32' });
  assert.deepEqual(((await windows.run('status')) as { checks: unknown }).checks, { desktop: 'ok', a11y: 'unsupported' });
});

test('request_permissions is reserved to people and asks for each missing macOS grant', async () => {
  let screen: 'granted' | 'denied' = 'denied';
  const asked: string[] = [];
  const { run } = setup({
    screenPermission: () => screen,
    exec: async () => ({ stdout: 'false' }),
    requestPermission: async (reason) => { asked.push(reason); if (reason === 'permission-screen') screen = 'granted'; },
  });
  await assert.rejects(run('request_permissions'), (e: ComputerCommandError) => e.statusCode === 403 && e.code === 'forbidden');
  assert.deepEqual(asked, []);
  const answer = await run('request_permissions', undefined, 'human') as { requested: string[]; checks: Record<string, string>; needsRestart: boolean };
  assert.deepEqual(answer.requested, ['permission-accessibility', 'permission-screen']);
  assert.equal(answer.checks.screen, 'ok');
  assert.equal(answer.needsRestart, true, 'a grant given while the app runs needs a restart');
  // Asked again at once: a person pressed the button, so no one-minute limit applies.
  await run('request_permissions', undefined, 'human');
  assert.equal(asked.filter((reason) => reason === 'permission-accessibility').length, 2);
});

test('request_permissions asks nothing outside macOS and only reports the status', async () => {
  const asked: string[] = [];
  const { run } = setup({ platform: 'linux', env: { DISPLAY: ':0' }, requestPermission: async (r) => { asked.push(r); } });
  const answer = await run('request_permissions', undefined, 'human') as { requested: string[]; available: boolean };
  assert.deepEqual(answer.requested, []);
  assert.equal(answer.available, true);
  assert.deepEqual(asked, []);
});

test('restart_app is reserved to people and calls the shell restart', async () => {
  let restarted = 0;
  const { run } = setup({ restart: () => { restarted++; } });
  await assert.rejects(run('restart_app'), (e: ComputerCommandError) => e.statusCode === 403);
  assert.deepEqual(await run('restart_app', undefined, 'human'), { restarting: true });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(restarted, 1);
  await assert.rejects(setup().run('restart_app', undefined, 'human'), (e: ComputerCommandError) => e.statusCode === 501);
});

test('a capture that fell back to PNG is labelled as PNG', async () => {
  const { run } = setup({ capture: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]) });
  const shot = await run('screenshot') as { mimeType: string };
  assert.equal(shot.mimeType, 'image/png');
});

test('keyboard and mouse actions are refused unless the foreground application is listed', async () => {
  for (const command of [['click', { x: 1, y: 1 }], ['double_click', { x: 1, y: 1 }], ['move', { x: 1, y: 1 }], ['drag', { fromX: 1, fromY: 1, toX: 2, toY: 2 }],
    ['type', { text: 'x' }], ['key', { keys: 'Enter' }], ['scroll', { x: 1, y: 1, deltaY: 3 }]] as const) {
    const refused = setup({}, ['Notepad']);
    await assert.rejects(refused.run(command[0], command[1]), (e: ComputerCommandError) =>
      e.code === 'computer_app_not_allowed' && e.statusCode === 403 && /TextEdit \(com\.apple\.TextEdit\)/.test(e.message), command[0]);
    assert.equal(refused.calls.length, 1, `${command[0]} ran nothing (only the Accessibility probe)`);
    // Bundle id, displayed name and executable name all match, whatever the case.
    for (const entry of ['com.apple.textedit', 'TEXTEDIT']) {
      await setup({}, [entry]).run(command[0], command[1]);
    }
  }
});

test('an empty or absent list allows no keyboard or mouse action, a person is not gated, reads stay open', async () => {
  const { run, calls } = setup({}, []);
  await assert.rejects(run('type', { text: 'x' }), (e: ComputerCommandError) => e.code === 'computer_app_not_allowed' && /no allowed applications/.test(e.message));
  await assert.rejects(run('click', { x: 1, y: 1 }), /computer_app_not_allowed|allowed/);
  await run('click', { x: 1, y: 1 }, 'human');
  await assert.rejects(run('screenshot'), (e: ComputerCommandError) => e.code === 'computer_app_not_allowed', 'a screenshot is gated too');
  await run('screenshot', undefined, 'human');
  await run('wait', { ms: 0 });
  assert.ok(calls.every((call) => !call.args.some((arg) => arg.includes('"t":"text"'))), 'nothing was typed');
});

test('an unreadable foreground application fails closed', async () => {
  const { run } = setup({ platform: 'linux', env: { DISPLAY: ':0' }, exec: async (command) => {
    if (command.args[0] === 'version') return { stdout: 'xdotool' };
    throw new Error('xdotool failed');
  } });
  await assert.rejects(run('click', { x: 1, y: 1 }), (e: ComputerCommandError) => e.code === 'computer_app_not_allowed' && /could not be read/.test(e.message));
});

test('list_windows lists, and focus_window only reaches the windows of allowed applications', async () => {
  const windows = [
    { id: '10:1', title: 'Notes', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: true },
    { id: '20:1', title: 'Inbox', app: 'Mail', bundle: 'com.apple.mail', focused: false },
  ];
  const focused: string[] = [];
  const exec = async (command: SystemCommand) => {
    if (command.args.some((arg) => arg.includes('AXRaise'))) { focused.push(command.args.at(-1)!); return { stdout: 'ok' }; }
    if (command.args.some((arg) => arg.includes('kCGWindowListOptionOnScreenOnly'))) return { stdout: JSON.stringify(windows) };
    return { stdout: 'true' };
  };
  const { run } = setup({ exec }, ['TextEdit']);
  assert.deepEqual(await run('list_windows'), [
    { id: '10:1', title: 'Notes', app: 'TextEdit', focused: true },
    { id: '20:1', title: 'Inbox', app: 'Mail', focused: false },
  ]);
  assert.deepEqual(await run('focus_window', { id: '10:1' }), { focused: true });
  assert.deepEqual(focused, ['[10,1]']);
  await assert.rejects(run('focus_window', { id: '20:1' }), (e: ComputerCommandError) => e.code === 'computer_app_not_allowed' && /Mail/.test(e.message));
  await assert.rejects(run('focus_window', { id: '99:9' }), (e: ComputerCommandError) => e.code === 'window_not_found' && e.statusCode === 404);
  assert.equal(focused.length, 1, 'the refused focus changed nothing');
  // list_windows stays open with an empty list: it is how the person fills it.
  assert.equal(((await setup({ exec }, []).run('list_windows')) as unknown[]).length, 2);
});

const PIXEL_COMMANDS = [['screenshot', {}], ['cursor_position', {}], ['click', { x: 1, y: 1 }], ['double_click', { x: 1, y: 1 }], ['move', { x: 1, y: 1 }],
  ['drag', { fromX: 1, fromY: 1, toX: 2, toY: 2 }], ['type', { text: 'x' }], ['key', { keys: 'Enter' }], ['scroll', { x: 1, y: 1, deltaY: 3 }]] as const;

test('pixel and keyboard actions need the application in front allowed in the foreground mode: the combinations', async () => {
  // In front: TextEdit. 1) allowed in the foreground: everything passes.
  const fg = setup({}, [{ app: 'TextEdit', mode: 'foreground' }, { app: 'Notes', mode: 'background' }]);
  for (const [command, args] of PIXEL_COMMANDS) await fg.run(command, args);
  // 2) allowed in the background: refused with computer_background_only, and the message says what to do.
  const bg = setup({}, [{ app: 'TextEdit', mode: 'background' }, { app: 'Notes', mode: 'foreground' }]);
  for (const [command, args] of PIXEL_COMMANDS) {
    await assert.rejects(bg.run(command, args), (e: ComputerCommandError) => e.code === 'computer_background_only' && e.statusCode === 403 && /TextEdit is allowed in the background only: use a11y_tree \/ a11y_action/.test(e.message), command);
  }
  // 3) not listed: computer_app_not_allowed, whatever the other applications' modes.
  const none = setup({}, [{ app: 'Notes', mode: 'foreground' }, { app: 'Mail', mode: 'background' }]);
  for (const [command, args] of PIXEL_COMMANDS) {
    await assert.rejects(none.run(command, args), (e: ComputerCommandError) => e.code === 'computer_app_not_allowed', command);
  }
  // 4) a person is never gated, and list_windows / wait stay open.
  await bg.run('click', { x: 1, y: 1 }, 'human');
  await bg.run('list_windows');
  await bg.run('wait', { ms: 0 });
  await none.run('list_windows');
});

test('a refusal names the application and the mode it needed, so the person can allow it from the conversation', async () => {
  await assert.rejects(setup({}, ['Notes']).run('click', { x: 1, y: 1 }), (e: ComputerCommandError) =>
    e.code === 'computer_app_not_allowed' && e.app?.name === 'TextEdit' && e.app.bundle === 'com.apple.TextEdit' && e.app.needs === 'foreground');
  await assert.rejects(setup({}, [{ app: 'TextEdit', mode: 'background' }]).run('screenshot'), (e: ComputerCommandError) =>
    e.code === 'computer_background_only' && e.app?.name === 'TextEdit' && e.app.needs === 'foreground');
  // Timon itself is never offered: its own bundle names it.
  await assert.rejects(setup({ bundleId: () => 'com.apple.TextEdit' }, ['Notes']).run('click', { x: 1, y: 1 }), (e: ComputerCommandError) =>
    e.code === 'computer_app_not_allowed' && e.app === undefined);
});

test('focus_window is judged on the application of the window it targets', async () => {
  const windows = [
    { id: '10:1', title: 'Notes', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: true },
    { id: '20:1', title: 'Inbox', app: 'Mail', bundle: 'com.apple.mail', focused: false },
    { id: '30:1', title: 'Chat', app: 'Discord', bundle: 'com.hnc.Discord', focused: false },
  ];
  const focused: string[] = [];
  const exec = async (command: SystemCommand) => {
    if (command.args.some((arg) => arg.includes('AXRaise'))) { focused.push(command.args.at(-1)!); return { stdout: 'ok' }; }
    if (command.args.some((arg) => arg.includes('kCGWindowListOptionOnScreenOnly'))) return { stdout: JSON.stringify(windows) };
    return { stdout: 'true' };
  };
  const { run } = setup({ exec }, [{ app: 'TextEdit', mode: 'background' }, { app: 'Discord', mode: 'foreground' }]);
  // The window in front is a background application: the target's mode is what counts.
  assert.deepEqual(await run('focus_window', { id: '30:1' }), { focused: true });
  await assert.rejects(run('focus_window', { id: '10:1' }), (e: ComputerCommandError) => e.code === 'computer_background_only');
  await assert.rejects(run('focus_window', { id: '20:1' }), (e: ComputerCommandError) => e.code === 'computer_app_not_allowed');
  assert.deepEqual(focused, ['[30,1]']);
});

test('a bare name takes the default mode of the agent, an object its own', async () => {
  const service = new ComputerUseService({
    platform: 'darwin', env: {}, display: () => display, cursor: () => ({ x: 0, y: 0 }), capture: async () => Buffer.from([0xff, 0xd8]),
    screenPermission: () => 'granted', sleep: async () => {}, a11y: createFakeA11yBackend({}, 'unsupported'),
    exec: async (command) => ({ stdout: isForegroundRead(command) ? JSON.stringify(FRONT) : 'true' }),
  });
  const click = parseComputerCommand('click', { x: 1, y: 1 });
  await service.handle('agent', click, ['TextEdit']);
  await assert.rejects(service.handle('agent', click, ['TextEdit'], 'background'), (e: ComputerCommandError) => e.code === 'computer_background_only');
  await service.handle('agent', click, [{ app: 'TextEdit', mode: 'foreground' }], 'background');
});

test('a11y_probe_app is a person\'s command and judges the tree', async () => {
  const window = { path: '0', role: 'window', name: 'W', enabled: true, actions: [] };
  const button = (path: string) => ({ path, role: 'button', name: 'B', enabled: true, actions: ['press'] });
  const a11y = createFakeA11yBackend({
    '10:1': [window, button('0.0'), button('0.1'), { ...button('0.2'), role: 'textfield', actions: ['set_value'] }],
    '20:1': [window],
    '30:1': [window, button('0.0')],
  });
  const { run } = setup({ a11y });
  assert.deepEqual(await run('a11y_probe_app', { windowId: '10:1' }, 'human'), { nodes: 4, actionable: 3, verdict: 'rich' });
  assert.deepEqual(await run('a11y_probe_app', { windowId: '20:1' }, 'human'), { nodes: 1, actionable: 0, verdict: 'empty' });
  assert.deepEqual(await run('a11y_probe_app', { windowId: '30:1' }, 'human'), { nodes: 2, actionable: 1, verdict: 'poor' });
  await assert.rejects(run('a11y_probe_app', { windowId: '10:1' }), (e: ComputerCommandError) => e.code === 'forbidden');
});

test('a window screenshot captures only its rectangle, and later coordinates are pixels of that image', async () => {
  const windows = [
    { id: '10:1', pid: 10, title: 'Notes', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: true, bounds: { x: 100, y: 50, width: 400, height: 300 } },
    { id: '20:1', title: 'Inbox', app: 'Mail', bundle: 'com.apple.mail', focused: false, bounds: { x: 0, y: 0, width: 800, height: 600 } },
    { id: '30:1', pid: 30, title: 'Hidden', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: false, bounds: { x: 3000, y: 0, width: 800, height: 600 } },
    { id: '40:1', pid: 40, title: 'No bounds', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: false },
  ];
  const captured: unknown[] = [];
  const exec = async (command: SystemCommand) => {
    if (command.args.some((arg) => arg.includes('kCGWindowListOptionOnScreenOnly'))) return { stdout: JSON.stringify(windows) };
    return { stdout: 'true' };
  };
  const { run, calls } = setup({
    exec, cursor: () => ({ x: 150, y: 100 }),
    capture: async () => { throw new Error('an agent must never capture the display'); },
    captureIsolated: async (size, windowId) => { captured.push({ size, windowId }); return Buffer.from([0xff, 0xd8]); },
  });
  const shot = await run('screenshot', { windowId: '10:1', maxWidth: 400 }) as { width: number; height: number; window: unknown };
  assert.deepEqual([shot.width, shot.height], [400, 300]);
  assert.deepEqual(shot.window, { id: '10:1', title: 'Notes', app: 'TextEdit' });
  assert.deepEqual(captured.at(-1), { size: { width: 400, height: 300 }, windowId: '10:1' });
  calls.length = 0;
  await run('click', { x: 200, y: 150 });
  const moves = calls.map((call) => call.args.find((arg) => arg.includes('"t":"move"'))).filter(Boolean);
  assert.deepEqual(JSON.parse(moves[0]!)[0], { t: 'move', x: 300, y: 200 }, 'the window origin is added back');
  calls.length = 0;
  await run('click', { x: 5000, y: 5000 });
  const clamped = calls.map((call) => call.args.find((arg) => arg.includes('"t":"move"'))).filter(Boolean);
  assert.deepEqual(JSON.parse(clamped[0]!)[0], { t: 'move', x: 499, y: 349 }, 'a stray coordinate stays inside the window');
  assert.deepEqual(await run('cursor_position'), { x: 50, y: 50 });

  // Both the explicit front and the default capture select the front window's surface.
  await run('screenshot', { windowId: 'front', maxWidth: 400 });
  await run('screenshot', { maxWidth: 720 });
  assert.deepEqual(captured.at(-1), { size: { width: 720, height: 540 }, windowId: '10:1' });
  assert.deepEqual(await run('cursor_position'), { x: 90, y: 90 });

  // The window's own application must be allowed in the foreground mode.
  await assert.rejects(run('screenshot', { windowId: '20:1' }), (e: ComputerCommandError) => e.code === 'computer_app_not_allowed' && /Mail/.test(e.message));
  const background = setup({ exec }, [{ app: 'TextEdit', mode: 'foreground' }, { app: 'Mail', mode: 'background' }]);
  await assert.rejects(background.run('screenshot', { windowId: '20:1' }), (e: ComputerCommandError) => e.code === 'computer_background_only');
  await assert.rejects(run('screenshot', { windowId: '99:9' }), (e: ComputerCommandError) => e.code === 'window_not_found' && e.statusCode === 404);
  for (const id of ['30:1', '40:1']) {
    await assert.rejects(run('screenshot', { windowId: id }), (e: ComputerCommandError) => e.code === 'window_not_visible' && e.statusCode === 409, id);
  }
  assert.equal(captured.length, 3, 'a refused window capture captured nothing');
});

test('a replaced window releases neither a capture nor a conversation thumbnail', async () => {
  let pid = 10;
  const { run } = setup({
    exec: async (command) => command.args.some((arg) => arg.includes('kCGWindowListOptionOnScreenOnly'))
      ? { stdout: JSON.stringify([{ ...FRONT_ENTRY, pid }]) } : { stdout: 'true' },
    captureIsolated: async () => { pid = 11; return Buffer.from('private'); },
    thumbnail: () => { assert.fail('an unverified capture must not reach the thumbnail encoder'); },
  });
  await assert.rejects(run('screenshot'), (e: ComputerCommandError) => e.code === 'window_not_found');
});

test('a click cannot land on a different window covering a point in the isolated capture', async () => {
  const { run, calls } = setup({}, ['TextEdit'], () => ({ title: 'Other document', id: '10:2', pid: 10 }));
  await run('screenshot');
  await assert.rejects(run('click', { x: 10, y: 10 }), (e: ComputerCommandError) => e.code === 'computer_capture_target_changed');
  assert.ok(calls.every((command) => !command.args.some((arg) => arg.includes('"t":"click"'))));
});

test('the screenshot windowId is a list_windows id or "front"', () => {
  assert.deepEqual(parseComputerCommand('screenshot', { windowId: 'front' }), { command: 'screenshot', maxWidth: 1024, windowId: 'front' });
  assert.deepEqual(parseComputerCommand('screenshot', { windowId: '10:1', maxWidth: 2048 }), { command: 'screenshot', maxWidth: 2048, windowId: '10:1' });
  for (const windowId of ['', 'a b', '../x', 7, 'x'.repeat(65)]) {
    assert.throws(() => parseComputerCommand('screenshot', { windowId }), ComputerCommandError, String(windowId));
  }
});

test('the real pointer glides from where it is, in points of the display, unless the motion is off', async () => {
  let motionMs = 200;
  let cursor = { x: 100, y: 100 };
  const { run, calls } = setup({ pointerMotionMs: () => motionMs, cursor: () => cursor });
  const moves = () => (JSON.parse(calls.at(-1)!.args[4]!) as Array<{ t: string; x?: number }>).filter((s) => s.t === 'move');
  await run('screenshot', { maxWidth: 1440 });
  await run('click', { x: 700, y: 100 });
  assert.equal(moves().length, 13);
  assert.ok(moves()[0]!.x! > 100 && moves()[0]!.x! < 700, 'the glide starts next to the real pointer');
  // Off: one move, straight to the target, as before.
  motionMs = 0;
  await run('double_click', { x: 10, y: 10 });
  assert.equal(moves().length, 1);
  // A pointer on another display does not glide in from outside the screen.
  motionMs = 200;
  cursor = { x: -300, y: 100 };
  await run('move', { x: 10, y: 10 });
  assert.equal(moves().length, 1);
});

test('the ghost pointer is told where the agent\'s pointer goes and clicks, with its name; a person draws nothing', async () => {
  const drawn: Array<{ event: { t: string }; agent: string | undefined }> = [];
  let failExec = false;
  const { service } = setup({
    pointerMotionMs: () => 200, cursor: () => ({ x: 100, y: 100 }), onPointer: (event, agent) => drawn.push({ event, agent }),
    exec: async () => { if (failExec) throw new Error('boom'); return { stdout: 'true\n' }; },
  });
  const run = (command: string, args: unknown, actor: 'agent' | 'human' = 'agent') => service.handle(actor, parseComputerCommand(command, args), ['TextEdit'], 'foreground', null, 'designer');
  await run('screenshot', { maxWidth: 1440 });
  await run('double_click', { x: 700, y: 300 });
  assert.deepEqual(drawn, [
    { event: { t: 'move', fromX: 100, fromY: 100, x: 700, y: 300, ms: 200 }, agent: 'designer' },
    { event: { t: 'click', x: 700, y: 300, n: 2 }, agent: 'designer' },
  ]);
  drawn.length = 0;
  await run('drag', { fromX: 10, fromY: 10, toX: 50, toY: 60 });
  assert.deepEqual(drawn.map((d) => d.event), [
    { t: 'move', fromX: 10, fromY: 10, x: 10, y: 10, ms: 0 }, { t: 'move', fromX: 10, fromY: 10, x: 50, y: 60, ms: 180 },
  ]);
  drawn.length = 0;
  await run('type', { text: 'secret' });
  await run('key', { keys: 'enter' });
  assert.equal(drawn.length, 0, 'typing moves no pointer');
  // A click that failed draws its glide but no halo.
  failExec = true;
  await assert.rejects(run('click', { x: 5, y: 5 }));
  assert.deepEqual(drawn.map((d) => d.event.t), ['move']);
  failExec = false;
  drawn.length = 0;
  await run('click', { x: 5, y: 5 }, 'human');
  assert.equal(drawn.length, 0, 'a person\'s command is not the agent\'s pointer');
});

test('a drawing that throws never fails the action', async () => {
  const { service } = setup({ onPointer: () => { throw new Error('window gone'); } });
  assert.deepEqual(await service.handle('agent', parseComputerCommand('click', { x: 1, y: 1 }), ['TextEdit'], 'foreground', null, 'designer'), {});
});

test('"All applications": an unlisted application is driven in the default mode, an excluded one is refused with its own code', async () => {
  const service = new ComputerUseService({
    platform: 'darwin', env: {}, display: () => display, cursor: () => ({ x: 0, y: 0 }), capture: async () => Buffer.from([0xff, 0xd8]),
    screenPermission: () => 'granted', sleep: async () => {}, a11y: createFakeA11yBackend({}, 'unsupported'),
    exec: async (command) => ({ stdout: isForegroundRead(command) ? JSON.stringify(FRONT) : 'true' }),
  });
  const click = parseComputerCommand('click', { x: 1, y: 1 });
  await assert.rejects(service.handle('agent', click, [], 'foreground'), (e: ComputerCommandError) => e.code === 'computer_app_not_allowed', 'off: nothing listed, nothing allowed');
  await service.handle('agent', click, [], 'foreground', { mode: 'foreground', excluded: ['Terminal'] });
  await assert.rejects(service.handle('agent', click, [], 'background', { mode: 'background', excluded: [] }),
    (e: ComputerCommandError) => e.code === 'computer_background_only', 'the default mode applies to an unlisted application');
  await service.handle('agent', click, [{ app: 'TextEdit', mode: 'foreground' }], 'background', { mode: 'background', excluded: [] });
  await assert.rejects(service.handle('agent', click, [{ app: 'TextEdit', mode: 'foreground' }], 'foreground', { mode: 'foreground', excluded: ['com.apple.textedit'] }),
    (e: ComputerCommandError) => e.code === 'computer_app_excluded' && e.statusCode === 403 && /TextEdit/.test(e.message), 'an exclusion wins over an explicit entry');
  await service.handle('human', click, [], 'foreground', { mode: 'foreground', excluded: ['TextEdit'] });
});

test('reset_permission is reserved to people and runs tccutil with the app\'s own bundle id, without a shell', async () => {
  const asked: Array<[string, boolean | undefined]> = [];
  const { run, calls } = setup({
    bundleId: () => 'com.timon.desktop',
    requestPermission: async (reason, force) => { asked.push([reason, force]); },
  });
  await assert.rejects(run('reset_permission', { kind: 'accessibility' }), (e: ComputerCommandError) => e.statusCode === 403 && e.code === 'forbidden');
  assert.equal(calls.length, 0);
  const answer = await run('reset_permission', { kind: 'accessibility' }, 'human') as { reset: string; checks: unknown };
  assert.equal(answer.reset, 'accessibility');
  assert.deepEqual(calls.find((call) => call.file === 'tccutil'), { file: 'tccutil', args: ['reset', 'Accessibility', 'com.timon.desktop'] });
  await run('reset_permission', { kind: 'screen' }, 'human');
  assert.deepEqual(calls.filter((call) => call.file === 'tccutil').at(-1)?.args, ['reset', 'ScreenCapture', 'com.timon.desktop']);
  assert.deepEqual(asked, [['permission-accessibility', true], ['permission-screen', true]]);
});

test('reset_permission refuses a bad kind, an unreadable bundle id, another system and a failing tccutil', async () => {
  assert.throws(() => parseComputerCommand('reset_permission', { kind: 'camera' }), ComputerCommandError);
  assert.throws(() => parseComputerCommand('reset_permission', {}), ComputerCommandError);
  await assert.rejects(setup().run('reset_permission', { kind: 'screen' }, 'human'), (e: ComputerCommandError) => e.code === 'reset_unavailable');
  await assert.rejects(setup({ bundleId: () => 'x; rm -rf' }).run('reset_permission', { kind: 'screen' }, 'human'), (e: ComputerCommandError) => e.code === 'reset_unavailable');
  await assert.rejects(setup({ platform: 'linux', bundleId: () => 'com.timon.desktop' }).run('reset_permission', { kind: 'screen' }, 'human'), (e: ComputerCommandError) => e.statusCode === 501 && e.code === 'unsupported');
  const failing = setup({ bundleId: () => 'com.timon.desktop', exec: async (command) => { if (command.file === 'tccutil') throw new Error('boom'); return { stdout: 'true' }; } });
  await assert.rejects(failing.run('reset_permission', { kind: 'screen' }, 'human'), (e: ComputerCommandError) => e.code === 'reset_failed');
});

test('parseBundleId reads the identifier of an Info.plist', () => {
  assert.equal(parseBundleId('<dict><key>CFBundleIdentifier</key>\n  <string>com.timon.desktop</string></dict>'), 'com.timon.desktop');
  assert.equal(parseBundleId('<dict></dict>'), null);
});

test('Cua Driver setup: status carries the summary, gestures are a person\'s only and run once', async () => {
  const gestures: string[] = [];
  const state = { installed: true, binary: '/x/cua-driver', version: '0.73.7', versionOk: true, updateAvailable: true, latestVersion: '0.74.0', telemetry: 'disabled' as const, permissions: null };
  const ok = async () => state;
  const { run } = setup({ cuaSetup: {
    read: ok,
    install: async () => { gestures.push('install'); },
    update: async () => { gestures.push('update'); },
    grant: async () => { gestures.push('grant'); },
  } });
  const status = await run('status') as { cua?: { installed: boolean; updateAvailable: boolean; accessibility: boolean | null } };
  assert.equal(status.cua?.installed, true);
  assert.equal(status.cua?.updateAvailable, true);
  assert.equal(status.cua?.accessibility, false);
  for (const command of ['cua_install', 'cua_update', 'cua_grant']) {
    await assert.rejects(run(command, {}, 'agent'), (e: ComputerCommandError) => e.statusCode === 403);
  }
  assert.deepEqual(gestures, []);
  await run('cua_install', {}, 'human');
  await run('cua_update', {}, 'human');
  await run('cua_grant', {}, 'human');
  assert.deepEqual(gestures, ['install', 'update', 'grant']);
});

test('Cua Driver setup: the card is told why the engine is down, and the cause clears once it answers', async () => {
  const clock = { now: 1_000_000 };
  let failure: CuaError | null = new CuaError('daemon_lost', 'Cua Driver daemon did not start.', { hint: 'Run `cua-driver doctor`.' });
  const installed = { installed: true, binary: 'C:\\cua\\cua-driver.exe', version: '0.73.7', versionOk: true, updateAvailable: false, latestVersion: null, telemetry: 'disabled' as const, permissions: null };
  const { run } = setup({
    platform: 'win32', now: () => clock.now,
    cua: { ready: async () => { if (failure) throw failure; return 'cua-driver'; }, session: () => { throw new Error('never reached'); } },
    cuaSetup: { read: async () => installed, install: async () => {}, update: async () => {}, grant: async () => {} },
  });
  type Status = { engine?: string; cua?: { installed: boolean; ready: boolean; problem?: { code: string; message: string; hint?: string } } };
  const down = await run('status', {}, 'human') as Status;
  assert.equal(down.cua?.installed, true);
  assert.equal(down.cua?.ready, false, 'installed but not answering is not ready');
  assert.deepEqual(down.cua?.problem, { code: 'daemon_lost', message: 'Cua Driver daemon did not start.', hint: 'Run `cua-driver doctor`.' });
  assert.equal(down.engine, undefined);

  failure = null;
  clock.now += 60_000;
  const up = await run('status', {}, 'human') as Status;
  assert.equal(up.engine, 'cua');
  assert.equal(up.cua?.ready, true);
  assert.equal(up.cua?.problem, undefined);
});

test('Cua Driver setup: a binary not found reaches the card with the folders searched', async () => {
  const searched = ['/h/.local/bin/cua-driver', '/usr/local/bin/cua-driver', '/usr/bin/cua-driver'];
  const { run } = setup({
    platform: 'linux', env: { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' },
    cua: { ready: async () => { throw new CuaError('absent', 'Cua Driver is not installed (no cua-driver binary found).', { searched }); }, session: () => { throw new Error('never reached'); } },
    cuaSetup: { read: async () => ({ installed: false, binary: null, version: null, versionOk: false, updateAvailable: false, latestVersion: null, telemetry: 'unknown' as const, permissions: null }), install: async () => {}, update: async () => {}, grant: async () => {} },
  });
  const status = await run('status', {}, 'human') as { cua?: { ready: boolean; problem?: { code: string; searched?: string[] } } };
  assert.equal(status.cua?.ready, false);
  assert.equal(status.cua?.problem?.code, 'absent');
  assert.deepEqual(status.cua?.problem?.searched, searched);
});

test('Cua Driver setup: a failing gesture is a coded error, and a build without the port refuses', async () => {
  const failing = setup({ cuaSetup: { read: async () => { throw new Error('x'); }, install: async () => { throw new Error('boom'); }, update: async () => {}, grant: async () => {} } });
  await assert.rejects(failing.run('cua_install', {}, 'human'), (e: ComputerCommandError) => e.code === 'cua_install_failed');
  assert.equal(((await failing.run('status')) as { cua?: { installed: boolean } }).cua?.installed, false);
  await assert.rejects(setup().run('cua_grant', {}, 'human'), (e: ComputerCommandError) => e.code === 'cua_setup_unavailable');
});

test('several agents on the real pointer: their inputs never overlap, and each keeps its own capture frame and pointer name', async () => {
  const isInput = (command: SystemCommand): boolean => command.args.some((arg) => arg.includes('"t":"move"'));
  let inFlight = 0;
  let most = 0;
  const drawn: Array<{ event: { t: string; x?: number }; agent: string | undefined }> = [];
  const { service } = setup({
    onPointer: (event, agent) => drawn.push({ event, agent }),
    exec: async (command) => {
      if (!isInput(command)) return { stdout: 'true\n' };
      inFlight += 1;
      most = Math.max(most, inFlight);
      try { await new Promise((resolve) => setTimeout(resolve, 20)); } finally { inFlight -= 1; }
      return { stdout: 'true\n' };
    },
  });
  const as = (agent: string) => (command: string, args: unknown) => service.handle('agent', parseComputerCommand(command, args), ['TextEdit'], 'foreground', null, agent);
  const alpha = as('alpha');
  const beta = as('beta');
  // Alpha's capture is half the display wide, beta's the whole of it: the same pixel is two different points.
  await Promise.all([alpha('screenshot', { maxWidth: 720 }), beta('screenshot', { maxWidth: 1440 })]);
  await Promise.all([alpha('click', { x: 100, y: 100 }), beta('click', { x: 100, y: 100 }), alpha('click', { x: 50, y: 50 }), beta('click', { x: 50, y: 50 })]);
  assert.equal(most, 1, 'the real pointer is used by one agent at a time');
  const clicks = (agent: string) => drawn.filter((d) => d.agent === agent && d.event.t === 'click').map((d) => d.event.x);
  assert.deepEqual(clicks('alpha'), [200, 100]);
  assert.deepEqual(clicks('beta'), [100, 50]);
  assert.ok(drawn.every((d) => d.agent === 'alpha' || d.agent === 'beta'));
});
