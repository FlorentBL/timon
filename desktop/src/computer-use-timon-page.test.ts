import assert from 'node:assert/strict';
import test from 'node:test';
import { ComputerCommandError, parseComputerCommand } from './computer-use-protocol.js';
import { ComputerUseService, type ComputerUseDeps } from './computer-use-service.js';
import { minimizeOwnWindows, type OwnWindow } from './computer-use-timon-windows.js';
import { createFakeA11yBackend } from './computer-use-a11y-fake.js';
import type { SystemCommand } from './computer-use-input.js';
import { isOwnProcess, isTimonPage, originMarkers } from './computer-use-timon-page.js';
import { parseClientStacking, readAccessibilityTitle, readForegroundWindow, readWindowAt } from './computer-use-windows.js';
import { windowTitle } from './window-machine.js';

const ORIGINS = ['http://127.0.0.1:3110', 'http://127.0.0.1:3010'];
const TIMON_TITLE = 'Timon beta - Agentic Workstation';
/** The desktop window once it names its machine, written by the app's own title function. */
const DESKTOP_TITLE = windowTitle('Timon', 'Office VPS');
/** The desktop app's own process in the simulated machines; no other window is owned by it unless a test says so. */
const OWN_PID = 4321;

test('a title starting with the product name is a Timon page, in every browser and in the desktop app', () => {
  for (const title of [
    'Timon',
    'Timon DEV',
    `${TIMON_TITLE}`,
    `${TIMON_TITLE} DEV`,
    `${TIMON_TITLE} - Google Chrome`,
    `${TIMON_TITLE} - Brave`,
    `${TIMON_TITLE} — Mozilla Firefox`,
    `${TIMON_TITLE} and 2 more pages - Personal - Microsoft​ Edge`,
    `(3) ${TIMON_TITLE} - Google Chrome`,
    `  ● ${TIMON_TITLE}`,
    DESKTOP_TITLE,
    'Office VPS — Timon',
    'Atelier — Timon ',
  ]) assert.equal(isTimonPage(title), true, title);
});

test('other windows are not Timon pages, a folder or a word that merely contains the name included', () => {
  for (const title of [
    '',
    'timon — Visual Studio Code',
    'AGENTS.md — timon — Visual Studio Code',
    'user@host: ~/projects/timon',
    'Timonerie - Wikipedia - Mozilla Firefox',
    'timon e2e',
    'Docs - Firefox',
    'About Timon - Google Search - Google Chrome',
    'notes — timon',
    'Office VPS — Timonerie',
    'Office VPS — Timon — Visual Studio Code',
  ]) assert.equal(isTimonPage(title, ORIGINS), false, title);
});

test('a process of the desktop app owns a Timon window, an unknown or foreign process does not', () => {
  assert.equal(isOwnProcess(OWN_PID, [OWN_PID, 99]), true);
  assert.equal(isOwnProcess(77, [OWN_PID]), false);
  assert.equal(isOwnProcess(undefined, [OWN_PID]), false);
  assert.equal(isOwnProcess(0, [0]), false, 'pid 0 is no process');
});

test('a title carrying the host and port of an app of this home is a Timon page, whatever the loopback spelling', () => {
  assert.equal(isTimonPage('127.0.0.1:3110/chat - Google Chrome', ORIGINS), true);
  assert.equal(isTimonPage('localhost:3110/agents — Mozilla Firefox', ORIGINS), true);
  assert.equal(isTimonPage('http://[::1]:3010/api/health', ORIGINS), true);
  assert.equal(isTimonPage('127.0.0.1:31100/x - Google Chrome', ORIGINS), false, 'another port that starts the same');
  assert.equal(isTimonPage('10.127.0.0.1:3110', ORIGINS), false, 'another host that ends the same');
  assert.equal(isTimonPage('localhost:3000 - Google Chrome', ORIGINS), false, 'another local app');
  assert.equal(isTimonPage('127.0.0.1:3110/chat - Google Chrome'), false, 'without origins only the name decides');
});

