// open_app: an agent launches or brings forward an application, judged on the application its argument
// resolves to. Every effect is simulated: no real application is ever started here.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MAC_HELPER_BUNDLE_ID, MacHelperError } from './computer-use-mac-port.js';
import { ComputerUseService, type ComputerUseDeps, type MacHelperControl } from './computer-use-service.js';
import { ComputerCommandError, parseComputerCommand, type AllAppsScope, type AllowedApp } from './computer-use-protocol.js';
import { isTimonApp } from './computer-use-timon-page.js';
import { createFakeA11yBackend } from './computer-use-a11y-fake.js';
import type { SystemCommand } from './computer-use-input.js';

type Handler = (args: Record<string, unknown>) => unknown;
const display = { width: 1440, height: 900, scaleFactor: 2 };
const FRONT = { bundle: 'com.apple.finder', name: 'Finder', exe: 'Finder', title: '', pid: 600 };

/** The applications the simulated machine has, by every spelling resolve_app accepts. */
const INSTALLED: Record<string, { name: string; bundleId: string; exe: string; pid?: number }> = {
  textedit: { name: 'TextEdit', bundleId: 'com.apple.TextEdit', exe: 'TextEdit' },
  'com.apple.textedit': { name: 'TextEdit', bundleId: 'com.apple.TextEdit', exe: 'TextEdit' },
  '/system/applications/textedit.app': { name: 'TextEdit', bundleId: 'com.apple.TextEdit', exe: 'TextEdit' },
  mail: { name: 'Mail', bundleId: 'com.apple.mail', exe: 'Mail' },
  terminal: { name: 'Terminal', bundleId: 'com.apple.Terminal', exe: 'Terminal' },
  notes: { name: 'Notes', bundleId: 'com.apple.Notes', exe: 'Notes' },
  timon: { name: 'Timon', bundleId: 'com.timon.desktop', exe: 'Timon' },
  'timon computer use': { name: 'Timon Computer Use', bundleId: MAC_HELPER_BUNDLE_ID, exe: 'timon-computer-use' },
  'renamed timon': { name: 'Something', bundleId: 'org.example.something', exe: 'Something', pid: 111 },
};

function resolveHandler(args: Record<string, unknown>): unknown {
  const wanted = String(args.app).toLowerCase();
  const found = INSTALLED[wanted] ?? Object.values(INSTALLED).find((app) => app.bundleId.toLowerCase() === wanted);
  if (!found) throw new MacHelperError('app_not_found', 'No application matches.');
  return { ...found, running: found.pid !== undefined, ...(found.pid ? { pid: found.pid } : {}) };
}

function fakePort(answers: Record<string, Handler | null> = {}) {
  const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  const defaults: Record<string, Handler> = {
    status: () => ({ accessibility: true, screenRecording: true, version: '0.1.14', protocol: 1, pid: 4242 }),
    a11y_probe: () => ({ check: 'ok' }),
    foreground: () => FRONT,
    list_windows: () => ({ windows: [] }),
    resolve_app: resolveHandler,
    open_app: (args) => {
      const found = resolveHandler(args) as { name: string; bundleId: string };
      return { name: found.name, bundleId: found.bundleId, pid: 777, launched: true, windowId: '777:12' };
    },
  };
  const port: MacHelperControl & { calls: typeof calls } = {
    bundleId: MAC_HELPER_BUNDLE_ID,
    calls,
    async call(cmd, args) {
      calls.push({ cmd, args: args ?? {} });
      const handler = cmd in answers ? answers[cmd] : defaults[cmd];
      if (handler === null) return null;
      if (!handler) throw new Error(`unexpected ${cmd}`);
      return handler(args ?? {}) as Record<string, unknown>;
    },
    async restart() { return true; },
  };
  return port;
}

