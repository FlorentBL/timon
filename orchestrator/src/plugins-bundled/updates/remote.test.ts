/**
 * The update of the daemon's own host: which hosts can be updated from an
 * interface, the guard on working missions, the bytes checked again before
 * installing, the command a person runs when sudo wants a password, and the
 * hand-over to the new package's CLI.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UpdateStatus } from './checker.js';
import type { DownloadState, VerifiedOffer } from './download.js';
import { RemoteUpdateError, RemoteUpdater, type Downloader, type RemoteDeps } from './remote.js';
import type { PackageInstallOutcome, PackageInstallPlan } from '../../host/system-package.js';

const SHA = 'a'.repeat(64);
const DEB = { key: 'linux-x64-deb', os: 'linux', arch: 'x64', format: 'deb', name: 'timon_0.1.16_amd64.deb', url: 'https://example.com/timon_0.1.16_amd64.deb', size: 10, sha256: SHA } as const;
const STATUS: UpdateStatus = {
  installed: '0.1.15', channel: 'beta', buildChannel: 'beta', channelSetting: 'auto', enabled: true, state: 'available', checkedAt: null,
  available: { version: '0.1.16', publishedAt: '2026-12-10T00:00:00Z', notes: '', notesUrl: 'https://example.com/notes', artifacts: [{ ...DEB }] },
  host: { os: 'linux', arch: 'x64' }, buildExpiresAt: null, releasesOverride: null,
};

class FakeDownloader implements Downloader {
  current: DownloadState = { phase: 'idle' };
  file: { path: string; offer: VerifiedOffer } | null = null;
  started: VerifiedOffer[] = [];
  state(): DownloadState { return this.current; }
  ready(): { path: string; offer: VerifiedOffer } | null { return this.current.phase === 'ready' ? this.file : null; }
  async start(offer: VerifiedOffer): Promise<DownloadState> {
    this.started.push(offer);
    this.file = { path: `/home/ann/.timon/updates/${offer.version}/${offer.artifact.name}`, offer };
    this.current = { phase: 'ready', version: offer.version, name: offer.artifact.name, format: offer.artifact.format, total: offer.artifact.size };
    return this.current;
  }
  async cancel(): Promise<DownloadState> { return this.current; }
}

type Harness = {
  updater: RemoteUpdater;
  downloader: FakeDownloader;
  plans: PackageInstallPlan[];
  finishers: Array<{ launcher: string; args: string[]; logFile: string }>;
  disk: { version: string | null };
  missions: { live: number; working: number };
};

async function harness(overrides: Partial<RemoteDeps> & { outcome?: PackageInstallOutcome; installs?: string } = {}): Promise<Harness> {
  const downloader = new FakeDownloader();
  const plans: PackageInstallPlan[] = [];
  const finishers: Harness['finishers'] = [];
  const disk = { version: '0.1.15' as string | null };
  const missions = { live: 0, working: 0 };
  const updater = new RemoteUpdater({
    platform: 'linux', arch: 'x64', home: '/home/ann/.timon',
    status: () => STATUS, installed: () => '0.1.15', missions: () => missions,
    packaged: () => true, packageRoot: async () => '/opt/Timon', isRoot: () => false,
    downloader, readVersion: () => disk.version, exists: () => true, hash: async () => SHA,
    install: async (plan) => {
      plans.push(plan);
      const outcome = overrides.outcome ?? { status: 'installed' };
      if (outcome.status === 'installed') disk.version = overrides.installs ?? '0.1.16';
      return outcome;
    },
    launchFinisher: async (launcher, args, logFile) => { finishers.push({ launcher, args, logFile }); },
    ...overrides,
  });
  await updater.init();
  return { updater, downloader, plans, finishers, disk, missions };
}

async function rejects(promise: Promise<unknown> | (() => unknown), code: string): Promise<RemoteUpdateError> {
  try {
    await (typeof promise === 'function' ? promise() : promise);
  } catch (error) {
    assert.ok(error instanceof RemoteUpdateError, String(error));
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected ${code}`);
}

test('a source build, Windows and an AppImage cannot be updated from an interface', async () => {
  const source = await harness({ packaged: () => false });
  assert.equal(source.updater.state().host.supported, false);
  await rejects(() => source.updater.download(), 'remote_update_unsupported');

  const windows = await harness({ platform: 'win32', packageRoot: async () => 'C:\\Program Files\\Timon' });
  assert.match(windows.updater.state().host.reason ?? '', /timon upgrade/);
  await rejects(() => windows.updater.download(), 'remote_update_unsupported');

  const appImage = await harness({ packageRoot: async () => '/tmp/.mount_Timon12' });
  assert.equal(appImage.updater.state().host.format, 'appimage');
  await rejects(() => appImage.updater.download(), 'remote_update_unsupported');

  const mac = await harness({ platform: 'darwin', packageRoot: async () => '/Applications/Timon.app' });
  assert.deepEqual(mac.updater.state().host, { os: 'mac', format: 'pkg', supported: true, reason: null });
});

test('download: the installer of this host from the verified offer, nothing without an offer', async () => {
  const h = await harness();
  const state = h.updater.download();
  assert.equal(h.downloader.started[0]?.artifact.key, 'linux-x64-deb');
  assert.equal(state.phase, 'ready');
  const none = await harness({ status: () => ({ ...STATUS, state: 'up_to_date', available: null }) });
  await rejects(() => none.updater.download(), 'no_offer');
  const arm = await harness({ arch: 'arm64' });
  await rejects(() => arm.updater.download(), 'no_offer');
  // A list read through TIMON_RELEASES_URL: its loopback installer is fetched, flagged as such.
  const local = { ...DEB, url: 'http://127.0.0.1:8765/timon_0.1.16_amd64.deb' };
  const tested = await harness({ status: () => ({ ...STATUS, available: { ...STATUS.available!, artifacts: [local] }, releasesOverride: 'http://127.0.0.1:8765/r.json' }) });
  tested.updater.download();
  assert.deepEqual(tested.downloader.started[0], { version: '0.1.16', artifact: local, loopbackHttp: true });
  const real = await harness({ status: () => ({ ...STATUS, available: { ...STATUS.available!, artifacts: [local] } }) });
  await rejects(() => real.updater.download(), 'no_offer');
});

test('install: refused before the download, for another version, or while missions work', async () => {
  const h = await harness();
  await rejects(h.updater.install({ version: '0.1.16', force: false }), 'not_downloaded');
  h.updater.download();
  await rejects(h.updater.install({ version: '0.1.17', force: false }), 'not_downloaded');
  h.missions.working = 2;
  h.missions.live = 3;
  const busy = await rejects(h.updater.install({ version: '0.1.16', force: false }), 'missions_running');
  assert.deepEqual(busy.params, { working: 2, live: 3 });
  assert.equal(h.plans.length, 0);
  const forced = await h.updater.install({ version: '0.1.16', force: true });
  assert.equal(forced.phase, 'applying');
});

test('install: sudo -n through the package tool, then the new CLI finishes outside the service', async () => {
  const h = await harness();
  h.updater.download();
  const state = await h.updater.install({ version: '0.1.16', force: false });
  assert.equal(state.phase, 'applying');
  assert.equal(state.version, '0.1.16');
  const plan = h.plans[0]!;
  assert.equal(plan.kind, 'run');
  assert.deepEqual((plan as { command: { args: string[] } }).command.args.slice(0, 2), ['-n', '/usr/bin/apt-get']);
  assert.deepEqual(h.finishers, [{ launcher: '/opt/Timon/cli/timon', args: ['upgrade', '--finish', '--force', '--json'], logFile: '/home/ann/.timon/updates/upgrade.log' }]);
  // A second click while it applies is refused.
  await rejects(h.updater.install({ version: '0.1.16', force: false }), 'update_in_progress');
});

test('install: a password nobody can type gives the commands to run on the host', async () => {
  const h = await harness({ outcome: { status: 'needs_privileges', command: "sudo apt-get install -y '/home/ann/.timon/updates/0.1.16/timon_0.1.16_amd64.deb'" } });
  h.updater.download();
  const state = await h.updater.install({ version: '0.1.16', force: false });
  assert.equal(state.phase, 'needs_privileges');
  assert.deepEqual(state.commands, ["sudo apt-get install -y '/home/ann/.timon/updates/0.1.16/timon_0.1.16_amd64.deb'", 'timon upgrade']);
  assert.equal(h.finishers.length, 0);
});

test('install: bytes changed since the download, or a package tool that installed something else', async () => {
  const tampered = await harness({ hash: async () => 'b'.repeat(64) });
  tampered.updater.download();
  const state = await tampered.updater.install({ version: '0.1.16', force: false });
  assert.equal(state.phase, 'failed');
  assert.equal(state.code, 'integrity');
  assert.equal(tampered.plans.length, 0, 'nothing is installed from changed bytes');

  const other = await harness({ installs: '0.1.14' });
  other.updater.download();
  const wrong = await other.updater.install({ version: '0.1.16', force: false });
  assert.equal(wrong.code, 'not_installed');
  assert.equal(other.finishers.length, 0);

  const failed = await harness({ outcome: { status: 'failed', reason: 'The package was not installed (exit 100).', code: 100 } });
  failed.updater.download();
  assert.equal((await failed.updater.install({ version: '0.1.16', force: false })).code, 'install_failed');
});

test('apply: a package installed by hand, only when newer than the service', async () => {
  const h = await harness();
  await rejects(h.updater.apply({ version: '0.1.16', force: false }), 'nothing_to_apply');
  h.disk.version = '0.1.16';
  h.missions.working = 1;
  await rejects(h.updater.apply({ version: '0.1.16', force: false }), 'missions_running');
  const state = await h.updater.apply({ version: '0.1.16', force: true });
  assert.equal(state.phase, 'applying');
  assert.equal(h.finishers.length, 1);
});

test('a finisher that cannot start leaves the command to run', async () => {
  const h = await harness({ launchFinisher: async () => { throw new Error('systemd-run missing'); } });
  h.updater.download();
  const state = await h.updater.install({ version: '0.1.16', force: false });
  assert.equal(state.phase, 'manual');
  assert.deepEqual(state.commands, ['timon upgrade']);
});
