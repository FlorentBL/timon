// open_app: an agent launches or brings forward an application, judged on the application its argument
// resolves to. Every effect is simulated: no real application is ever started here.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ComputerUseService, type ComputerUseDeps } from './computer-use-service.js';
import { ComputerCommandError, parseComputerCommand, type AllAppsScope, type AllowedApp } from './computer-use-protocol.js';
import { isTimonApp } from './computer-use-timon-page.js';
import { createFakeA11yBackend } from './computer-use-a11y-fake.js';
import type { SystemCommand } from './computer-use-input.js';
import { CuaError } from './computer-use-cua.js';
import type { CuaPort } from './computer-use-cua-engine.js';

const display = { width: 1440, height: 900, scaleFactor: 2 };
const FRONT = { bundle: 'com.apple.finder', name: 'Finder', exe: 'Finder', title: '', pid: 600 };

/** The applications the simulated machine has, by every spelling the resolve script accepts. */
const INSTALLED: Record<string, { name: string; bundleId: string; exe: string; pid?: number }> = {
  textedit: { name: 'TextEdit', bundleId: 'com.apple.TextEdit', exe: 'TextEdit' },
  'com.apple.textedit': { name: 'TextEdit', bundleId: 'com.apple.TextEdit', exe: 'TextEdit' },
  '/system/applications/textedit.app': { name: 'TextEdit', bundleId: 'com.apple.TextEdit', exe: 'TextEdit' },
  mail: { name: 'Mail', bundleId: 'com.apple.mail', exe: 'Mail' },
  terminal: { name: 'Terminal', bundleId: 'com.apple.Terminal', exe: 'Terminal' },
  notes: { name: 'Notes', bundleId: 'com.apple.Notes', exe: 'Notes' },
  timon: { name: 'Timon', bundleId: 'com.timon.desktop', exe: 'Timon' },
  'renamed timon': { name: 'Something', bundleId: 'org.example.something', exe: 'Something', pid: 111 },
};

/** What the resolve script answers for `spec`, as the simulated machine knows it. */
function resolved(spec: string): unknown {
  const wanted = spec.toLowerCase();
  const found = INSTALLED[wanted] ?? Object.values(INSTALLED).find((app) => app.bundleId.toLowerCase() === wanted);
  if (!found) return { found: false };
  return { found: true, name: found.name, bundleId: found.bundleId, exe: found.exe, path: `/Applications/${found.name}.app`, running: found.pid !== undefined, ...(found.pid ? { pid: found.pid } : {}) };
}

/** The scripts the desktop runs: the resolve script answers from `resolver`, `open` is run by the desktop itself. */
function scripted(resolver: (spec: string) => unknown, windows: unknown[] = [], openFails: { code: number } | null = null) {
  return async (command: SystemCommand) => {
    const script = command.args[3] ?? '';
    if (command.file === 'osascript' && script.includes('fullPathForApplication')) return { stdout: JSON.stringify(resolver(JSON.parse(command.args.at(-1) ?? '""') as string)) };
    if (command.file === 'osascript' && script.includes('const win = axGet($.AXUIElementCreateApplication(pid)')) return { stdout: JSON.stringify(FRONT) };
    if (command.file === 'osascript' && script.includes('kCGWindowListOptionOnScreenOnly')) return { stdout: JSON.stringify(windows) };
    if (command.file === 'open' && openFails) throw Object.assign(new Error('open failed'), { code: openFails.code });
    return { stdout: 'true' };
  };
}

function service(overrides: Partial<ComputerUseDeps> = {}) {
  const commands: SystemCommand[] = [];
  const inner = overrides.exec ?? scripted(resolved);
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
    ...overrides,
    exec: async (command) => { commands.push(command); return inner(command); },
  });
  const run = (app: unknown, allowed: readonly (string | AllowedApp)[] = ['TextEdit'], everything: AllAppsScope | null = null, actor: 'agent' | 'human' = 'agent') =>
    svc.handle(actor, parseComputerCommand('open_app', { app }), allowed, 'foreground', everything);
  return { svc, run, commands };
}

const opened = (commands: SystemCommand[]) => commands.filter((c) => c.file === 'open');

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