function service(overrides: Partial<ComputerUseDeps> = {}, port: MacHelperControl | null = fakePort()) {
  const commands: SystemCommand[] = [];
  const svc = new ComputerUseService({
    platform: 'darwin', env: {},
    display: () => display,
    cursor: () => ({ x: 0, y: 0 }),
    capture: async () => Buffer.from([0xff, 0xd8]),
    screenPermission: () => 'granted',
    sleep: async () => {},
    activeMs: 30,
    ownPids: () => [111, 112],
    bundleId: () => 'com.timon.desktop',
    ...(port ? { macHelper: port } : {}),
    ...overrides,
    exec: async (command) => { commands.push(command); return (overrides.exec ?? (async () => ({ stdout: 'true' })))(command); },
  });
  const run = (app: unknown, allowed: readonly (string | AllowedApp)[] = ['TextEdit'], everything: AllAppsScope | null = null, actor: 'agent' | 'human' = 'agent') =>
    svc.handle(actor, parseComputerCommand('open_app', { app }), allowed, 'foreground', everything);
  return { svc, run, commands };
}

const refusedWith = (code: string, status: number, pattern?: RegExp) => (e: ComputerCommandError) =>
  e instanceof ComputerCommandError && e.code === code && e.statusCode === status && (!pattern || pattern.test(e.message));

test('open_app validates its argument: a name, a bundle id or an absolute path, never a relative one', () => {
  assert.deepEqual(parseComputerCommand('open_app', { app: '  TextEdit ' }), { command: 'open_app', app: 'TextEdit' });
  assert.deepEqual(parseComputerCommand('open_app', { app: 'com.apple.TextEdit' }), { command: 'open_app', app: 'com.apple.TextEdit' });
  assert.deepEqual(parseComputerCommand('open_app', { app: '/Applications/Visual Studio Code.app' }), { command: 'open_app', app: '/Applications/Visual Studio Code.app' });
  assert.deepEqual(parseComputerCommand('open_app', { app: '~/Applications/Foo.app' }), { command: 'open_app', app: '~/Applications/Foo.app' });
  for (const app of [undefined, '', '   ', 5, 'Apps/Foo.app', '../Foo.app', 'Text\nEdit', 'x'.repeat(1025)]) {
    assert.throws(() => parseComputerCommand('open_app', { app }), ComputerCommandError, String(app));
  }
});

test('through the helper: resolved first, judged, then opened by its bundle id', async () => {
  const port = fakePort();
  const { run, commands } = service({}, port);
  assert.deepEqual(await run('textedit'), { name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 777, launched: true, windowId: '777:12' });
  const asked = port.calls.filter((c) => c.cmd === 'resolve_app' || c.cmd === 'open_app');
  assert.deepEqual(asked, [{ cmd: 'resolve_app', args: { app: 'textedit' } }, { cmd: 'open_app', args: { app: 'com.apple.TextEdit' } }]);
  // A list entry may name it by bundle id, and a path resolves to the same application.
  assert.equal((await run('/System/Applications/TextEdit.app', ['com.apple.TextEdit']) as { name: string }).name, 'TextEdit');
  assert.deepEqual(commands.filter((c) => c.file === 'osascript' || c.file === 'open'), [], 'no script and no open command while the helper answers');
});

