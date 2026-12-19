// A Windows application allowed under one identity (its process, what its window says) opens under the other
// (its Start menu name or Store package, what Cua's list_apps says), and never lends that grant to a neighbour.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ComputerUseService } from './computer-use-service.js';
import { ComputerCommandError, parseComputerCommand, type AllowedApp } from './computer-use-protocol.js';
import { createFakeA11yBackend } from './computer-use-a11y-fake.js';
import type { CuaToolResult } from './computer-use-cua.js';
import type { CuaPort, CuaSessionPort } from './computer-use-cua-engine.js';
import type { SystemCommand } from './computer-use-input.js';
import type { AllAppsScope } from './computer-use-windows.js';
import {
  appxCommand, appxTarget, desktopExe, explorerLaunchCommand, findByExe, findStartApp, listedWindowsApps, parseAppx, parseStartApps, startAppsCommand, storeFamily,
  windowsExeOf, windowsStoreExe, WINDOWS_START_APPS_SCRIPT, type AppxApp,
} from './computer-use-apps-win32.js';

// list_apps as Cua Driver 0.73.7 answers it on Windows 11 (read on the test VM, 16/12/2026).
const LIST_APPS = { apps: [
  { name: 'Timon.exe', bundle_id: null, kind: 'desktop', launch_path: null, pid: 10816, running: true },
  { name: 'Paint', bundle_id: 'Microsoft.Paint_8wekyb3d8bbwe', kind: 'uwp', launch_path: 'shell:appsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App', pid: 0, running: false },
  { name: 'Paint 3D', bundle_id: 'Microsoft.MSPaint_8wekyb3d8bbwe', kind: 'uwp', launch_path: 'shell:appsFolder\\Microsoft.MSPaint_8wekyb3d8bbwe!Microsoft.MSPaint', pid: 0, running: false },
  { name: 'Snipping Tool', bundle_id: 'Microsoft.ScreenSketch_8wekyb3d8bbwe', kind: 'uwp', launch_path: 'shell:appsFolder\\Microsoft.ScreenSketch_8wekyb3d8bbwe!App', pid: 0, running: false },
  { name: 'Studio', bundle_id: 'Contoso.Studio_abcdefghjkmnp', kind: 'uwp', launch_path: 'shell:appsFolder\\Contoso.Studio_abcdefghjkmnp!App', pid: 0, running: false },
  { name: 'Studio Recorder', bundle_id: 'Contoso.Studio_abcdefghjkmnp', kind: 'uwp', launch_path: 'shell:appsFolder\\Contoso.Studio_abcdefghjkmnp!Recorder', pid: 0, running: false },
  { name: 'Microsoft Edge', bundle_id: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', kind: 'desktop', launch_path: '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --source-shortcut-location=start-menu', pid: 0, running: false },
  { name: 'Viewer', bundle_id: 'C:\\Tools\\viewer.exe', kind: 'desktop', launch_path: 'C:\\Tools\\viewer.exe --a', pid: 0, running: false },
  { name: 'Viewer Lite', bundle_id: 'C:\\Other\\viewer.exe', kind: 'desktop', launch_path: 'C:\\Other\\viewer.exe --lite', pid: 0, running: false },
] };

// What the package manifests declare (Get-AppxPackage, then AppxManifest.xml).
const APPX: AppxApp[] = [
  { family: 'Microsoft.Paint_8wekyb3d8bbwe', id: 'App', exe: 'mspaint.exe' },
  { family: 'Microsoft.MSPaint_8wekyb3d8bbwe', id: 'Microsoft.MSPaint', exe: 'PaintStudio.View.exe' },
  { family: 'Microsoft.ScreenSketch_8wekyb3d8bbwe', id: 'App', exe: 'SnippingTool.exe' },
  { family: 'Contoso.Studio_abcdefghjkmnp', id: 'App', exe: 'studio.exe' },
  { family: 'Contoso.Studio_abcdefghjkmnp', id: 'Recorder', exe: 'recorder.exe' },
];

test('a launch path names a Store package and one of its applications; anything else names none', () => {
  assert.deepEqual(appxTarget('shell:appsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App'), { family: 'Microsoft.Paint_8wekyb3d8bbwe', id: 'App' });
  assert.equal(appxTarget('C:\\Windows\\notepad.exe'), null);
  assert.equal(appxTarget('shell:appsFolder\\Microsoft.Paint_8wekyb3d8bbwe'), null, 'no application id');
  assert.equal(appxTarget('shell:appsFolder\\Paint*_8wekyb3d8bbwe!App'), null, 'a wildcard is no family');
  assert.equal(appxTarget(undefined), null);
});

test('a desktop program is named by its executable\'s file name, only for an absolute path to an .exe', () => {
  assert.equal(desktopExe('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'), 'msedge.exe');
  assert.equal(desktopExe('Microsoft.Paint_8wekyb3d8bbwe'), null);
  assert.equal(desktopExe('C:\\Tools\\run.bat'), null);
  assert.equal(desktopExe('viewer.exe'), null, 'a relative name proves nothing');
});

test('the manifest of the launched application gives the process, never a sibling application of the same package', () => {
  const apps = listedWindowsApps(LIST_APPS);
  const byName = (name: string) => apps.find((app) => app.name === name)!;
  assert.equal(windowsExeOf(byName('Paint'), APPX), 'mspaint.exe');
  assert.equal(windowsExeOf(byName('Studio Recorder'), APPX), 'recorder.exe');
  assert.equal(windowsExeOf(byName('Studio'), APPX), 'studio.exe');
  assert.equal(windowsExeOf(byName('Paint'), []), null, 'an unread manifest names no process');
  assert.equal(windowsExeOf(byName('Microsoft Edge'), []), 'msedge.exe');
});

test('a process name finds its application, exactly; one process behind two launch targets is ambiguous', () => {
  const apps = listedWindowsApps(LIST_APPS);
  assert.deepEqual(findByExe(apps, 'mspaint.exe', APPX).map((hit) => hit.app.name), ['Paint']);
  assert.deepEqual(findByExe(apps, 'MSPAINT', APPX).map((hit) => hit.app.name), ['Paint'], 'case and .exe do not matter');
  assert.deepEqual(findByExe(apps, 'paint.exe', APPX), [], 'never a part of a name');
  assert.deepEqual(findByExe(apps, 'viewer.exe', APPX).map((hit) => hit.app.name), ['Viewer', 'Viewer Lite']);
  assert.deepEqual(findByExe(apps, 'C:\\Tools\\viewer.exe', APPX), [], 'a path is not a process name');
});

test('the manifest reader receives validated families in its environment, never in its text', () => {
  const command = appxCommand(['Microsoft.Paint_8wekyb3d8bbwe', "x'; Remove-Item C:\\ #_8wekyb3d8bbwe", 'Microsoft.Paint_8wekyb3d8bbwe']);
  assert.equal(command.file, 'powershell.exe');
  assert.deepEqual(command.env, { TIMON_CU_APPX: 'Microsoft.Paint_8wekyb3d8bbwe' });
  assert.equal(appxCommand([]).env?.TIMON_CU_APPX, '', 'empty: every package');
  assert.deepEqual(parseAppx('[{"f":"Microsoft.Paint_8wekyb3d8bbwe","a":"App","e":"mspaint.exe"},{"f":"bad","a":"App","e":"x.exe"},{"f":"Microsoft.Paint_8wekyb3d8bbwe","a":"App","e":"..\\\\x.exe"}]'),
    [{ family: 'Microsoft.Paint_8wekyb3d8bbwe', id: 'App', exe: 'mspaint.exe' }]);
  assert.deepEqual(parseAppx('{"f":"Microsoft.Paint_8wekyb3d8bbwe","a":"App","e":"mspaint.exe"}'), [{ family: 'Microsoft.Paint_8wekyb3d8bbwe', id: 'App', exe: 'mspaint.exe' }], 'one object alone');
  assert.deepEqual(parseAppx('not json'), []);
});

// ── Through the service, on Windows with Cua Driver ───────────────────────────

const ok = (data: Record<string, unknown> = {}): CuaToolResult => ({ data, text: '', images: [] });

function setup(allowed: readonly AllowedApp[], options: { appx?: AppxApp[] | Error; everything?: AllAppsScope } = {}) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const executed: SystemCommand[] = [];
  const session: CuaSessionPort = {
    async call(tool, args = {}) {
      calls.push({ tool, args });
      if (tool === 'list_apps') return ok(LIST_APPS);
      if (tool === 'list_windows') return ok({ windows: [] });
      if (tool === 'check_permissions') return ok({ accessibility: true, screen_recording: true });
      if (tool === 'launch_app') return ok({ pid: 777, windows: [{ window_id: 55, pid: 777, app_name: 'mspaint.exe', title: 'Untitled - Paint', bounds: { x: 0, y: 0, width: 800, height: 600 }, is_on_screen: true, layer: 0, z_index: 1 }] });
      return ok();
    },
    async end() { /* nothing to clean */ },
  };
  const cua: CuaPort = { ready: async () => 'cua-driver', session: () => session };
  const appx = options.appx ?? APPX;
  const svc = new ComputerUseService({
    platform: 'win32', env: {},
    display: () => ({ width: 1920, height: 1080, scaleFactor: 1 }),
    cursor: () => ({ x: 0, y: 0 }),
    capture: async () => Buffer.from([0xff, 0xd8]),
    screenPermission: () => 'granted',
    sleep: async () => undefined,
    activeMs: 30,
    a11y: createFakeA11yBackend({}),
    ownPids: () => [10816],
    cua,
    exec: async (command) => {
      executed.push(command);
      if (command.env?.TIMON_CU_APPX === undefined) return { stdout: 'true' };
      if (appx instanceof Error) throw appx;
      const families = command.env.TIMON_CU_APPX.split(',').filter(Boolean);
      const rows = appx.filter((row) => !families.length || families.includes(row.family));
      return { stdout: JSON.stringify(rows.map((row) => ({ f: row.family, a: row.id, e: row.exe }))) };
    },
  });
  const run = (app: string) => svc.handle('agent', parseComputerCommand('open_app', { app }), allowed, 'foreground', options.everything ?? null, 'coder');
  return { run, launches: () => calls.filter((c) => c.tool === 'launch_app').map((c) => c.args), executed };
}

