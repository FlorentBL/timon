/**
 * The installation of a verified package, per OS: which command, through sudo
 * or not, what a person runs when nobody can type the password, and the
 * formats that stay manual.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NSIS_SILENT_ARGS, cliLauncherIn, defaultPackageRoot, installPackage, installedPackageVersion,
  packageFormatOf, packageInstallPlan, packageRootOf, shellQuote,
  type InstallDeps, type PackageInstallPlan, type SystemCommand,
} from './system-package.js';

const DEB = '/home/ann smith/.timon/updates/0.1.16/timon_0.1.16_amd64.deb';
const PKG = '/Users/ann/.timon/updates/0.1.16/Timon-0.1.16-arm64.pkg';
const all = (): boolean => true;
const only = (...present: string[]) => (path: string): boolean => present.includes(path);

test('Linux deb as an ordinary user: sudo with a prompt in a terminal, sudo -n for the daemon', () => {
  const terminal = packageInstallPlan({ platform: 'linux', format: 'deb', file: DEB, isRoot: false, interactive: true, exists: all });
  assert.deepEqual(terminal, {
    kind: 'run', elevated: true,
    command: { file: '/usr/bin/sudo', args: ['/usr/bin/apt-get', 'install', '-y', DEB] },
    display: `sudo apt-get install -y '${DEB}'`,
  });
  const daemon = packageInstallPlan({ platform: 'linux', format: 'deb', file: DEB, isRoot: false, interactive: false, exists: all });
  assert.equal(daemon.kind, 'run');
  assert.deepEqual((daemon as { command: SystemCommand }).command.args.slice(0, 2), ['-n', '/usr/bin/apt-get']);
});

test('Linux deb as root: no sudo; without apt, dpkg; without either, manual', () => {
  const root = packageInstallPlan({ platform: 'linux', format: 'deb', file: DEB, isRoot: true, interactive: false, exists: all });
  assert.deepEqual((root as { command: SystemCommand }).command, { file: '/usr/bin/apt-get', args: ['install', '-y', DEB] });
  const dpkg = packageInstallPlan({ platform: 'linux', format: 'deb', file: DEB, isRoot: false, interactive: true, exists: only('/usr/bin/dpkg', '/usr/bin/sudo') });
  assert.deepEqual((dpkg as { command: SystemCommand }).command.args, ['/usr/bin/dpkg', '-i', DEB]);
  assert.equal(packageInstallPlan({ platform: 'linux', format: 'deb', file: DEB, isRoot: false, interactive: true, exists: only() }).kind, 'manual');
  const noSudo = packageInstallPlan({ platform: 'linux', format: 'deb', file: DEB, isRoot: false, interactive: true, exists: only('/usr/bin/apt-get') });
  assert.equal(noSudo.kind, 'manual');
  assert.match((noSudo as { display: string }).display, /^sudo apt-get install -y/);
});

test('macOS pkg: installer -target / through sudo; a dmg is manual', () => {
  const plan = packageInstallPlan({ platform: 'darwin', format: 'pkg', file: PKG, isRoot: false, interactive: true, exists: all });
  assert.deepEqual((plan as { command: SystemCommand }).command, { file: '/usr/bin/sudo', args: ['/usr/sbin/installer', '-pkg', PKG, '-target', '/'] });
  assert.equal((plan as { display: string }).display, `sudo installer -pkg ${PKG} -target /`);
  assert.equal(packageInstallPlan({ platform: 'darwin', format: 'dmg', file: PKG, isRoot: false, interactive: true, exists: all }).kind, 'manual');
});

test('Windows: the silent NSIS installer, started detached with the desktop flags', () => {
  const file = 'C:\\Users\\Ann Smith\\.timon\\updates\\0.1.16\\Timon.Setup.0.1.16.exe';
  const plan = packageInstallPlan({ platform: 'win32', format: 'nsis', file, isRoot: false, interactive: true });
  assert.deepEqual(plan, {
    kind: 'detached', command: { file, args: ['/S', '--updated', '--timon-app-update'] },
    display: `"${file}" /S --updated --timon-app-update`,
  });
  assert.deepEqual([...NSIS_SILENT_ARGS], ['/S', '--updated', '--timon-app-update']);
});

test('an AppImage is replaced by hand', () => {
  const plan = packageInstallPlan({ platform: 'linux', format: 'appimage', file: '/x/Timon.AppImage', isRoot: false, interactive: true, exists: all });
  assert.equal(plan.kind, 'manual');
});

function deps(result: { code: number | null; stderr: string }, calls: Array<[SystemCommand, boolean]> = []): InstallDeps {
  return {
    run: async (command, interactive) => { calls.push([command, interactive]); return result; },
    launchDetached: async (command) => { calls.push([command, false]); },
  };
}

const sudoPlan = (interactive: boolean): PackageInstallPlan => packageInstallPlan({ platform: 'linux', format: 'deb', file: DEB, isRoot: false, interactive, exists: all });

test('the outcome: installed, a password nobody can type, a failure with the last line', async () => {
  const calls: Array<[SystemCommand, boolean]> = [];
  assert.deepEqual(await installPackage(sudoPlan(true), true, deps({ code: 0, stderr: '' }, calls)), { status: 'installed' });
  assert.equal(calls[0]![1], true, 'the terminal is handed to sudo');
  assert.deepEqual(
    await installPackage(sudoPlan(false), false, deps({ code: 1, stderr: 'sudo: a password is required\n' })),
    { status: 'needs_privileges', command: `sudo apt-get install -y '${DEB}'` },
  );
  const failed = await installPackage(sudoPlan(true), true, deps({ code: 100, stderr: 'Reading package lists...\nE: Unable to locate package\n' }));
  assert.equal(failed.status, 'failed');
  assert.match((failed as { reason: string }).reason, /exit 100\): E: Unable to locate package/);
  // A wrong password typed in a terminal is a failure, not a command to hand over.
  assert.equal((await installPackage(sudoPlan(true), true, deps({ code: 1, stderr: 'sudo: a password is required' }))).status, 'failed');
});

test('Windows hands over; a manual plan never runs anything', async () => {
  const calls: Array<[SystemCommand, boolean]> = [];
  const plan = packageInstallPlan({ platform: 'win32', format: 'nsis', file: 'C:\\t\\Setup.exe', isRoot: false, interactive: true });
  assert.equal((await installPackage(plan, true, deps({ code: 0, stderr: '' }, calls))).status, 'handed_over');
  assert.equal(calls.length, 1);
  const manual = await installPackage({ kind: 'manual', reason: 'no', display: null }, true, deps({ code: 0, stderr: '' }, calls));
  assert.deepEqual(manual, { status: 'manual', reason: 'no', command: null });
  assert.equal(calls.length, 1);
});

test('package locations on each system', () => {
  assert.equal(packageRootOf('/opt/Timon/resources/orchestrator', 'linux'), '/opt/Timon');
  assert.equal(packageRootOf('/Applications/Timon.app/Contents/Resources/orchestrator', 'darwin'), '/Applications/Timon.app');
  assert.equal(packageRootOf('C:\\Program Files\\Timon\\resources\\orchestrator', 'win32'), 'C:\\Program Files\\Timon');
  assert.equal(cliLauncherIn('/opt/Timon', 'linux'), '/opt/Timon/cli/timon');
  assert.equal(cliLauncherIn('/Applications/Timon.app', 'darwin'), '/Applications/Timon.app/Contents/cli/timon');
  assert.equal(cliLauncherIn('C:\\Program Files\\Timon', 'win32'), 'C:\\Program Files\\Timon\\cli\\timon.cmd');
  assert.equal(defaultPackageRoot('linux'), '/opt/Timon');
  assert.equal(defaultPackageRoot('win32'), null);
  const read = (file: string): string => {
    assert.equal(file, '/Applications/Timon.app/Contents/Resources/orchestrator/package.json');
    return '{"version":"0.1.16"}';
  };
  assert.equal(installedPackageVersion('/Applications/Timon.app', 'darwin', read), '0.1.16');
  assert.equal(installedPackageVersion('/opt/Timon', 'linux', () => { throw new Error('ENOENT'); }), null);
});

test('the format that replaces a package', () => {
  assert.equal(packageFormatOf('linux', '/opt/Timon', {}), 'deb');
  assert.equal(packageFormatOf('linux', '/tmp/.mount_TimonAb12', {}), 'appimage');
  assert.equal(packageFormatOf('linux', '/opt/Timon', { APPIMAGE: '/home/a/Timon.AppImage' }), 'appimage');
  assert.equal(packageFormatOf('darwin', '/Applications/Timon.app', {}), 'pkg');
  assert.equal(packageFormatOf('win32', 'C:\\Timon', {}), 'nsis');
});

test('shell quoting for display', () => {
  assert.equal(shellQuote('/opt/x.deb'), '/opt/x.deb');
  assert.equal(shellQuote("/home/o'neil/x.deb"), `'/home/o'\\''neil/x.deb'`);
});
