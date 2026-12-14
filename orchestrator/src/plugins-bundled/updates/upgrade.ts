/**
 * `timon upgrade`: the whole update of this machine from its terminal, an SSH
 * session on a server included. Until now it took three commands and a
 * package installed by hand (`timon update apply`, `status`, `approve`).
 *
 *  1. ask the daemon for the verified offer (`POST /api/updates/check`);
 *  2. a version newer than this package: refuse while missions work (unless
 *     `--force`), download the installer of this machine with the desktop's
 *     downloader, install it (`host/system-package.ts`: sudo prompts here);
 *  3. move the service onto the installed package with the NEW package's own
 *     CLI (`timon update apply`): this process was loaded from files the
 *     package tool just replaced, so it runs nothing more of its own code
 *     tree past that point, only programs and HTTP;
 *  4. approve the migration the new daemon waits for, which saves the data
 *     first (`/api/update/approve`, the update token of this home).
 *
 * `--finish` skips 1–2: the daemon's remote update starts it from the new
 * package once installed. Windows starts its installer and stops there: the
 * installer replaces the files this CLI runs from; running `timon upgrade`
 * again once it is done finishes.
 *
 * A second run finishes what the first left: a stopped service is started
 * (`timon service start` of the installed package), and a daemon that waits
 * for approval, which serves nothing but the update routes, is approved
 * without asking it for updates first.
 *
 * Every step is a dependency, so the flow is tested without a network, a
 * package tool or a daemon. No database import: the CLI loads it before any
 * approval.
 */
import { compareVersions } from '../../data-version.js';
import {
  cliLauncherIn, packageInstallPlan,
  type PackageFormat, type PackageInstallOutcome, type PackageInstallPlan,
} from '../../host/system-package.js';
import type { UpdateStatus } from './checker.js';
import { offerFromStatus, type VerifiedOffer } from './download.js';
import type { MissionCount } from './routes.js';

export type UpgradeOutcome =
  | 'up_to_date' | 'upgraded' | 'handed_over'
  | 'needs_privileges' | 'manual' | 'missions_running' | 'failed';

export type UpgradeResult = {
  ok: boolean;
  outcome: UpgradeOutcome;
  /** The version the service ran when the command started, when known. */
  from: string | null;
  /** The version it runs, or should run, at the end. */
  version: string | null;
  /** What a person runs next, in order. */
  commands: string[];
  message: string;
  /** What the steps printed, for `--json`. */
  lines: string[];
};

/** `GET /api/update/status` of this home: the daemon's version and its approval state. */
export type DataUpdateStatus = { status: string; daemonVersion: string; error?: string | null };

export type UpgradeDeps = {
  platform: NodeJS.Platform;
  arch: string;
  /** This package's version: the CLI that runs. */
  cliVersion: string;
  packaged: boolean;
  /** This package's root (`packageRootOf`). */
  packageRoot: string;
  format: PackageFormat | null;
  isRoot: boolean;
  /** Whether a system program is there (sudo, apt-get, installer); the file system by default. */
  exists?: (path: string) => boolean;
  /** A terminal can answer sudo's prompt and show the package tool. */
  interactive: boolean;
  /** `POST /api/updates/check`; `null` when the daemon does not answer. */
  check: () => Promise<UpdateStatus | null>;
  missions: () => Promise<MissionCount | null>;
  /** `null` when the daemon does not answer. */
  updateStatus: () => Promise<DataUpdateStatus | null>;
  approve: (version: string) => Promise<DataUpdateStatus | null>;
  /** The verified file, or the reason it could not be had. */
  download: (offer: VerifiedOffer) => Promise<{ path: string } | { error: string }>;
  install: (plan: PackageInstallPlan) => Promise<PackageInstallOutcome>;
  readVersion: (root: string) => string | null;
  /** Runs the installed package's CLI; returns its exit code and, when captured, its output. */
  runCli: (launcher: string, args: string[]) => Promise<{ code: number; output: string }>;
  /** Waits between two looks at a daemon that restarts. */
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
};

export type UpgradeOptions = { force: boolean; finish: boolean };

export const UPGRADE_COMMAND = 'timon upgrade';
/** The new daemon may still be opening its database when the runner returns. */
const STATUS_ATTEMPTS = 30;
const STATUS_WAIT_MS = 2000;

const newer = (a: string, b: string): boolean => (compareVersions(a, b) ?? 0) > 0;