test('the same refusals as focus_window, before anything is opened', async () => {
  const port = fakePort();
  const { run } = service({}, port);
  // Not listed.
  await assert.rejects(run('Mail'), refusedWith('computer_app_not_allowed', 403, /That application is Mail \(com\.apple\.mail\)/));
  await assert.rejects(run('Mail', []), refusedWith('computer_app_not_allowed', 403, /no allowed applications/));
  // Background only.
  await assert.rejects(run('Notes', [{ app: 'Notes', mode: 'background' }]), refusedWith('computer_background_only', 403));
  // All applications on, this one excluded: by its bundle id, though the agent asked by name.
  const everything: AllAppsScope = { mode: 'foreground', excluded: ['com.apple.Terminal'] };
  await assert.rejects(run('terminal', [], everything), refusedWith('computer_app_excluded', 403));
  // The exclusion wins over an explicit entry too.
  await assert.rejects(run('Terminal', ['Terminal'], everything), refusedWith('computer_app_excluded', 403));
  // A background-only default for "All applications" refuses too.
  await assert.rejects(run('Mail', [], { mode: 'background', excluded: [] }), refusedWith('computer_background_only', 403));
  // Timon itself, whatever the list says: by bundle id, by its helper, by a process it owns.
  await assert.rejects(run('Timon', ['Timon']), refusedWith('computer_timon_page', 403, /Timon itself/));
  await assert.rejects(run('Timon Computer Use', [], { mode: 'foreground', excluded: [] }), refusedWith('computer_timon_page', 403));
  await assert.rejects(run('renamed timon', ['Something']), refusedWith('computer_timon_page', 403));
  assert.equal(port.calls.filter((c) => c.cmd === 'open_app').length, 0, 'nothing was opened');
  // All applications on and not excluded: opened.
  assert.equal((await run('Mail', [], { mode: 'foreground', excluded: ['Terminal'] }) as { bundleId: string }).bundleId, 'com.apple.mail');
});

test('the helper\'s errors become app_not_found and app_launch_failed', async () => {
  await assert.rejects(service().run('No Such App'), refusedWith('app_not_found', 404, /No application matches "No Such App"/));
  const failing = fakePort({ open_app: () => { throw new MacHelperError('launch_failed', 'no', { launchCode: 256 }); } });
  await assert.rejects(service({}, failing).run('TextEdit'), refusedWith('app_launch_failed', 502, /TextEdit could not be started \(code 256\)/));
  // Another application than the one judged answered: refused, never reported as opened.
  const swapped = fakePort({ open_app: () => ({ name: 'Mail', bundleId: 'com.apple.mail', pid: 9, launched: true }) });
  await assert.rejects(service({}, swapped).run('TextEdit'), refusedWith('app_launch_failed', 502));
  // An already running application is only brought forward.
  const running = fakePort({ open_app: () => ({ name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 5, launched: false }) });
  assert.deepEqual(await service({}, running).run('TextEdit'), { name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 5, launched: false });
});

test('a stopped computer use refuses open_app like any agent action', async () => {
  const port = fakePort();
  const { svc, run } = service({}, port);
  svc.stop();
  await assert.rejects(run('TextEdit'), refusedWith('computer_stopped', 409));
  assert.equal(port.calls.filter((c) => c.cmd === 'resolve_app').length, 0);
});

/** The desktop without the helper: the resolve script answers, `open` is run by the desktop itself. */
function fallbackExec(resolved: unknown, windows: unknown[] = [], fail = false) {
  return async (command: SystemCommand) => {
    const script = command.args[3] ?? '';
    if (command.file === 'osascript' && script.includes('fullPathForApplication')) return { stdout: JSON.stringify(resolved) };
    if (command.file === 'osascript' && script.includes('frontmostApplication') && !script.includes('CGWindowList')) return { stdout: JSON.stringify(FRONT) };
    if (command.file === 'osascript' && script.includes('kCGWindowListOptionOnScreenOnly')) return { stdout: JSON.stringify(windows) };
    if (command.file === 'open' && fail) throw Object.assign(new Error('open failed'), { code: 1 });
    return { stdout: 'true' };
  };
}

