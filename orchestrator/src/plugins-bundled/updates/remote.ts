/**
 * The update of the machine the daemon runs on, asked from any interface
 * that reaches it: the web app on another computer, a desktop window showing
 * a remote machine. Until now the banner downloaded the installer onto the
 * browser's machine, never onto the server.
 *
 *  1. download: the installer of THIS host (its system, architecture and
 *     package format) from the offer the checker verified, with the
 *     desktop's downloader (`download.ts`): https only, redirects checked,
 *     signed size and sha256, resumable `.part` under `<home>/updates`;
 *  2. install: the bytes hashed once more, then the system's package tool
 *     (`host/system-package.ts`). The daemon runs as an ordinary account and
 *     nobody can type a password for it: when sudo wants one, the state
 *     carries the command a person runs on the host, then `timon upgrade`;
 *  3. apply and approve: the new package's own CLI, `timon upgrade --finish`,
 *     started outside the service it restarts. It moves the service onto the
 *     package (the desktop's runner, rollback included) and approves the
 *     migration, which saves the data first.
 *
 * Installing and applying stop the missions in flight: refused while one
 * works, unless the caller insists (`force`). Windows is left to `timon
 * upgrade` on the machine or to the app: its installer stops this very
 * service and nothing would start it again on a machine nobody is logged in.
 */
import { join } from 'node:path';
import { compareVersions } from '../../data-version.js';
import {
  cliLauncherIn, installPackage, installedPackageVersion, packageFormatOf, packageInstallPlan,
  type PackageFormat, type PackageInstallOutcome, type PackageInstallPlan,
} from '../../host/system-package.js';
import type { UpdateStatus } from './checker.js';
import { offerFromStatus, sha256Of, UpdateDownloader, type DownloadState, type VerifiedOffer } from './download.js';
import type { MissionCount } from './routes.js';

export type RemotePhase =
  | 'idle' | 'downloading' | 'verifying' | 'ready'
  | 'installing' | 'needs_privileges' | 'manual' | 'applying' | 'failed';

export type RemoteUpdateState = {
  phase: RemotePhase;
  version: string | null;
  /** Bytes, while downloading. */
  received: number | null;
  total: number | null;
  /** `needs_privileges`, `manual`: what a person runs on the host, in order. */
  commands: string[];
  /** `failed`, `manual`: a stable code and an English sentence. */
  code: string | null;
  message: string | null;
  host: {
    os: 'linux' | 'mac' | 'win' | null;
    format: PackageFormat | null;
    /** The daemon can install an update on its host without a person at its screen. */
    supported: boolean;
    /** Why not, when it cannot. */
    reason: string | null;
  };
};

export type RemoteUpdateErrorCode =
  | 'remote_update_unsupported' | 'missions_running' | 'no_offer' | 'update_in_progress' | 'not_downloaded' | 'nothing_to_apply';

export class RemoteUpdateError extends Error {
  constructor(readonly code: RemoteUpdateErrorCode, readonly status: number, message: string, readonly params: Record<string, string | number> = {}) {
    super(message);
    this.name = 'RemoteUpdateError';
  }
}

export const FINISH_COMMAND = 'timon upgrade';

export type Downloader = Pick<UpdateDownloader, 'state' | 'ready' | 'start' | 'cancel'>;

export type RemoteDeps = {
  platform: NodeJS.Platform;
  arch: string;
  home: string;
  /** The checker's status: the verified offer. */
  status: () => UpdateStatus;
  /** The version this daemon runs. */
  installed: () => string;
  missions: () => MissionCount;
  /** A build from the sources has no package to replace. */
  packaged: () => boolean;
  /** The package this daemon belongs to (`daemonPackageRoot`). */
  packageRoot: () => Promise<string | null>;
  isRoot: () => boolean;
  downloader?: Downloader;
  readVersion?: (root: string) => string | null;
  exists?: (path: string) => boolean;
  hash?: (path: string) => Promise<string>;
  install?: (plan: PackageInstallPlan) => Promise<PackageInstallOutcome>;
  launchFinisher: (launcher: string, args: string[], logFile: string) => Promise<void>;
  log?: (line: string) => void;
};

type Stage =
  | { kind: 'download' }
  | { kind: 'installing'; version: string }
  | { kind: 'needs_privileges'; version: string; commands: string[] }
  | { kind: 'manual'; version: string | null; code: string; message: string; commands: string[] }
  | { kind: 'applying'; version: string }
  | { kind: 'failed'; version: string | null; code: string; message: string };

const OS: Partial<Record<NodeJS.Platform, 'linux' | 'mac' | 'win'>> = { linux: 'linux', darwin: 'mac', win32: 'win' };

export const upgradeLogFile = (home: string): string => join(home, 'updates', 'upgrade.log');