export async function runUpgrade(options: UpgradeOptions, deps: UpgradeDeps): Promise<UpgradeResult> {
  const lines: string[] = [];
  const say = (line: string): void => { lines.push(line); deps.log(line); };
  const result = (ok: boolean, outcome: UpgradeOutcome, from: string | null, version: string | null, message: string, commands: string[] = []): UpgradeResult => (
    { ok, outcome, from, version, commands, message, lines }
  );

  if (!deps.packaged) {
    return result(false, 'failed', null, null, 'Run this with the `timon` command of an installed Timon package: a copy run from the sources updates with git.');
  }
  let before = await deps.updateStatus();
  if (!before && !options.finish) {
    // A stopped service is started here: after an installer, nothing else may (Windows over SSH).
    const started = await startService(deps, say);
    if ('failure' in started) return result(false, 'failed', null, null, started.failure, ['timon service status', UPGRADE_COMMAND]);
    before = started.status;
  }
  const from = before?.daemonVersion ?? null;
  let target = deps.cliVersion;
  // Asked once: the missions the person agreed to wait for or to stop do not change between two steps.
  let guarded = options.finish;
  // A daemon waiting for approval serves the update routes only: no check, no mission, nothing to stop.
  const waiting = before !== null && before.status !== 'ready';
  if (waiting) {
    say(before!.status === 'pending'
      ? `Timon ${before!.daemonVersion} runs and waits for approval to update your data.`
      : `Timon ${before!.daemonVersion} runs and has not opened your data yet (${before!.status}).`);
    guarded = true;
  }

  if (!options.finish && !waiting) {
    const status = await deps.check();
    if (!status) {
      return result(false, 'failed', from, null, `The Timon daemon did not answer the update check: run \`${UPGRADE_COMMAND}\` again in a moment.`, [UPGRADE_COMMAND]);
    }
    // First, whatever follows: a machine left on a test list must show it.
    if (status.releasesOverride) say(`release list overridden: ${status.releasesOverride}`);
    if (status.state === 'off') say('Update checks are turned off (TIMON_UPDATES_CHECK): only the installed package is applied.');
    if (status.state === 'failed') say('The release list could not be read or verified: only the installed package is applied.');
    const offer = offerFromStatus(status, deps.cliVersion, { platform: deps.platform, arch: deps.arch, appImage: deps.format === 'appimage' });
    if (status.state === 'available' && !offer) say(`Timon ${status.available?.version ?? ''} is published, but with no installer for this machine.`);
    if (offer) {
      const blocked = await missionGuard(options, deps);
      if (blocked) return result(false, 'missions_running', from, offer.version, blocked, [`${UPGRADE_COMMAND} --force`]);
      guarded = true;
      say(`Downloading Timon ${offer.version} (${offer.artifact.name})…`);
      const downloaded = await deps.download(offer);
      if ('error' in downloaded) return result(false, 'failed', from, offer.version, downloaded.error, [UPGRADE_COMMAND]);
      say(`Downloaded and verified: ${downloaded.path}`);
      const plan = packageInstallPlan({
        platform: deps.platform, format: offer.artifact.format, file: downloaded.path, isRoot: deps.isRoot, interactive: deps.interactive, exists: deps.exists,
      });
      if (plan.kind !== 'manual') say(`Installing: ${plan.display}`);
      const installed = await deps.install(plan);
      switch (installed.status) {
        case 'installed': break;
        case 'needs_privileges':
          return result(false, 'needs_privileges', from, offer.version,
            'Installing the package needs the administrator password, and no terminal can ask for it here. Run these on the machine:',
            [installed.command, UPGRADE_COMMAND]);
        case 'manual':
          return result(false, 'manual', from, offer.version, `${installed.reason} The installer is ${downloaded.path}.`,
            installed.command ? [installed.command, UPGRADE_COMMAND] : []);
        case 'handed_over':
          return result(true, 'handed_over', from, offer.version,
            `The Timon ${offer.version} installer runs in a scheduled task of its own, which outlives this session; it writes to %TEMP%\\timon-update-installer.log. `
            + `When it is done (a minute or two), run \`${UPGRADE_COMMAND}\` again to start the service and approve the update. `
            + 'If Timon was installed for all users, Windows asks for administrator rights, which a session without a desktop cannot show: then run the installer from the desktop.',
            [UPGRADE_COMMAND]);
        default:
          return result(false, 'failed', from, offer.version, installed.reason, [UPGRADE_COMMAND]);
      }
      const onDisk = deps.readVersion(deps.packageRoot);
      if (onDisk !== offer.version) {
        return result(false, 'failed', from, offer.version, `The package tool finished, but the installed version is ${onDisk ?? 'unknown'}, not ${offer.version}.`);
      }
      say(`Timon ${offer.version} is installed.`);
      target = offer.version;
    }
  }

  // The package installed here (by this command, by hand, or by the daemon) is what the service should run.
  const onDisk = deps.readVersion(deps.packageRoot);
  if (onDisk && newer(onDisk, target)) target = onDisk;

  if (from !== target) {
    if (deps.platform === 'win32') {
      if (from === null) {
        return result(false, 'failed', null, target, `Timon ${target} is installed, but its service does not answer. Start it with \`timon service start\`, then run \`${UPGRADE_COMMAND}\` again.`, ['timon service start', UPGRADE_COMMAND]);
      }
    } else {
      if (from !== null && !guarded) {
        const blocked = await missionGuard(options, deps);
        if (blocked) return result(false, 'missions_running', from, target, blocked, [`${UPGRADE_COMMAND} --force`]);
      }
      say(`Moving the service onto Timon ${target}…`);
      const applied = await deps.runCli(cliLauncherIn(deps.packageRoot, deps.platform), ['update', 'apply']);
      for (const line of applied.output.split(/\r?\n/).map((text) => text.trimEnd()).filter(Boolean)) say(line);
      if (applied.code !== 0) {
        return result(false, 'failed', from, target, `The service could not be moved to Timon ${target}; the previous one was put back.`, ['timon update apply']);
      }
    }
  }

  return approveStep(from, target, deps, say, result);
}