test('the script resolves the application, judged before the desktop runs open -b, and its first window is found', async () => {
  const windows = [{ id: '900:3', title: 'Untitled', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: true, pid: 900 }];
  const { run, commands } = service({ exec: scripted(resolved, windows) });
  assert.deepEqual(await run('textedit'), { name: 'TextEdit', bundleId: 'com.apple.TextEdit', launched: true, windowId: '900:3', pid: 900 });
  const resolveScript = commands.find((c) => c.args[3]?.includes('fullPathForApplication'))!;
  assert.equal(resolveScript.args.at(-1), JSON.stringify('textedit'), 'the argument travels as JSON, never spliced into the script');
  assert.deepEqual(opened(commands), [{ file: 'open', args: ['-b', 'com.apple.TextEdit'] }]);
  // A list entry may name it by bundle id, and a path resolves to the same application.
  assert.equal((await run('/System/Applications/TextEdit.app', ['com.apple.TextEdit']) as { name: string }).name, 'TextEdit');
});

test('the same refusals as focus_window, before anything is opened', async () => {
  const { run, commands } = service();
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
  // Timon itself, whatever the list says: by bundle id, by a process it owns.
  await assert.rejects(run('Timon', ['Timon']), refusedWith('computer_timon_page', 403, /Timon itself/));
  await assert.rejects(run('renamed timon', ['Something']), refusedWith('computer_timon_page', 403));
  assert.deepEqual(opened(commands), [], 'nothing was opened');
  // All applications on and not excluded: opened.
  assert.equal((await run('Mail', [], { mode: 'foreground', excluded: ['Terminal'] }) as { bundleId: string }).bundleId, 'com.apple.mail');
});

test('an unknown application is app_not_found, a failing open is app_launch_failed', async () => {
  await assert.rejects(service().run('No Such App'), refusedWith('app_not_found', 404, /No application matches "No Such App"/));
  const failing = service({ exec: scripted(resolved, [], { code: 256 }) });
  await assert.rejects(failing.run('TextEdit'), refusedWith('app_launch_failed', 502, /TextEdit could not be started \(code 256\)/));
  // An already running application is only brought forward.
  const running = service({ exec: scripted(() => ({ found: true, name: 'TextEdit', bundleId: 'com.apple.TextEdit', exe: 'TextEdit', path: '/Applications/TextEdit.app', running: true, pid: 5 })) });
  assert.deepEqual(await running.run('TextEdit'), { name: 'TextEdit', bundleId: 'com.apple.TextEdit', launched: false, pid: 5 });
});

test('a stopped computer use refuses open_app like any agent action', async () => {
  const { svc, run, commands } = service();
  svc.stop();
  await assert.rejects(run('TextEdit'), refusedWith('computer_stopped', 409));
  assert.deepEqual(commands.filter((c) => c.args[3]?.includes('fullPathForApplication')), []);
});

test('a bundle with no identifier opens by its absolute path; refusals run nothing', async () => {
  const tool = { found: true, name: 'Tool', bundleId: '', exe: 'tool', path: '/Applications/Tool.app', running: true, pid: 44 };
  const { run, commands } = service({ exec: scripted(() => tool) });
  assert.deepEqual(await run('Tool', ['Tool']), { name: 'Tool', bundleId: '', launched: false, pid: 44 });
  assert.deepEqual(opened(commands), [{ file: 'open', args: ['-a', '/Applications/Tool.app'] }]);

  const refused = service({ exec: scripted(() => tool) });
  await assert.rejects(refused.run('Tool', ['Other']), refusedWith('computer_app_not_allowed', 403));
  assert.deepEqual(opened(refused.commands), [], 'a refused application is never opened');

  const missing = service({ exec: scripted(() => ({ found: false })) });
  await assert.rejects(missing.run('Nope'), refusedWith('app_not_found', 404));

  const failing = service({ exec: scripted(() => ({ ...tool, bundleId: 'org.example.tool' }), [], { code: 1 }) });
  await assert.rejects(failing.run('Tool', ['Tool']), refusedWith('app_launch_failed', 502, /could not be started \(code 1\)/));
});