export class RemoteUpdater {
  private stage: Stage = { kind: 'download' };
  private readonly downloader: Downloader;
  private root: string | null = null;
  private format: PackageFormat | null = null;
  private busy = false;

  constructor(private readonly deps: RemoteDeps) {
    this.downloader = deps.downloader ?? new UpdateDownloader({ root: join(deps.home, 'updates'), log: deps.log });
  }

  /** Reads where the package lives; once, it does not move while the daemon runs. */
  async init(): Promise<void> {
    this.root = this.deps.packaged() ? await this.deps.packageRoot() : null;
    this.format = this.root ? packageFormatOf(this.deps.platform, this.root) : null;
  }

  private hostInfo(): RemoteUpdateState['host'] {
    const os = OS[this.deps.platform] ?? null;
    const base = { os, format: this.format };
    if (!this.deps.packaged() || !this.root) return { ...base, supported: false, reason: 'This Timon runs from the sources: update it with git.' };
    if (this.deps.platform === 'win32') {
      return { ...base, supported: false, reason: `On Windows, update from the Timon app, or run \`${FINISH_COMMAND}\` on the machine.` };
    }
    if (this.format !== 'deb' && this.format !== 'pkg') {
      return { ...base, supported: false, reason: 'This installation (AppImage) is updated by replacing its file on the machine.' };
    }
    return { ...base, supported: true, reason: null };
  }

  state(): RemoteUpdateState {
    const empty = { received: null, total: null, commands: [], code: null, message: null, host: this.hostInfo() };
    const stage = this.stage;
    if (stage.kind !== 'download') {
      switch (stage.kind) {
        case 'installing': return { ...empty, phase: 'installing', version: stage.version };
        case 'applying': return { ...empty, phase: 'applying', version: stage.version };
        case 'needs_privileges': return { ...empty, phase: 'needs_privileges', version: stage.version, commands: stage.commands };
        case 'manual': return { ...empty, phase: 'manual', version: stage.version, commands: stage.commands, code: stage.code, message: stage.message };
        case 'failed': return { ...empty, phase: 'failed', version: stage.version, code: stage.code, message: stage.message };
      }
    }
    return { ...empty, ...fromDownload(this.downloader.state()) };
  }

  private requireSupported(): void {
    const host = this.hostInfo();
    if (!host.supported) throw new RemoteUpdateError('remote_update_unsupported', 409, host.reason ?? 'This machine cannot be updated from here.');
  }

  private guard(force: boolean): void {
    const count = this.deps.missions();
    if (count.working > 0 && !force) {
      throw new RemoteUpdateError('missions_running', 409,
        `${count.working} mission(s) are working: updating restarts the daemon and stops them. Wait for them, or force the update.`,
        { working: count.working, live: count.live });
    }
  }

  private offer(): VerifiedOffer {
    const offer = offerFromStatus(this.deps.status(), this.deps.installed(), {
      platform: this.deps.platform, arch: this.deps.arch, appImage: this.format === 'appimage',
    });
    if (!offer) throw new RemoteUpdateError('no_offer', 409, 'No newer Timon is offered for this machine. Check for updates first.');
    return offer;
  }

  private notBusy(): void {
    if (this.busy || this.stage.kind === 'installing' || this.stage.kind === 'applying') {
      throw new RemoteUpdateError('update_in_progress', 409, 'An update of this machine is already in progress.');
    }
  }

  /** Starts the download and answers at once; the state says how it goes. */
  download(): RemoteUpdateState {
    this.requireSupported();
    this.notBusy();
    const offer = this.offer();
    this.stage = { kind: 'download' };
    void this.downloader.start(offer);
    return this.state();
  }

  async cancel(): Promise<RemoteUpdateState> {
    await this.downloader.cancel();
    if (this.stage.kind !== 'installing' && this.stage.kind !== 'applying') this.stage = { kind: 'download' };
    return this.state();
  }