/**
 * `timon service start` of the installed package, then waits for its daemon,
 * which may first wait for approval: it still answers the update routes.
 */
async function startService(deps: UpgradeDeps, say: (line: string) => void): Promise<{ status: DataUpdateStatus } | { failure: string }> {
  say('The Timon daemon does not answer: starting its service…');
  const started = await deps.runCli(cliLauncherIn(deps.packageRoot, deps.platform), ['service', 'start']);
  for (const line of started.output.split(/\r?\n/).map((text) => text.trimEnd()).filter(Boolean)) say(line);
  if (started.code !== 0) {
    return { failure: `The Timon service could not be started. Check it with \`timon service status\`, then run \`${UPGRADE_COMMAND}\` again.` };
  }
  for (let attempt = 0; attempt < STATUS_ATTEMPTS; attempt += 1) {
    const status = await deps.updateStatus();
    if (status) return { status };
    await deps.sleep(STATUS_WAIT_MS);
  }
  return { failure: `The Timon service was started, but its daemon does not answer yet. Check it with \`timon service status\`, then run \`${UPGRADE_COMMAND}\` again.` };
}

async function missionGuard(options: UpgradeOptions, deps: UpgradeDeps): Promise<string | null> {
  if (options.force) return null;
  const count = await deps.missions();
  if (!count || count.working === 0) return null;
  return `${count.working} mission(s) are working: updating restarts the daemon and stops them. Wait for them to finish, or run \`${UPGRADE_COMMAND} --force\`.`;
}

async function approveStep(
  from: string | null,
  target: string,
  deps: UpgradeDeps,
  say: (line: string) => void,
  result: (ok: boolean, outcome: UpgradeOutcome, from: string | null, version: string | null, message: string, commands?: string[]) => UpgradeResult,
): Promise<UpgradeResult> {
  let status: DataUpdateStatus | null = null;
  for (let attempt = 0; attempt < STATUS_ATTEMPTS; attempt += 1) {
    status = await deps.updateStatus();
    if (status?.daemonVersion === target) break;
    await deps.sleep(STATUS_WAIT_MS);
  }
  if (!status || status.daemonVersion !== target) {
    return result(false, 'failed', from, target, `The service does not answer as Timon ${target} yet. Check it with \`timon update status\`.`, ['timon update status']);
  }
  if (status.status === 'pending') {
    say(`Saving the data and approving the migration to Timon ${target}…`);
    status = await deps.approve(target);
  }
  if (!status || status.status !== 'ready') {
    const detail = status?.error ? ` (${status.error})` : '';
    return result(false, 'failed', from, target, `The migration to Timon ${target} did not complete${detail}. See \`timon update status\`.`, ['timon update status', `timon update approve ${target}`]);
  }
  if (from === target) return result(true, 'up_to_date', from, target, `Timon ${target} is up to date.`);
  return result(true, 'upgraded', from, target, `Timon ${target} now runs${from ? ` (was ${from})` : ''}.`);
}