test('without the helper: the script resolves, then the desktop runs open -b, and the first window is found', async () => {
  const absent = fakePort({ status: null, a11y_probe: null, foreground: null, list_windows: null, resolve_app: null, open_app: null });
  const windows = [{ id: '900:3', title: 'Untitled', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: true, pid: 900 }];
  const resolved = { found: true, name: 'TextEdit', bundleId: 'com.apple.TextEdit', exe: 'TextEdit', path: '/System/Applications/TextEdit.app', running: false };
  const { run, commands } = service({ exec: fallbackExec(resolved, windows) }, absent);
  assert.deepEqual(await run('TextEdit'), { name: 'TextEdit', bundleId: 'com.apple.TextEdit', launched: true, windowId: '900:3', pid: 900 });
  const resolveScript = commands.find((c) => c.args[3]?.includes('fullPathForApplication'))!;
  assert.equal(resolveScript.args.at(-1), JSON.stringify('TextEdit'), 'the argument travels as JSON, never spliced into the script');
  assert.deepEqual(commands.filter((c) => c.file === 'open'), [{ file: 'open', args: ['-b', 'com.apple.TextEdit'] }]);
});

test('without the helper: a bundle with no identifier opens by its absolute path; refusals run nothing', async () => {
  const resolved = { found: true, name: 'Tool', bundleId: '', exe: 'tool', path: '/Applications/Tool.app', running: true, pid: 44 };
  const { run, commands } = service({ exec: fallbackExec(resolved) }, null);
  assert.deepEqual(await run('Tool', ['Tool']), { name: 'Tool', bundleId: '', launched: false, pid: 44 });
  assert.deepEqual(commands.filter((c) => c.file === 'open'), [{ file: 'open', args: ['-a', '/Applications/Tool.app'] }]);

  const refused = service({ exec: fallbackExec(resolved) }, null);
  await assert.rejects(refused.run('Tool', ['Other']), refusedWith('computer_app_not_allowed', 403));
  assert.deepEqual(refused.commands.filter((c) => c.file === 'open'), [], 'a refused application is never opened');

  const missing = service({ exec: fallbackExec({ found: false }) }, null);
  await assert.rejects(missing.run('Nope'), refusedWith('app_not_found', 404));

  const failing = service({ exec: fallbackExec({ ...resolved, bundleId: 'org.example.tool' }, [], true) }, null);
  await assert.rejects(failing.run('Tool', ['Tool']), refusedWith('app_launch_failed', 502, /could not be started \(code 1\)/));
});

test('Windows and Linux answer open_app_unsupported and run nothing', async () => {
  for (const platform of ['win32', 'linux'] as const) {
    const { run, commands } = service({
      platform, env: { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' }, a11y: createFakeA11yBackend({}, 'unsupported'),
      exec: async (command) => ({ stdout: command.args[0] === 'version' ? 'xdotool 3' : '' }),
    }, null);
    await assert.rejects(run('notepad', ['notepad']), refusedWith('open_app_unsupported', 501, platform === 'win32' ? /not available on Windows yet \(Cua Driver is not running/ : /not available on Linux yet \(Cua Driver is not running/), platform);
    assert.ok(!commands.some((c) => c.file === 'open' || c.file === 'powershell.exe' || c.file === 'gtk-launch' || c.file === 'xdg-open'), platform);
  }
});

test('isTimonApp: the app, its helpers, its processes and its name', () => {
  assert.equal(isTimonApp({ name: 'Timon', bundle: 'com.timon.desktop' }, undefined, []), true);
  assert.equal(isTimonApp({ name: 'X', bundle: 'COM.TIMON.DESKTOP.computer-use' }, undefined, []), true);
  assert.equal(isTimonApp({ name: 'Electron', bundle: 'com.github.Electron' }, undefined, [], 'com.github.Electron'), true, 'a development build');
  assert.equal(isTimonApp({ name: 'Other' }, 42, [42]), true);
  assert.equal(isTimonApp({ name: 'Timon Beta' }, undefined, []), true);
  assert.equal(isTimonApp({ name: 'Timonerie' }, undefined, []), false);
  assert.equal(isTimonApp({ name: 'TextEdit', bundle: 'com.apple.TextEdit' }, 5, [42], 'com.timon.desktop'), false);
  assert.equal(isTimonApp({ name: 'Mail', bundle: 'com.timon.desktopish' }, undefined, []), false);
});