  /**
   * Installs the downloaded package, then hands over to its CLI. Answers once
   * the package tool has run: a few seconds to a minute.
   */
  async install(input: { version: string; force: boolean }): Promise<RemoteUpdateState> {
    this.requireSupported();
    this.notBusy();
    const ready = this.downloader.ready();
    if (!ready || ready.offer.version !== input.version) {
      throw new RemoteUpdateError('not_downloaded', 409, `Timon ${input.version} is not downloaded on this machine yet.`);
    }
    this.guard(input.force);
    this.busy = true;
    const { version, artifact } = ready.offer;
    try {
      this.stage = { kind: 'installing', version };
      // Verified again at the last moment: the file sat in the data directory since the download.
      if (await (this.deps.hash ?? sha256Of)(ready.path) !== artifact.sha256) {
        this.stage = { kind: 'failed', version, code: 'integrity', message: 'The downloaded installer changed since it was verified; download it again.' };
        return this.state();
      }
      const plan = packageInstallPlan({ platform: this.deps.platform, format: artifact.format, file: ready.path, isRoot: this.deps.isRoot(), interactive: false, exists: this.deps.exists });
      const outcome = await (this.deps.install ?? ((p) => installPackage(p, false)))(plan);
      this.deps.log?.(`[updates] install of Timon ${version} on this host: ${outcome.status}`);
      switch (outcome.status) {
        case 'installed': return await this.finish(version);
        case 'needs_privileges':
          this.stage = { kind: 'needs_privileges', version, commands: [outcome.command, FINISH_COMMAND] };
          return this.state();
        case 'manual':
          this.stage = { kind: 'manual', version, code: 'manual_install', message: outcome.reason, commands: outcome.command ? [outcome.command, FINISH_COMMAND] : [] };
          return this.state();
        case 'handed_over':
          this.stage = { kind: 'manual', version, code: 'handed_over', message: 'The installer runs on the machine.', commands: [FINISH_COMMAND] };
          return this.state();
        default:
          this.stage = { kind: 'failed', version, code: 'install_failed', message: outcome.reason };
          return this.state();
      }
    } finally {
      this.busy = false;
    }
  }

  /**
   * Moves the service onto a package already installed (by `install`, or by
   * a person who ran the command `needs_privileges` gave).
   */
  async apply(input: { version: string; force: boolean }): Promise<RemoteUpdateState> {
    this.requireSupported();
    this.notBusy();
    const root = this.root!;
    const onDisk = (this.deps.readVersion ?? ((r) => installedPackageVersion(r, this.deps.platform)))(root);
    if (onDisk !== input.version || (compareVersions(onDisk, this.deps.installed()) ?? 0) <= 0) {
      throw new RemoteUpdateError('nothing_to_apply', 409, `Timon ${input.version} is not installed on this machine, or the service already runs it.`);
    }
    this.guard(input.force);
    this.busy = true;
    try {
      return await this.finish(input.version);
    } finally {
      this.busy = false;
    }
  }

  private async finish(version: string): Promise<RemoteUpdateState> {
    const root = this.root!;
    const onDisk = (this.deps.readVersion ?? ((r) => installedPackageVersion(r, this.deps.platform)))(root);
    if (onDisk !== version) {
      this.stage = { kind: 'failed', version, code: 'not_installed', message: `The package tool finished, but the installed version is ${onDisk ?? 'unknown'}, not ${version}.` };
      return this.state();
    }
    const launcher = cliLauncherIn(root, this.deps.platform);
    if (this.deps.exists && !this.deps.exists(launcher)) {
      this.stage = { kind: 'failed', version, code: 'no_cli', message: 'The installed package has no command line to finish the update.' };
      return this.state();
    }
    try {
      await this.deps.launchFinisher(launcher, ['upgrade', '--finish', '--force', '--json'], upgradeLogFile(this.deps.home));
    } catch (error) {
      this.stage = { kind: 'manual', version, code: 'finisher_not_started', message: `The update could not be finished from here (${(error as Error).message}).`, commands: [FINISH_COMMAND] };
      return this.state();
    }
    this.stage = { kind: 'applying', version };
    return this.state();
  }
}

function fromDownload(state: DownloadState): Pick<RemoteUpdateState, 'phase' | 'version' | 'received' | 'total' | 'code' | 'message'> {
  switch (state.phase) {
    case 'idle': return { phase: 'idle', version: null, received: null, total: null, code: null, message: null };
    case 'downloading': return { phase: 'downloading', version: state.version, received: state.received, total: state.total, code: null, message: null };
    case 'verifying': return { phase: 'verifying', version: state.version, received: state.total, total: state.total, code: null, message: null };
    case 'ready': return { phase: 'ready', version: state.version, received: state.total, total: state.total, code: null, message: null };
    case 'failed': return { phase: 'failed', version: state.version, received: null, total: null, code: state.code, message: DOWNLOAD_MESSAGES[state.code] };
  }
}

/** The sentence of a failed download, shared with `timon upgrade`. */
export const DOWNLOAD_MESSAGES: Record<Extract<DownloadState, { phase: 'failed' }>['code'], string> = {
  no_offer: 'No newer Timon is offered for this machine.',
  daemon: 'The daemon could not be asked.',
  network: 'The connection dropped during the download; start it again to resume.',
  http: 'The download server refused the request.',
  insecure_redirect: 'The download was redirected off https; nothing was kept.',
  too_many_redirects: 'The download was redirected too many times.',
  size: 'The installer does not have its signed size.',
  integrity: 'The downloaded installer does not match its signed checksum.',
  disk_full: 'Not enough free disk space on the machine for the installer.',
  filesystem: 'The installer could not be written to the data directory.',
};
