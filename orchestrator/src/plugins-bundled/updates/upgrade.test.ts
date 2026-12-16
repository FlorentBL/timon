/**
 * `timon upgrade` end to end with every step faked: the offer, the mission
 * guard, the download, the package tool, the new package's CLI and the
 * approval, on Linux, macOS and Windows.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UpdateStatus } from './checker.js';
import { runUpgrade, type DataUpdateStatus, type UpgradeDeps } from './upgrade.js';
import type { PackageInstallOutcome, PackageInstallPlan } from '../../host/system-package.js';

const SHA = 'c'.repeat(64);
const ARTIFACTS = [
  { key: 'linux-x64-deb', os: 'linux', arch: 'x64', format: 'deb', name: 'timon_0.1.16_amd64.deb', url: 'https://example.com/a.deb', size: 10, sha256: SHA },
  { key: 'mac-arm64-pkg', os: 'mac', arch: 'arm64', format: 'pkg', name: 'Timon-0.1.16-arm64.pkg', url: 'https://example.com/a.pkg', size: 10, sha256: SHA },
  { key: 'win-x64-nsis', os: 'win', arch: 'x64', format: 'nsis', name: 'Timon.Setup.0.1.16.exe', url: 'https://example.com/a.exe', size: 10, sha256: SHA },
] as const;
const AVAILABLE: UpdateStatus = {
  installed: '0.1.15', channel: 'beta', buildChannel: 'beta', channelSetting: 'auto', enabled: true, state: 'available', checkedAt: null,
  available: { version: '0.1.16', publishedAt: '2026-12-10T00:00:00Z', notes: '', notesUrl: 'https://example.com/n', artifacts: ARTIFACTS.map((a) => ({ ...a })) },
  host: { os: 'linux', arch: 'x64' }, buildExpiresAt: null, releasesOverride: null,
};
const UP_TO_DATE: UpdateStatus = { ...AVAILABLE, state: 'up_to_date', available: null };

type World = {
  deps: UpgradeDeps;
  calls: string[];
  plans: PackageInstallPlan[];
  daemon: { version: string | null; status: string };
  disk: { version: string };
};

function world(overrides: Partial<UpgradeDeps> & { outcome?: PackageInstallOutcome; working?: number } = {}): World {
  const calls: string[] = [];
  const plans: PackageInstallPlan[] = [];
  const daemon = { version: '0.1.15' as string | null, status: 'ready' };
  const disk = { version: '0.1.15' };
  const deps: UpgradeDeps = {
    platform: 'linux', arch: 'x64', cliVersion: '0.1.15', packaged: true, packageRoot: '/opt/Timon', format: 'deb',
    isRoot: false, interactive: true, exists: () => true,
    check: async () => { calls.push('check'); return AVAILABLE; },
    missions: async () => { calls.push('missions'); return { live: 2, working: overrides.working ?? 0 }; },
    updateStatus: async (): Promise<DataUpdateStatus | null> => (daemon.version ? { status: daemon.status, daemonVersion: daemon.version } : null),
    approve: async (version) => { calls.push(`approve ${version}`); daemon.status = 'ready'; return { status: 'ready', daemonVersion: version }; },
    download: async (offer) => { calls.push(`download ${offer.artifact.key}`); return { path: `/home/ann/.timon/updates/${offer.version}/${offer.artifact.name}` }; },
    install: async (plan) => {
      calls.push('install');
      plans.push(plan);
      const outcome = overrides.outcome ?? { status: 'installed' };
      if (outcome.status === 'installed') disk.version = '0.1.16';
      return outcome;
    },
    readVersion: () => disk.version,
    runCli: async (launcher, args) => {
      calls.push(`${launcher} ${args.join(' ')}`);
      daemon.version = disk.version;
      daemon.status = 'pending';
      return { code: 0, output: `The service now runs Timon ${disk.version}.\n` };
    },
    sleep: async () => undefined,
    log: () => undefined,
    ...overrides,
  };
  return { deps, calls, plans, daemon, disk };
}

test('Linux: download, sudo apt-get in the terminal, the new CLI applies, the migration is approved', async () => {
  const w = world();
  const result = await runUpgrade({ force: false, finish: false }, w.deps);
  assert.equal(result.outcome, 'upgraded', result.message);
  assert.equal(result.ok, true);
  assert.equal(result.from, '0.1.15');
  assert.equal(result.version, '0.1.16');
  assert.deepEqual(w.calls, ['check', 'missions', 'download linux-x64-deb', 'install', '/opt/Timon/cli/timon update apply', 'approve 0.1.16']);
  assert.deepEqual((w.plans[0] as { command: { args: string[] } }).command.args, ['/usr/bin/apt-get', 'install', '-y', '/home/ann/.timon/updates/0.1.16/timon_0.1.16_amd64.deb']);
  assert.ok(result.lines.includes('The service now runs Timon 0.1.16.'));
});

test('a list read through TIMON_RELEASES_URL is said first, and its loopback installer is downloaded', async () => {
  const local = ARTIFACTS.map((a) => ({ ...a, url: `http://127.0.0.1:8765/${a.name}` }));
  const status: UpdateStatus = { ...AVAILABLE, available: { ...AVAILABLE.available!, artifacts: local }, releasesOverride: 'http://127.0.0.1:8765/r.json' };
  const offers: Array<{ url: string; loopbackHttp?: boolean }> = [];
  const w = world({
    check: async () => status,
    download: async (offer) => { offers.push({ url: offer.artifact.url, loopbackHttp: offer.loopbackHttp }); return { path: `/tmp/${offer.artifact.name}` }; },
  });
  const result = await runUpgrade({ force: false, finish: false }, w.deps);
  assert.equal(result.outcome, 'upgraded', result.message);
  assert.equal(result.lines[0], 'release list overridden: http://127.0.0.1:8765/r.json');
  assert.deepEqual(offers, [{ url: 'http://127.0.0.1:8765/timon_0.1.16_amd64.deb', loopbackHttp: true }]);
  const plain = await runUpgrade({ force: false, finish: false }, world().deps);
  assert.ok(plain.lines.every((line) => !line.includes('overridden')));
});

test('macOS (a Mac mini as a server): installer -pkg, then the same chain', async () => {
  const w = world({ platform: 'darwin', arch: 'arm64', packageRoot: '/Applications/Timon.app', format: 'pkg' });
  const result = await runUpgrade({ force: false, finish: false }, w.deps);
  assert.equal(result.outcome, 'upgraded', result.message);
  assert.ok(w.calls.includes('download mac-arm64-pkg'));
  assert.ok(w.calls.includes('/Applications/Timon.app/Contents/cli/timon update apply'));
  assert.match((w.plans[0] as { display: string }).display, /^sudo installer -pkg .+ -target \/$/);
});

test('working missions stop it before anything is downloaded; --force goes on', async () => {
  const w = world({ working: 2 });
  const refused = await runUpgrade({ force: false, finish: false }, w.deps);
  assert.equal(refused.outcome, 'missions_running');
  assert.deepEqual(refused.commands, ['timon upgrade --force']);
  assert.deepEqual(w.calls, ['check', 'missions']);
  const forced = world({ working: 2 });
  assert.equal((await runUpgrade({ force: true, finish: false }, forced.deps)).outcome, 'upgraded');
  assert.ok(!forced.calls.includes('missions'));
});

test('no terminal for sudo: the commands to run, nothing applied', async () => {
  const w = world({ interactive: false, outcome: { status: 'needs_privileges', command: 'sudo apt-get install -y /x.deb' } });
  const result = await runUpgrade({ force: false, finish: false }, w.deps);
  assert.equal(result.outcome, 'needs_privileges');
  assert.equal(result.ok, false);
  assert.deepEqual(result.commands, ['sudo apt-get install -y /x.deb', 'timon upgrade']);
  assert.ok(!w.calls.some((call) => call.includes('update apply')));
  assert.deepEqual((w.plans[0] as { command: { args: string[] } }).command.args.slice(0, 1), ['-n']);
});

test('a failed download or install stops there', async () => {
  const download = world({ download: async () => ({ error: 'The downloaded installer does not match its signed checksum.' }) });
  const failed = await runUpgrade({ force: false, finish: false }, download.deps);
  assert.equal(failed.outcome, 'failed');
  assert.match(failed.message, /checksum/);
  const install = world({ outcome: { status: 'failed', reason: 'The package was not installed (exit 100).', code: 100 } });
  assert.equal((await runUpgrade({ force: false, finish: false }, install.deps)).outcome, 'failed');
  assert.ok(!install.calls.some((call) => call.includes('update apply')));
});

test('Windows: the installer is handed over, the next run approves', async () => {
  const w = world({ platform: 'win32', packageRoot: 'C:\\Program Files\\Timon', format: 'nsis', outcome: { status: 'handed_over', command: 'Setup.exe /S' } });
  const first = await runUpgrade({ force: false, finish: false }, w.deps);
  assert.equal(first.outcome, 'handed_over');
  assert.equal(first.ok, true);
  assert.deepEqual(first.commands, ['timon upgrade']);
  // The installer replaced the package and restarted nothing: the next run, from the new CLI.
  w.disk.version = '0.1.16';
  w.daemon.version = '0.1.16';
  w.daemon.status = 'pending';
  // A daemon waiting for approval serves the update routes only: its check answers 503.
  const refused = async (): Promise<UpdateStatus> => { throw new Error('The daemon refused the update check (HTTP 503).'); };
  const second = await runUpgrade({ force: false, finish: false }, { ...w.deps, cliVersion: '0.1.16', check: refused });
  assert.equal(second.outcome, 'up_to_date', second.message);
  assert.equal(second.message, 'Timon 0.1.16 is up to date.');
  assert.ok(w.calls.includes('approve 0.1.16'));
  assert.ok(!w.calls.some((call) => call.includes('update apply')), 'Windows has no staged copy to move');
  assert.ok(second.lines.includes('Timon 0.1.16 runs and waits for approval to update your data.'));
});

test('Windows: a service the installer left stopped is started by the next run, then approved', async () => {
  const w = world({ platform: 'win32', packageRoot: 'C:\\Users\\ann\\AppData\\Local\\Programs\\Timon', format: 'nsis', cliVersion: '0.1.16' });
  w.disk.version = '0.1.16';
  w.daemon.version = null;
  w.deps.runCli = async (launcher, args) => {
    w.calls.push(`${launcher} ${args.join(' ')}`);
    w.daemon.version = '0.1.16';
    w.daemon.status = 'pending';
    return { code: 0, output: 'service started (scheduled task TimonOrchestrator)\n' };
  };
  w.deps.check = async () => { throw new Error('The daemon refused the update check (HTTP 503).'); };
  const result = await runUpgrade({ force: false, finish: false }, w.deps);
  assert.equal(result.outcome, 'up_to_date', result.message);
  assert.deepEqual(w.calls, ['C:\\Users\\ann\\AppData\\Local\\Programs\\Timon\\cli\\timon.cmd service start', 'approve 0.1.16']);
  assert.ok(result.lines.includes('service started (scheduled task TimonOrchestrator)'));
});

test('Linux: a stopped service is started, then the installed package is applied and approved', async () => {
  const w = world({ cliVersion: '0.1.16', check: async () => UP_TO_DATE });
  w.disk.version = '0.1.16';
  w.daemon.version = null;
  const apply = w.deps.runCli;
  w.deps.runCli = async (launcher, args) => {
    if (args[0] !== 'service') return apply(launcher, args);
    w.calls.push(`${launcher} ${args.join(' ')}`);
    // The service still runs the previous staged copy.
    w.daemon.version = '0.1.15';
    w.daemon.status = 'ready';
    return { code: 0, output: '' };
  };
  const result = await runUpgrade({ force: false, finish: false }, w.deps);
  assert.equal(result.outcome, 'upgraded', result.message);
  assert.equal(result.from, '0.1.15');
  // The started daemon may resume missions: moving the service still asks about them first.
  assert.deepEqual(w.calls, ['/opt/Timon/cli/timon service start', 'missions', '/opt/Timon/cli/timon update apply', 'approve 0.1.16']);
});

test('--finish (started by the daemon): no check, no guard, apply and approve', async () => {
  const w = world({ cliVersion: '0.1.16' });
  w.disk.version = '0.1.16';
  const result = await runUpgrade({ force: true, finish: true }, w.deps);
  assert.equal(result.outcome, 'upgraded', result.message);
  assert.deepEqual(w.calls, ['/opt/Timon/cli/timon update apply', 'approve 0.1.16']);
});

test('a package installed by hand is applied without a new download', async () => {
  const w = world({ cliVersion: '0.1.16', check: async () => UP_TO_DATE });
  w.disk.version = '0.1.16';
  const result = await runUpgrade({ force: false, finish: false }, w.deps);
  assert.equal(result.outcome, 'upgraded');
  assert.ok(!w.calls.some((call) => call.startsWith('download')));
});

test('up to date: nothing applied, nothing approved', async () => {
  const w = world({ check: async () => UP_TO_DATE });
  const result = await runUpgrade({ force: false, finish: false }, w.deps);
  assert.equal(result.outcome, 'up_to_date');
  assert.equal(result.ok, true);
  assert.deepEqual(w.calls, []);
});

test('a source checkout, or a service that cannot be started or never answers', async () => {
  assert.equal((await runUpgrade({ force: false, finish: false }, world({ packaged: false }).deps)).outcome, 'failed');
  const down = world({ runCli: async () => ({ code: 1, output: 'no service installed\n' }) });
  down.daemon.version = null;
  const result = await runUpgrade({ force: false, finish: false }, down.deps);
  assert.equal(result.outcome, 'failed');
  assert.deepEqual(result.commands, ['timon service status', 'timon upgrade']);
  assert.ok(!down.calls.includes('check'));
  const silent = world({ runCli: async () => ({ code: 0, output: '' }) });
  silent.daemon.version = null;
  const quiet = await runUpgrade({ force: false, finish: false }, silent.deps);
  assert.equal(quiet.outcome, 'failed');
  assert.match(quiet.message, /started, but its daemon does not answer yet/);
});

test('--finish never starts the service itself', async () => {
  const w = world({ cliVersion: '0.1.16' });
  w.daemon.version = null;
  w.disk.version = '0.1.16';
  await runUpgrade({ force: true, finish: true }, w.deps);
  assert.ok(!w.calls.some((call) => call.endsWith('service start')));
});

test('a failed apply or migration says what to run', async () => {
  const apply = world({ runCli: async () => ({ code: 1, output: 'rolled back\n' }) });
  const failed = await runUpgrade({ force: false, finish: false }, apply.deps);
  assert.equal(failed.outcome, 'failed');
  assert.deepEqual(failed.commands, ['timon update apply']);
  const migration = world({ approve: async (version) => ({ status: 'failed', daemonVersion: version, error: 'not enough disk space for the backup' }) });
  const result = await runUpgrade({ force: false, finish: false }, migration.deps);
  assert.equal(result.outcome, 'failed');
  assert.match(result.message, /not enough disk space/);
});