test('origin markers: loopback aliases, a remote host, nothing too broad and nothing invalid', () => {
  assert.deepEqual(originMarkers(['http://127.0.0.1:3110']), ['localhost:3110', '127.0.0.1:3110', '[::1]:3110']);
  assert.deepEqual(originMarkers(['https://timon.example.com:8443', 'https://timon.example.com']), ['timon.example.com:8443', 'timon.example.com']);
  assert.deepEqual(originMarkers(['http://localhost', 'file:///tmp/x', 'not a url']), [], 'a bare localhost would match any local page');
});

// ── The service, on each system's own way of reading the window in front ────────

const display = { width: 1440, height: 900, scaleFactor: 1 };
const isMacForeground = (command: SystemCommand): boolean => command.file === 'osascript' && command.args.some((arg) => arg.includes('const win = axGet($.AXUIElementCreateApplication(pid)'));

/** A window on the simulated screen, in points (the display's scale is 1, so in pixels too), and the process owning it. */
interface Shown { title: string; x: number; y: number; width: number; height: number; pid?: number }

/**
 * What the screen shows: the window in front and its process, the windows from the top of the stack
 * down, and whether the window under a point can be read.
 */
interface Screen { front: string; frontPid?: number; stack?: Shown[]; unreadable?: boolean }

const isMacWindowAt = (command: SystemCommand): boolean => command.file === 'osascript' && command.args.some((arg) => arg.includes('kCGWindowAlpha'));
const isMacAxTitle = (command: SystemCommand): boolean => command.file === 'osascript' && command.args.some((arg) => arg.includes("axText(window, 'AXTitle')"));
const LINUX_FIRST_ID = 1001;