// On Windows the Start menu is read (a read, not a launch); a machine that answers nothing starts nothing.
test('Windows without Cua and Linux answer open_app_unsupported and launch nothing', async () => {
  for (const platform of ['win32', 'linux'] as const) {
    const { run, commands } = service({
      platform, env: { DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' }, a11y: createFakeA11yBackend({}, 'unsupported'),
      exec: async (command) => ({ stdout: command.args[0] === 'version' ? 'xdotool 3' : '' }),
    });
    await assert.rejects(run('notepad', ['notepad']), refusedWith('open_app_unsupported', 501, platform === 'win32' ? /not available on Windows yet \(Cua Driver is not running/ : /not available on Linux yet \(Cua Driver is not running/), platform);
    assert.ok(!commands.some((c) => c.file === 'open' || c.file === 'explorer.exe' || c.file === 'gtk-launch' || c.file === 'xdg-open' || (platform === 'linux' && c.file === 'powershell.exe')), platform);
  }
});

/** A Cua port whose preparation fails with `error`, as the real client does on that machine. */
const brokenCua = (error: CuaError): CuaPort => ({ ready: async () => { throw error; }, session: () => { throw new Error('never reached'); } });

/** Windows, the usual path having no launcher: open_app must say why Cua could not take it. */
async function windowsRefusal(error: CuaError): Promise<ComputerCommandError> {
  const { run } = service({
    platform: 'win32', env: {}, a11y: createFakeA11yBackend({}, 'unsupported'), cua: brokenCua(error),
    exec: async () => ({ stdout: '' }),
  });
  try { await run('mspaint.exe', ['mspaint.exe']); } catch (e) { if (e instanceof ComputerCommandError) return e; throw e; }
  throw new Error('open_app was not refused');
}

test('open_app names a missing Cua Driver and the folders searched, and points at the setup card', async () => {
  const searched = ['C:\\Users\\a\\AppData\\Local\\Programs\\Cua\\cua-driver\\bin\\cua-driver.exe', 'C:\\Users\\a\\AppData\\Local\\Programs\\trycua\\cua-driver-rs\\bin\\cua-driver.exe'];
  const e = await windowsRefusal(new CuaError('absent', 'Cua Driver is not installed (no cua-driver binary found).', { searched }));
  assert.equal(e.code, 'open_app_unsupported');
  assert.equal(e.statusCode, 501);
  assert.match(e.message, /not installed: no cua-driver program was found/);
  for (const path of searched) assert.ok(e.message.includes(path), path);
  assert.match(e.message, /"Install Cua Driver" on the Computer use setup card/);
  assert.match(e.message, /TIMON_CUA_DRIVER/);
  assert.doesNotMatch(e.message, /not running/, 'a binary that was never found is not a daemon that stopped');
});

test('open_app names a Cua Driver too old, with the update gesture', async () => {
  const e = await windowsRefusal(new CuaError('version', 'Cua Driver 0.70.0 is older than the required 0.73.7.'));
  assert.equal(e.code, 'open_app_unsupported');
  assert.match(e.message, /0\.70\.0 is older than the required 0\.73\.7/);
  assert.match(e.message, /"Update Cua Driver"/);
  assert.doesNotMatch(e.message, /not running/);
});

test('open_app names a Cua daemon that does not start, with cua-driver doctor', async () => {
  const e = await windowsRefusal(new CuaError('daemon_lost', 'Cua Driver daemon did not start.', { hint: 'Run `cua-driver doctor`.' }));
  assert.equal(e.code, 'open_app_unsupported');
  assert.match(e.message, /installed, but its background process does not start/);
  assert.match(e.message, /Cua Driver daemon did not start/);
  assert.match(e.message, /cua-driver doctor/);
});

test('a free-pointer application refused for want of Cua says why Cua is down, not "not running"', async () => {
  const { run, commands } = service({ cua: brokenCua(new CuaError('daemon_lost', 'Cua Driver daemon did not start.')) });
  await assert.rejects(run('TextEdit', [{ app: 'TextEdit', mode: 'virtual' }]), (e: ComputerCommandError) => {
    assert.equal(e.code, 'computer_virtual_input_unsupported');
    assert.match(e.message, /but Cua Driver cannot be used/);
    assert.match(e.message, /background process does not start.*cua-driver doctor/);
    return true;
  });
  assert.deepEqual(opened(commands), [], 'nothing is opened with the real pointer instead');
  const plain = service();
  await assert.rejects(plain.run('TextEdit', [{ app: 'TextEdit', mode: 'virtual' }]), refusedWith('computer_virtual_input_unsupported', 422, /but Cua Driver is not running/));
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

// ── Windows, without Cua Driver: a Store application is started by Explorer through its activation id ──

const START_APPS = JSON.stringify([
  { n: 'Paint', i: 'Microsoft.Paint_8wekyb3d8bbwe!App' },
  { n: 'Calculator', i: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App' },
  { n: 'Notepad', i: 'C:\\Windows\\System32\\notepad.exe' },
]);

/** A Windows machine: the Start menu, the package manifests, the window list, and Explorer. */
function windowsMachine(options: { startApps?: string; windows?: unknown[]; explorerCode?: number } = {}) {
  let started = false;
  return async (command: SystemCommand) => {
    if (command.file === 'explorer.exe') {
      started = true;
      if (options.explorerCode !== undefined) throw Object.assign(new Error('explorer'), { code: options.explorerCode });
      return { stdout: '' };
    }
    if (command.env?.TIMON_CU_APPX !== undefined) {
      return { stdout: JSON.stringify([{ f: 'Microsoft.Paint_8wekyb3d8bbwe', a: 'App', e: 'mspaint.exe' }, { f: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe', a: 'App', e: 'CalculatorApp.exe' }]) };
    }
    // The window of the application exists once Explorer has started it, not before.
    if (command.env?.TIMON_CU_QUERY !== undefined) return { stdout: JSON.stringify(started && command.env.TIMON_CU_QUERY.includes('"windows"') ? options.windows ?? [] : []) };
    return { stdout: options.startApps ?? START_APPS };
  };
}

const windowsService = (options: Parameters<typeof windowsMachine>[0] = {}) => service({
  platform: 'win32', env: {}, a11y: createFakeA11yBackend({}, 'unsupported'), cua: brokenCua(new CuaError('absent', 'Cua Driver is not installed.')), exec: windowsMachine(options),
});
const launches = (commands: SystemCommand[]) => commands.filter((c) => c.file === 'explorer.exe');

test('Windows: a Store application is resolved from the Start menu and started by its AUMID through Explorer', async () => {
  const windows = [{ id: '77', title: 'Calculator', app: 'CalculatorApp.exe', exe: 'CalculatorApp.exe', focused: true, pid: 4242 }];
  const { run, commands } = windowsService({ windows });
  assert.deepEqual(await run('calculator', ['Calculator']), { name: 'Calculator', bundleId: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe', launched: true, windowId: '77', pid: 4242 });
  assert.deepEqual(launches(commands), [{ file: 'explorer.exe', args: ['shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'] }]);
  // Its package family and its process name designate the same application, and the process name is judged too.
  assert.equal((await run('Microsoft.Paint_8wekyb3d8bbwe', ['mspaint.exe']) as { name: string }).name, 'Paint');
  assert.deepEqual(launches(commands).at(-1), { file: 'explorer.exe', args: ['shell:AppsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App'] });
});

test('Windows: the same refusals as elsewhere, before Explorer is run', async () => {
  const { run, commands } = windowsService();
  await assert.rejects(run('Paint', ['Calculator']), refusedWith('computer_app_not_allowed', 403, /That application is Paint \(Microsoft\.Paint_8wekyb3d8bbwe, mspaint\.exe\)/));
  await assert.rejects(run('Paint', [], { mode: 'foreground', excluded: ['mspaint.exe'] }), refusedWith('computer_app_excluded', 403));
  await assert.rejects(run('Nope', ['Paint']), refusedWith('app_not_found', 404, /No application matches "Nope"/));
  assert.deepEqual(launches(commands), [], 'nothing was started');
});

test('Windows: a desktop program of the Start menu is not launched this way, and a Start menu that cannot be read is not "no such application"', async () => {
  await assert.rejects(windowsService().run('Notepad', ['Notepad']), refusedWith('app_not_found', 404));
  const unreadable = windowsService({ startApps: '' });
  await assert.rejects(unreadable.run('Paint', ['Paint']), refusedWith('open_app_unsupported', 501));
  assert.deepEqual(launches(unreadable.commands), []);
});

test('Windows: Explorer exiting with 1 is its usual answer, any other failure is app_launch_failed', async () => {
  assert.equal((await windowsService({ explorerCode: 1 }).run('Paint', ['Paint']) as { name: string }).name, 'Paint');
  await assert.rejects(windowsService({ explorerCode: 5 }).run('Paint', ['Paint']), refusedWith('app_launch_failed', 502, /Paint could not be started \(code 5\)/));
});