const PAINT_BY_PROCESS: AllowedApp[] = [{ app: 'mspaint.exe', mode: 'foreground' }];
const refusedNotAllowed = (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_app_not_allowed';

test('Windows: Paint allowed as mspaint.exe opens as Paint and as mspaint.exe, launched by its package', async () => {
  const { run, launches } = setup(PAINT_BY_PROCESS);
  for (const app of ['Paint', 'mspaint.exe', 'mspaint', 'Microsoft.Paint_8wekyb3d8bbwe']) {
    const opened = await run(app) as { windowId?: string; bundleId: string };
    assert.equal(opened.windowId, '55', app);
    assert.equal(opened.bundleId, 'Microsoft.Paint_8wekyb3d8bbwe', app);
  }
  assert.deepEqual(launches(), Array(4).fill({ aumid: 'Microsoft.Paint_8wekyb3d8bbwe!App' }));
});

test('Windows: Paint allowed by its Start menu name or its package opens as mspaint.exe', async () => {
  for (const allowed of ['Paint', 'Microsoft.Paint_8wekyb3d8bbwe']) {
    const { run, launches } = setup([{ app: allowed, mode: 'foreground' }]);
    await run('mspaint.exe');
    assert.deepEqual(launches(), [{ aumid: 'Microsoft.Paint_8wekyb3d8bbwe!App' }], allowed);
  }
});

test('Windows: allowing mspaint.exe opens no neighbour: Paint 3D, Snipping Tool, nor another application of a package stay refused', async () => {
  const { run, launches } = setup(PAINT_BY_PROCESS);
  for (const app of ['Paint 3D', 'PaintStudio.View.exe', 'Snipping Tool', 'SnippingTool.exe', 'Microsoft.MSPaint_8wekyb3d8bbwe']) {
    await assert.rejects(run(app), refusedNotAllowed, app);
  }
  const studio = setup([{ app: 'studio.exe', mode: 'foreground' }]);
  await studio.run('Studio');
  await assert.rejects(studio.run('Studio Recorder'), refusedNotAllowed, 'the same package, another application');
  await assert.rejects(studio.run('recorder.exe'), refusedNotAllowed);
  assert.deepEqual(launches(), [], 'nothing was launched');
});

test('Windows: a manifest that cannot be read lends nothing; the refusal names the process when it is known', async () => {
  const { run, launches } = setup(PAINT_BY_PROCESS, { appx: new Error('Get-AppxPackage failed') });
  await assert.rejects(run('Paint'), refusedNotAllowed);
  await assert.rejects(run('mspaint.exe'), (e: unknown) => e instanceof ComputerCommandError && e.code === 'app_not_found');
  assert.deepEqual(launches(), []);
  const named = setup([{ app: 'Notepad', mode: 'foreground' }]);
  await assert.rejects(named.run('Paint'), (e: unknown) => e instanceof ComputerCommandError && /Paint \(Microsoft\.Paint_8wekyb3d8bbwe, mspaint\.exe\)/.test(e.message));
});

test('Windows: an exclusion naming the process holds when the application is opened by its Start menu name', async () => {
  const { run, launches } = setup([], { everything: { mode: 'foreground', excluded: ['mspaint.exe'] } });
  await assert.rejects(run('Paint'), (e: unknown) => e instanceof ComputerCommandError && e.code === 'computer_app_excluded');
  await run('Snipping Tool');
  assert.deepEqual(launches(), [{ aumid: 'Microsoft.ScreenSketch_8wekyb3d8bbwe!App' }]);
});

test('Windows: one process behind two applications is refused, not picked; an unknown name gets a Windows hint', async () => {
  const { run, launches } = setup([{ app: 'viewer.exe', mode: 'foreground' }]);
  await assert.rejects(run('viewer.exe'), (e: unknown) => e instanceof ComputerCommandError && e.code === 'app_not_found' && /Viewer, Viewer Lite/.test(e.message));
  await assert.rejects(run('Nope'), (e: unknown) => e instanceof ComputerCommandError && e.code === 'app_not_found'
    && /Start menu/.test(e.message) && /mspaint\.exe/.test(e.message) && !/Dock|\.app\b/.test(e.message));
  assert.deepEqual(launches(), []);
});

test('Windows: a desktop program allowed by its executable opens by its Start menu name', async () => {
  const { run, launches } = setup([{ app: 'msedge.exe', mode: 'foreground' }]);
  await run('Microsoft Edge');
  await run('msedge.exe');
  assert.deepEqual(launches(), Array(2).fill({ bundle_id: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' }));
});

const START_APPS = [
  { name: 'Paint', aumid: 'Microsoft.Paint_8wekyb3d8bbwe!App' },
  { name: 'Paint 3D', aumid: 'Microsoft.MSPaint_8wekyb3d8bbwe!Microsoft.MSPaint' },
  { name: 'Studio', aumid: 'Contoso.Studio_abcdefghjkmnp!App' },
  { name: 'Studio Recorder', aumid: 'Contoso.Studio_abcdefghjkmnp!Recorder' },
  { name: 'Clock', aumid: 'Contoso.Clock_abcdefghjkmnp!App' },
  { name: 'Alarm', aumid: 'Contoso.Clock_abcdefghjkmnp!App' },
];

test('Get-StartApps output: Store ids are kept, desktop programs and malformed entries are dropped, unreadable output is null', () => {
  const out = JSON.stringify([{ n: 'Paint', i: 'Microsoft.Paint_8wekyb3d8bbwe!App' }, { n: 'Notepad', i: 'C:\\Windows\\notepad.exe' }, { n: '', i: 'Contoso.Studio_abcdefghjkmnp!App' }, { n: 'X', i: 'Evil!..\\..\\x' }, 5]);
  assert.deepEqual(parseStartApps(out), [{ name: 'Paint', aumid: 'Microsoft.Paint_8wekyb3d8bbwe!App' }]);
  assert.deepEqual(parseStartApps(JSON.stringify({ n: 'Paint', i: 'Microsoft.Paint_8wekyb3d8bbwe!App' })), [{ name: 'Paint', aumid: 'Microsoft.Paint_8wekyb3d8bbwe!App' }], 'a one-entry list comes out as an object');
  assert.deepEqual(parseStartApps('[]'), []);
  for (const bad of ['', 'Get-StartApps : not recognized', 'null']) assert.equal(parseStartApps(bad), null, bad);
});

test('the Start menu is read by a fixed script that takes no argument', () => {
  const command = startAppsCommand();
  assert.equal(command.file, 'powershell.exe');
  const encoded = command.args[command.args.indexOf('-EncodedCommand') + 1]!;
  assert.equal(Buffer.from(encoded, 'base64').toString('utf16le'), WINDOWS_START_APPS_SCRIPT);
  assert.match(WINDOWS_START_APPS_SCRIPT, /Get-StartApps/);
});

test('a Store application is found by name, id or package family; an ambiguous spelling is refused, not picked', () => {
  const app = (spec: string) => findStartApp(START_APPS, spec);
  assert.deepEqual(app(' paint '), { app: START_APPS[0] });
  assert.deepEqual(app('Microsoft.Paint_8wekyb3d8bbwe!App'), { app: START_APPS[0] });
  assert.deepEqual(app('shell:AppsFolder\\Microsoft.Paint_8wekyb3d8bbwe!App'), { app: START_APPS[0] });
  assert.deepEqual(app('microsoft.paint_8wekyb3d8bbwe'), { app: START_APPS[0] }, 'a package with one application');
  assert.deepEqual(app('Contoso.Studio_abcdefghjkmnp'), { ambiguous: ['Studio', 'Studio Recorder'] }, 'a package with two');
  assert.deepEqual(app('Contoso.Clock_abcdefghjkmnp'), { app: START_APPS[4] }, 'two entries, one application');
  assert.equal(app('Pain'), null);
  assert.equal(app('Pai*'), null, 'no wildcard');
  assert.equal(app('  '), null);
});

test('Explorer is given the activation id, and only a Store id', () => {
  assert.deepEqual(explorerLaunchCommand('Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'), { file: 'explorer.exe', args: ['shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'] });
  for (const bad of ['Microsoft.Paint_8wekyb3d8bbwe', 'C:\\Windows\\notepad.exe', '-evil!x', 'a_b!c d', 'Microsoft.Paint_8wekyb3d8bbwe!App & calc']) assert.equal(explorerLaunchCommand(bad), null, bad);
});

test('the process of a Store application comes from its manifest, for the exact application id', () => {
  assert.equal(windowsStoreExe('Microsoft.Paint_8wekyb3d8bbwe!App', APPX), 'mspaint.exe');
  assert.equal(windowsStoreExe('Contoso.Studio_abcdefghjkmnp!Recorder', APPX), 'recorder.exe');
  assert.equal(windowsStoreExe('Contoso.Studio_abcdefghjkmnp!Other', APPX), null);
  assert.equal(storeFamily('Microsoft.Paint_8wekyb3d8bbwe!App'), 'Microsoft.Paint_8wekyb3d8bbwe');
  assert.equal(storeFamily('nope'), null);
});