/** A simulated machine whose window in front is a browser titled `screen.front` (or `screen` itself). */
function machine(platform: 'darwin' | 'win32' | 'linux', screenOrTitle: string | Screen, extra: Pick<ComputerUseDeps, 'minimizeTimon'> = {}) {
  const screen: Screen = typeof screenOrTitle === 'string' ? { front: screenOrTitle } : screenOrTitle;
  const title = screen.front;
  const stack = screen.stack ?? [{ title, x: 0, y: 0, width: display.width, height: display.height, ...(screen.frontPid ? { pid: screen.frontPid } : {}) }];
  const windowAt = (x: number, y: number): Shown | undefined => stack.find((w) => w.title && x >= w.x && y >= w.y && x < w.x + w.width && y < w.y + w.height);
  const answerAt = (x: number, y: number): string => {
    const w = windowAt(x, y);
    return JSON.stringify(w ? { title: w.title, ...(w.pid ? { pid: w.pid } : {}) } : { title: '' });
  };
  const frontPid = screen.frontPid ? { pid: screen.frontPid } : {};
  const capturePid = screen.frontPid ?? 77;
  const bounds = { x: 0, y: 0, width: display.width, height: display.height };
  const inputs: SystemCommand[] = [];
  const exec = async (command: SystemCommand): Promise<{ stdout: string }> => {
    if (platform === 'darwin') {
      if (isMacForeground(command)) return { stdout: JSON.stringify({ bundle: 'com.google.Chrome', name: 'Google Chrome', exe: 'Google Chrome', title, ...frontPid }) };
      if (isMacWindowAt(command)) {
        if (screen.unreadable) return { stdout: '' };
        const [x, y] = JSON.parse(command.args[4]!) as [number, number];
        return { stdout: answerAt(x, y) };
      }
      if (command.args.some((arg) => arg.includes('kCGWindowListOptionOnScreenOnly'))) {
        return { stdout: JSON.stringify([{ id: `${capturePid}:1`, title, app: 'Google Chrome', focused: true, pid: capturePid, bounds }]) };
      }
      if (command.args.length > 4) inputs.push(command);
      return { stdout: 'true\n' };
    }
    if (platform === 'win32') {
      const query = command.env?.TIMON_CU_QUERY;
      const parsed = query ? JSON.parse(query) as { q: string; x?: number; y?: number } : null;
      if (parsed?.q === 'foreground') return { stdout: JSON.stringify({ name: 'Google Chrome', exe: 'chrome', title, ...frontPid }) };
      if (parsed?.q === 'at') return { stdout: screen.unreadable ? '' : answerAt(parsed.x!, parsed.y!) };
      if (parsed?.q === 'windows') return { stdout: JSON.stringify([{ id: '4242', title, app: 'Google Chrome', exe: 'chrome', focused: true, pid: capturePid }]) };
      if (parsed?.q === 'rect') return { stdout: JSON.stringify(bounds) };
      if (command.env?.TIMON_CU_STEPS) inputs.push(command);
      return { stdout: '' };
    }
    const [verb, id] = command.args;
    const shown = (windowId: string | undefined): Shown | undefined => stack[Number(windowId) - LINUX_FIRST_ID];
    if (command.file === 'xprop' && command.args.includes('_NET_CLIENT_LIST_STACKING')) {
      if (screen.unreadable) return { stdout: '_NET_CLIENT_LIST_STACKING:  not found.\n' };
      // Bottom to top, as the window manager publishes it.
      const ids = stack.map((_, i) => `0x${(LINUX_FIRST_ID + i).toString(16)}`).reverse();
      return { stdout: `_NET_CLIENT_LIST_STACKING(WINDOW): window id # ${ids.join(', ')}\n` };
    }
    if (command.file === 'xprop' && command.args.includes('_NET_FRAME_EXTENTS')) return { stdout: '_NET_FRAME_EXTENTS:  not found.\n' };
    if (command.file === 'xdotool' && verb === 'search') {
      // `--name .` lists titled windows only: the ghost pointer sheet is not one.
      return { stdout: `4242\n${stack.map((w, i) => (w.title ? `${LINUX_FIRST_ID + i}\n` : '')).join('')}` };
    }
    if (command.file === 'xwininfo') {
      const w = command.args[1] === '4242' ? { ...bounds, width: bounds.width * display.scaleFactor, height: bounds.height * display.scaleFactor } : shown(command.args[1]);
      return { stdout: w ? `\n  Absolute upper-left X:  ${w.x}\n  Absolute upper-left Y:  ${w.y}\n  Width: ${w.width}\n  Height: ${w.height}\n  Map State: IsViewable\n` : '' };
    }
    if (command.file === 'xdotool' && verb === 'getactivewindow') return { stdout: '4242\n' };
    if (command.file === 'xdotool' && verb === 'getwindowpid') return { stdout: `${(id === '4242' ? screen.frontPid : shown(id)?.pid) ?? 77}\n` };
    if (command.file === 'xdotool' && verb === 'getwindowname') return { stdout: `${id === '4242' ? title : shown(id)?.title ?? ''}\n` };
    if (command.file === 'xprop') return { stdout: 'WM_CLASS(STRING) = "Navigator", "firefox"\n' };
    if (command.file === 'ps') return { stdout: 'firefox\n' };
    if (command.file === 'xdotool' && verb !== 'version') inputs.push(command);
    return { stdout: '' };
  };
  const service = new ComputerUseService({
    platform, env: platform === 'linux' ? { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' } : {},
    exec, display: () => display, cursor: () => ({ x: 0, y: 0 }),
    capture: async () => Buffer.from([0xff, 0xd8]), captureIsolated: async () => Buffer.from([0xff, 0xd8]),
    screenPermission: () => 'granted', sleep: async () => {}, activeMs: 30,
    a11y: createFakeA11yBackend({}, 'unsupported'),
    timonOrigins: () => ORIGINS,
    ownPids: () => [OWN_PID],
    ...extra,
  });
  const browser = platform === 'darwin' ? 'Google Chrome' : platform === 'win32' ? 'chrome' : 'firefox';
  const run = (command: string, args?: unknown, actor: 'agent' | 'human' = 'agent') => service.handle(actor, parseComputerCommand(command, args), [browser]);
  return { run, inputs, exec, service };
}

const ACTIONS: Array<[string, unknown]> = [
  ['click', { x: 10, y: 10 }], ['double_click', { x: 10, y: 10 }], ['move', { x: 10, y: 10 }],
  ['drag', { fromX: 1, fromY: 1, toX: 9, toY: 9 }], ['type', { text: 'yes' }], ['key', { keys: 'Return' }],
  ['scroll', { x: 10, y: 10, deltaY: 3 }],
];

for (const platform of ['darwin', 'win32', 'linux'] as const) {
  test(`${platform}: the window in front is read with its title`, async () => {
    const { exec } = machine(platform, `${TIMON_TITLE} - Google Chrome`);
    const front = await readForegroundWindow(platform, exec);
    assert.equal(front.title, `${TIMON_TITLE} - Google Chrome`);
    assert.ok(front.app, 'the application is read too');
  });

  test(`${platform}: every mouse and keyboard action of an agent is refused on a Timon page in an allowed browser`, async () => {
    for (const title of [`${TIMON_TITLE} - Google Chrome`, '127.0.0.1:3110/chat - Google Chrome']) {
      const { run, inputs } = machine(platform, title);
      for (const [command, args] of ACTIONS) {
        await assert.rejects(run(command, args), (e: ComputerCommandError) => e.code === 'computer_timon_page' && e.statusCode === 403
          && /shows a Timon page/.test(e.message) && !e.message.includes(title), `${command} on "${title}"`);
      }
      assert.equal(inputs.length, 0, 'nothing reached the mouse or the keyboard');
    }
  });

  test(`${platform}: a browser on another page and a person's actions stay allowed, while Timon captures are refused`, async () => {
    const other = machine(platform, 'Docs - Google Chrome');
    for (const [command, args] of ACTIONS) await other.run(command, args);
    assert.equal(other.inputs.length, ACTIONS.length);
    const timon = machine(platform, `${TIMON_TITLE} - Google Chrome`);
    await assert.rejects(timon.run('screenshot'), (e: ComputerCommandError) => e.code === 'computer_timon_page');
    await timon.run('click', { x: 10, y: 10 }, 'human');
    assert.equal(timon.inputs.length, 1, 'a person\'s click is never judged');
  });

  test(`${platform}: every action of an agent is refused on the desktop window titled with its machine`, async () => {
    const { run, inputs } = machine(platform, DESKTOP_TITLE);
    for (const [command, args] of ACTIONS) {
      await assert.rejects(run(command, args), (e: ComputerCommandError) => e.code === 'computer_timon_page' && e.statusCode === 403, command);
    }
    assert.equal(inputs.length, 0, 'nothing reached the mouse or the keyboard');
  });

  test(`${platform}: a window owned by the desktop app is refused whatever its title, a foreign process's is not`, async () => {
    const own = machine(platform, { front: 'Untitled', frontPid: OWN_PID });
    for (const [command, args] of ACTIONS) {
      await assert.rejects(own.run(command, args), (e: ComputerCommandError) => e.code === 'computer_timon_page', command);
    }
    assert.equal(own.inputs.length, 0);
    const foreign = machine(platform, { front: 'Untitled', frontPid: OWN_PID + 1 });
    await foreign.run('click', { x: 10, y: 10 });
    assert.equal(foreign.inputs.length, 1);
  });
}

test('an accessibility action on a Timon window is refused like a click', async () => {
  const tree = [{ path: '0', role: 'button', name: 'Allow', enabled: true, actions: ['press'] }];
  const windows = [
    { id: '10:1', title: `${TIMON_TITLE} - Google Chrome`, app: 'Google Chrome', bundle: 'com.google.Chrome', focused: true },
    { id: '20:1', title: 'Docs - Google Chrome', app: 'Google Chrome', bundle: 'com.google.Chrome', focused: false },
  ];
  const backend = createFakeA11yBackend({ '10:1': tree, '20:1': tree });
  const service = new ComputerUseService({
    platform: 'darwin', env: {}, display: () => display, cursor: () => ({ x: 0, y: 0 }),
    capture: async () => Buffer.from([0xff, 0xd8]), screenPermission: () => 'granted', sleep: async () => {}, activeMs: 30,
    a11y: backend,
    exec: async (command) => (command.args.some((arg) => arg.includes('kCGWindowListOptionOnScreenOnly')) ? { stdout: JSON.stringify(windows) } : { stdout: 'true' }),
  });
  const press = (id: string) => service.handle('agent', parseComputerCommand('a11y_action', { id, action: 'press' }), ['Google Chrome']);
  await assert.rejects(press('10:1#0'), (e: ComputerCommandError) => e.code === 'computer_timon_page' && /That window shows a Timon page/.test(e.message));
  assert.equal(backend.acts.length, 0);
  await press('20:1#0');
  assert.equal(backend.acts.length, 1);
});

// ── The window under the point an action aims at ─────────────────────────────────

/** An allowed browser on the left of the screen, a Timon window behind it whose right side shows. */
const CORNER: Screen = {
  front: 'Docs - Google Chrome',
  stack: [
    { title: '', x: 0, y: 0, width: 1440, height: 900 }, // the ghost pointer sheet: untitled, click-through
    { title: 'Docs - Google Chrome', x: 0, y: 0, width: 1000, height: 900 },
    { title: `${TIMON_TITLE} - Google Chrome`, x: 200, y: 0, width: 1240, height: 900 },
  ],
};
/** Screenshot pixels, of the default frame (no screenshot yet): a little smaller than the display's points. */
const ON_TIMON = { x: 1200, y: 300 };
const ON_BROWSER = { x: 300, y: 300 };

for (const platform of ['darwin', 'win32', 'linux'] as const) {
  test(`${platform}: an action aimed at a corner of a Timon window behind an allowed browser is refused`, async () => {
    const { run, inputs } = machine(platform, CORNER);
    const aimed: Array<[string, unknown]> = [
      ['click', ON_TIMON], ['double_click', ON_TIMON], ['move', ON_TIMON], ['scroll', { ...ON_TIMON, deltaY: 3 }],
      ['drag', { fromX: ON_TIMON.x, fromY: ON_TIMON.y, toX: ON_BROWSER.x, toY: ON_BROWSER.y }],
      ['drag', { fromX: ON_BROWSER.x, fromY: ON_BROWSER.y, toX: ON_TIMON.x, toY: ON_TIMON.y }],
    ];
    for (const [command, args] of aimed) {
      await assert.rejects(run(command, args), (e: ComputerCommandError) => e.code === 'computer_timon_page' && e.statusCode === 403
        && /^The window under that point shows a Timon page/.test(e.message) && !e.message.includes(TIMON_TITLE), `${command} ${JSON.stringify(args)}`);
    }
    assert.equal(inputs.length, 0, 'nothing reached the mouse');
  });

  test(`${platform}: the same actions on the browser, typing, and a person's click on Timon stay allowed`, async () => {
    const { run, inputs } = machine(platform, CORNER);
    await run('click', ON_BROWSER);
    await run('scroll', { ...ON_BROWSER, deltaY: 3 });
    await run('drag', { fromX: ON_BROWSER.x, fromY: ON_BROWSER.y, toX: 700, toY: 800 });
    await run('type', { text: 'hello' });
    await run('click', ON_TIMON, 'human');
    assert.equal(inputs.length, 5);
  });

  test(`${platform}: an action aimed at the desktop window behind an allowed browser is refused by its process`, async () => {
    const behind: Screen = {
      front: 'Docs - Google Chrome',
      stack: [CORNER.stack![0]!, CORNER.stack![1]!, { title: 'Untitled', x: 200, y: 0, width: 1240, height: 900, pid: OWN_PID }],
    };
    const { run, inputs } = machine(platform, behind);
    await assert.rejects(run('click', ON_TIMON), (e: ComputerCommandError) => e.code === 'computer_timon_page'
      && /^The window under that point shows a Timon page/.test(e.message));
    await run('click', ON_BROWSER);
    assert.equal(inputs.length, 1, 'only the click on the browser went through');
  });

  test(`${platform}: a window under the point that cannot be read lets the action through, as an unreadable title in front does`, async () => {
    const { run, inputs } = machine(platform, { ...CORNER, unreadable: true });
    await run('click', ON_TIMON);
    assert.equal(inputs.length, 1);
  });
}

test('the window under a point is asked in points on macOS and in physical pixels on Windows', async () => {
  const seen: SystemCommand[] = [];
  const exec = async (command: SystemCommand) => { seen.push(command); return { stdout: JSON.stringify({ title: 'Docs' }) }; };
  assert.deepEqual(await readWindowAt('darwin', exec, { x: 100.5, y: 50 }, 2), { title: 'Docs' });
  assert.deepEqual(JSON.parse(seen[0]!.args[4]!), [100.5, 50]);
  assert.deepEqual(await readWindowAt('win32', exec, { x: 100.5, y: 50 }, 1.5), { title: 'Docs' });
  assert.deepEqual(JSON.parse(seen[1]!.worker!.input), { q: 'at', x: 151, y: 75 });
  const failing = async (): Promise<{ stdout: string }> => { throw new Error('gone'); };
  assert.equal(await readWindowAt('win32', failing, { x: 1, y: 1 }, 1), null, 'a failed read is unreadable, not an empty screen');
  const owned = async () => ({ stdout: JSON.stringify({ title: 'Docs', pid: 812 }) });
  assert.deepEqual(await readWindowAt('win32', owned, { x: 1, y: 1 }, 1), { title: 'Docs', pid: 812 }, 'the owning process comes with the title');
  const bogus = async () => ({ stdout: JSON.stringify({ title: 'Docs', pid: -3 }) });
  assert.deepEqual(await readWindowAt('win32', bogus, { x: 1, y: 1 }, 1), { title: 'Docs' }, 'a pid that is no process is dropped');
});

test('the Windows worker finds the window under a point the way a click does', async () => {
  const { WINDOWS_WORKER_SCRIPT } = await import('./computer-use-input.js');
  for (const piece of ['WindowFromPoint(p)', 'GetAncestor(WindowFromPoint(p), 2)', 'GetWindow(h, 2)', 'GetWindowLong(h, -20) & 32', "'at' {", '$result.pid = [TimonInput]::Pid($h)', '$result.pid = [TimonInput]::Pid($fg)']) {
    assert.ok(WINDOWS_WORKER_SCRIPT.includes(piece), piece);
  }
  assert.equal(/^[ \t]*#/m.test(WINDOWS_WORKER_SCRIPT), false, 'comment lines do not travel in the capped environment variable');
});

test('the X11 stacking order is read bottom to top, and an unpublished one is unreadable', () => {
  assert.deepEqual(parseClientStacking('_NET_CLIENT_LIST_STACKING(WINDOW): window id # 0x1e00003, 0x2400007\n'), ['31457283', '37748743']);
  assert.equal(parseClientStacking('_NET_CLIENT_LIST_STACKING:  not found.\n'), null);
  assert.equal(parseClientStacking(null), null);
});

test('macOS: an accessibility action is judged on the AXTitle of its window too', async () => {
  const tree = [{ path: '0', role: 'button', name: 'Allow', enabled: true, actions: ['press'] }];
  // Without Screen Recording the window server gives no title: the list says nothing.
  const windows = [{ id: '10:1', title: '', app: 'Google Chrome', bundle: 'com.google.Chrome', focused: true }];
  const backend = createFakeA11yBackend({ '10:1': tree });
  let axTitle = `${TIMON_TITLE} - Google Chrome`;
  const service = new ComputerUseService({
    platform: 'darwin', env: {}, display: () => display, cursor: () => ({ x: 0, y: 0 }),
    capture: async () => Buffer.from([0xff, 0xd8]), screenPermission: () => 'granted', sleep: async () => {}, activeMs: 30,
    a11y: backend,
    exec: async (command) => {
      if (isMacAxTitle(command)) return { stdout: JSON.stringify({ title: axTitle }) };
      return command.args.some((arg) => arg.includes('kCGWindowListOptionOnScreenOnly')) ? { stdout: JSON.stringify(windows) } : { stdout: 'true' };
    },
  });
  const press = () => service.handle('agent', parseComputerCommand('a11y_action', { id: '10:1#0', action: 'press' }), ['Google Chrome']);
  await assert.rejects(press(), (e: ComputerCommandError) => e.code === 'computer_timon_page');
  assert.equal(backend.acts.length, 0);
  axTitle = 'Docs - Google Chrome';
  await press();
  assert.equal(backend.acts.length, 1);
  assert.equal(await readAccessibilityTitle('win32', async () => ({ stdout: '{"title":"x"}' }), '10:1'), null, 'macOS only');
});

test('Windows: pressing Allow through accessibility in the desktop window is refused, by its process and by its title', async () => {
  const tree = [{ path: '0', role: 'button', name: 'Allow', enabled: true, actions: ['press'] }];
  // The issue's machine: the desktop window named after its machine, no AXTitle to read on Windows.
  const windows = [
    { id: '100', title: DESKTOP_TITLE, app: 'Timon', exe: 'Timon', focused: true, pid: OWN_PID },
    { id: '200', title: 'Settings', app: 'Timon', exe: 'Timon', focused: false, pid: OWN_PID },
    { id: '300', title: DESKTOP_TITLE, app: 'Timon', exe: 'Timon', focused: false },
    { id: '400', title: 'Docs - Google Chrome', app: 'Google Chrome', exe: 'chrome', focused: false, pid: 812 },
  ];
  const backend = createFakeA11yBackend({ '100': tree, '200': tree, '300': tree, '400': tree });
  const service = new ComputerUseService({
    platform: 'win32', env: {}, display: () => display, cursor: () => ({ x: 0, y: 0 }),
    capture: async () => Buffer.from([0xff, 0xd8]), screenPermission: () => 'granted', sleep: async () => {}, activeMs: 30,
    a11y: backend, ownPids: () => [OWN_PID],
    exec: async (command) => (JSON.parse(command.env?.TIMON_CU_QUERY ?? '{}').q === 'windows' ? { stdout: JSON.stringify(windows) } : { stdout: '' }),
  });
  // Timon itself on the allowed list, in the background mode the issue used.
  const press = (id: string) => service.handle('agent', parseComputerCommand('a11y_action', { id, action: 'press' }), [{ app: 'Timon', mode: 'background' }, 'chrome']);
  for (const id of ['100#0', '200#0', '300#0']) {
    await assert.rejects(press(id), (e: ComputerCommandError) => e.code === 'computer_timon_page' && /That window shows a Timon page/.test(e.message), id);
  }
  assert.equal(backend.acts.length, 0, 'no button of the desktop window was pressed');
  await press('400#0');
  assert.equal(backend.acts.length, 1);
});

// ── Minimising Timon after a person's yes ────────────────────────────────────────

/** A simulated window of the desktop app; `log` records what was done to it. */
function ownWindow(name: string, state: Partial<{ visible: boolean; minimized: boolean; minimizable: boolean; focusable: boolean; destroyed: boolean }> = {}, log: string[] = []) {
  const s = { visible: true, minimized: false, minimizable: true, focusable: true, destroyed: false, ...state };
  const window: OwnWindow & { state: typeof s } = {
    state: s,
    isDestroyed: () => s.destroyed, isVisible: () => s.visible, isMinimized: () => s.minimized,
    isMinimizable: () => s.minimizable, isFocusable: () => s.focusable,
    minimize: () => { s.minimized = true; log.push(`minimize ${name}`); },
    restore: () => { s.minimized = false; log.push(`restore ${name}`); },
  };
  return window;
}

test('the refusal on a Timon page tells the agent to ask, never to decide or minimise Timon alone', async () => {
  const { run } = machine('linux', `${TIMON_TITLE} - Google Chrome`);
  await assert.rejects(run('click', { x: 10, y: 10 }), (e: ComputerCommandError) => e.code === 'computer_timon_page'
    && /Do not decide alone and never minimise Timon yourself/.test(e.message) && /ask the user/.test(e.message));
});

test('minimising takes down the windows a person sees, and restoring brings back only those', () => {
  const log: string[] = [];
  const main = ownWindow('main', {}, log);
  const settings = ownWindow('settings', {}, log);
  const before = ownWindow('already-down', { minimized: true }, log);
  const bar = ownWindow('stop-bar', { minimizable: false, focusable: false }, log);
  const sheet = ownWindow('pointer-sheet', { focusable: false, minimizable: false }, log);
  const hidden = ownWindow('hidden', { visible: false }, log);
  const gone = ownWindow('closed', { destroyed: true }, log);
  const done = minimizeOwnWindows([main, settings, before, bar, sheet, hidden, gone]);
  assert.equal(done.count, 2);
  assert.deepEqual(log, ['minimize main', 'minimize settings']);
  // The person brought the settings window back themselves: it is left alone.
  settings.state.minimized = false;
  done.restore();
  done.restore();
  assert.deepEqual(log, ['minimize main', 'minimize settings', 'restore main'], 'once, and only what this call took down');
  assert.equal(before.state.minimized, true, 'a window minimised before stays minimised');
});

for (const platform of ['darwin', 'win32', 'linux'] as const) {
  test(`${platform}: after Timon was minimised and restored, a click on a Timon page is still refused`, async () => {
    const log: string[] = [];
    const main = ownWindow('main', {}, log);
    const { run, inputs } = machine(platform, { front: 'Timon', frontPid: OWN_PID }, { minimizeTimon: () => minimizeOwnWindows([main]) });
    assert.deepEqual(await run('minimize_timon'), { minimized: 1 });
    assert.equal(main.state.minimized, true);
    // The rule is not relaxed: whatever window shows Timon after the minimising is refused as before.
    await assert.rejects(run('click', { x: 10, y: 10 }), (e: ComputerCommandError) => e.code === 'computer_timon_page');
    assert.deepEqual(await run('restore_timon'), { restored: 1 });
    assert.equal(main.state.minimized, false);
    await assert.rejects(run('click', { x: 10, y: 10 }), (e: ComputerCommandError) => e.code === 'computer_timon_page');
    assert.equal(inputs.length, 0, 'nothing reached the mouse');
    assert.deepEqual(await run('restore_timon'), { restored: 0 }, 'nothing left to put back');
  });
}

test('Stop puts Timon back, and an agent cannot minimise it again while stopped', async () => {
  const log: string[] = [];
  const main = ownWindow('main', {}, log);
  const { run, service } = machine('linux', 'Docs - Google Chrome', { minimizeTimon: () => minimizeOwnWindows([main]) });
  await run('minimize_timon');
  service.stop();
  assert.equal(main.state.minimized, false, 'Stop restored it');
  await assert.rejects(run('minimize_timon'), (e: ComputerCommandError) => e.code === 'computer_stopped');
  assert.deepEqual(log, ['minimize main', 'restore main']);
  // Putting Timon back stays possible while stopped.
  assert.deepEqual(await run('restore_timon'), { restored: 0 });
});

test('without windows to minimise, the command says so instead of pretending', async () => {
  const { run } = machine('win32', 'Docs - Google Chrome');
  await assert.rejects(run('minimize_timon'), (e: ComputerCommandError) => e.code === 'computer_timon_minimize_unavailable' && e.statusCode === 501);
});
