/**
 * Installs a verified Timon package on this machine, for `timon upgrade` and
 * for the daemon's remote update (`plugins-bundled/updates/remote.ts`). Every
 * OS command of that flow lives here.
 *
 *  - Linux `.deb`: `apt-get install -y <file>` (or `dpkg -i` without apt), as
 *    root. Unmet dependencies trigger one refresh of apt's package lists.
 *    Not root: through `sudo`, which asks its password in the terminal
 *    of `timon upgrade`; the daemon, with nobody to answer, tries `sudo -n`
 *    and, when sudo wants a password, hands back the command to run instead.
 *  - macOS `.pkg`: `installer -pkg <file> -target /`, with the same sudo rule.
 *    A Mac mini driven over SSH has no window for the administrator prompt
 *    the desktop app uses (`desktop/src/update-installer.ts`).
 *  - Windows: the NSIS installer with the desktop's own silent flags, run by
 *    a scheduled task of its own (`windows-run-task.ts`): it stops the
 *    service and replaces the files the running CLI and daemon are executed
 *    from, so neither can wait on it, and a child of an SSH session dies with
 *    the session. Its log is `%TEMP%\timon-update-installer.log`. A per-machine
 *    installation asks for UAC, which a session without a desktop (SSH)
 *    cannot show: the installer then exits without installing, and the next
 *    `timon upgrade` says the version did not change.
 *  - An AppImage or a `.dmg` cannot be installed without a person: a manual
 *    outcome, with what to do.
 *
 * The file was verified against the signed list by the caller; nothing from
 * the network reaches a shell here: every program is an absolute path or a
 * constant, the file is one argument of an argv, never a command line.
 * No database import: the CLI loads this module before any approval.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';

export type PackageFormat = 'appimage' | 'deb' | 'pkg' | 'dmg' | 'nsis';

export type SystemCommand = { file: string; args: string[] };

export type PackageInstallPlan =
  /** Runs to completion; `elevated`: through sudo. */
  | { kind: 'run'; command: SystemCommand; elevated: boolean; display: string }
  /** Windows: started, never waited on. */
  | { kind: 'detached'; command: SystemCommand; display: string }
  | { kind: 'manual'; reason: string; display: string | null };

export type PackageInstallOutcome =
  | { status: 'installed' }
  /** Windows: the installer runs on its own; the next `timon upgrade` finishes. */
  | { status: 'handed_over'; command: string }
  /** sudo wants a password and nobody can type it: `command` is what a person runs on the host. */
  | { status: 'needs_privileges'; command: string }
  | { status: 'manual'; reason: string; command: string | null }
  | { status: 'failed'; reason: string; code: number | null };

/**
 * The flags of the silent NSIS update, the desktop's (`NSIS_SILENT_ARGS` in
 * `desktop/src/update-installer.ts`): pages skipped, the previous install mode
 * and folder reused, and the service paused before files are replaced.
 */
export const NSIS_SILENT_ARGS = ['/S', '--updated', '--timon-app-update'] as const;

// portability: absolute system paths of Linux and macOS, only read on those systems.
const SUDO = '/usr/bin/sudo';
const APT_GET = '/usr/bin/apt-get';
const DPKG = '/usr/bin/dpkg';
const MAC_INSTALLER = '/usr/sbin/installer';

/**
 * What sudo says when it would need a password and was told not to ask (`-n`),
 * across versions and implementations: sudo-rs, the default sudo of Ubuntu
 * since 25.10, says "interactive authentication is required". Both translate
 * these sentences, so this only matches the output of `commandEnv`'s C locale.
 */
const SUDO_NEEDS_PASSWORD = /a password is required|a terminal is required|interactive authentication is required|no tty present|askpass/i;

/** POSIX single quotes: the text a person pastes in a shell. Never executed by Timon. */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./=:@%+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

function windowsQuote(value: string): string {
  return /[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

export type PlanInput = {
  platform: NodeJS.Platform;
  format: PackageFormat;
  /** Absolute path of the verified file. */
  file: string;
  isRoot: boolean;
  /** A terminal can answer sudo's password prompt. */
  interactive: boolean;
  exists?: (path: string) => boolean;
};

function elevatedPlan(tool: string, toolName: string, args: string[], input: PlanInput, exists: (path: string) => boolean): PackageInstallPlan {
  const display = `${input.isRoot ? '' : 'sudo '}${[toolName, ...args].map(shellQuote).join(' ')}`;
  if (input.isRoot) return { kind: 'run', command: { file: tool, args }, elevated: false, display };
  if (!exists(SUDO)) return { kind: 'manual', reason: 'Installing the package needs administrator rights, and sudo is not installed.', display };
  return {
    kind: 'run',
    command: { file: SUDO, args: [...(input.interactive ? [] : ['-n']), tool, ...args] },
    elevated: true,
    display,
  };
}

export function packageInstallPlan(input: PlanInput): PackageInstallPlan {
  const exists = input.exists ?? existsSync;
  const { platform, format, file } = input;
  if (platform === 'linux' && format === 'deb') {
    if (exists(APT_GET)) return elevatedPlan(APT_GET, 'apt-get', ['install', '-y', file], input, exists);
    if (exists(DPKG)) return elevatedPlan(DPKG, 'dpkg', ['-i', file], input, exists);
    return { kind: 'manual', reason: 'Neither apt-get nor dpkg is installed: this machine does not install .deb packages.', display: null };
  }
  if (platform === 'darwin' && format === 'pkg') {
    if (!exists(MAC_INSTALLER)) return { kind: 'manual', reason: 'The macOS installer command is missing.', display: null };
    return elevatedPlan(MAC_INSTALLER, 'installer', ['-pkg', file, '-target', '/'], input, exists);
  }
  if (platform === 'win32' && format === 'nsis') {
    return {
      kind: 'detached',
      command: { file, args: [...NSIS_SILENT_ARGS] },
      display: [file, ...NSIS_SILENT_ARGS].map(windowsQuote).join(' '),
    };
  }
  if (format === 'appimage') {
    return { kind: 'manual', reason: 'An AppImage is replaced by hand: put the downloaded file in place of the old one, then open it.', display: null };
  }
  if (format === 'dmg') {
    return { kind: 'manual', reason: 'A .dmg is installed by hand: open it and drag Timon to Applications, then open Timon.', display: null };
  }
  return { kind: 'manual', reason: `A ${format} package cannot be installed on ${platform}.`, display: null };
}

export type CommandResult = { code: number | null; stderr: string; stdout?: string };

export type InstallDeps = {
  /** Runs to completion. `interactive`: the terminal is handed to the command (sudo's prompt, apt's progress). */
  run: (command: SystemCommand, interactive: boolean) => Promise<CommandResult>;
  /** Starts a program that must outlive the caller (Windows installer). */
  launchDetached: (command: SystemCommand) => Promise<void>;
};

function aptArgs({ file, args }: SystemCommand): string[] | undefined {
  if (file === APT_GET) return args;
  const tool = args[0] === '-n' ? 1 : 0;
  if (file === SUDO && args[tool] === APT_GET) return args.slice(tool + 1);
}

const APT_DEPENDENCY_ERROR = /\b(?:unmet dependencies|unsatisfied dependencies|not installable|Depends:.*not going to be installed)\b/i;
const OUTPUT_MAX = 16 * 1024;

/**
 * The C locale wherever Timon reads what a command says: apt's dependency
 * errors, and `sudo -n`, which answers in the system's language otherwise.
 * A sudo that prompts in a terminal keeps the person's language.
 */
export function commandEnv(command: SystemCommand, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const parsed = aptArgs(command) !== undefined || (command.file === SUDO && command.args[0] === '-n');
  return parsed ? { ...env, LC_ALL: 'C' } : env;
}

export function runSystemCommand(command: SystemCommand, interactive: boolean): Promise<CommandResult> {
  return new Promise((resolve) => {
    // apt can put the dependency list on stdout and only a generic error on
    // stderr. Keep both tails even when showing progress in the terminal.
    const apt = aptArgs(command) !== undefined;
    const terminal = interactive ? 'inherit' : 'ignore';
    let stdout = '';
    let stderr = '';
    const child = spawn(command.file, command.args, {
      stdio: [terminal, apt ? 'pipe' : terminal, interactive && !apt ? 'inherit' : 'pipe'],
      env: commandEnv(command),
      windowsHide: true,
    });
    if (interactive) {
      child.stdout?.pipe(process.stdout, { end: false });
      child.stderr?.pipe(process.stderr, { end: false });
    }
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      stdout = (stdout + chunk).slice(-OUTPUT_MAX);
    });
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (apt) stderr = (stderr + chunk).slice(-OUTPUT_MAX);
      else if (stderr.length < OUTPUT_MAX) stderr += chunk;
    });
    child.once('error', (error) => resolve({ code: null, stderr: error.message }));
    child.once('close', (code) => resolve(apt ? { code, stderr, stdout } : { code, stderr }));
  });
}

/** Where the Windows installer's task writes its start line, output and exit code. */
export const installerLogFile = (temp: string): string => join(temp, 'timon-update-installer.log');

const defaultDeps = (): InstallDeps => ({
  run: runSystemCommand,
  launchDetached: async (command) => {
    const { tmpdir } = await import('node:os');
    const logFile = installerLogFile(tmpdir());
    if (process.platform === 'win32') {
      // A detached child dies with the SSH session's job object (`windows-run-task.ts`).
      const { runInWindowsTask } = await import('./windows-run-task.js');
      await runInWindowsTask({ name: 'TimonUpdateInstaller', file: command.file, args: command.args, cwd: tmpdir(), logFile });
      return;
    }
    const { spawnDetachedGeneric } = await import('./detached.js');
    await spawnDetachedGeneric({ cmd: command.file, args: command.args, env: process.env, cwd: tmpdir(), logFile, name: 'timon-update-installer' });
  },
});

function lastLine(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines[lines.length - 1] ?? '';
}

export async function installPackage(plan: PackageInstallPlan, interactive: boolean, deps: InstallDeps = defaultDeps()): Promise<PackageInstallOutcome> {
  if (plan.kind === 'manual') return { status: 'manual', reason: plan.reason, command: plan.display };
  if (plan.kind === 'detached') {
    try {
      await deps.launchDetached(plan.command);
    } catch (error) {
      return { status: 'failed', reason: `The installer could not be started: ${(error as Error).message}`, code: null };
    }
    return { status: 'handed_over', command: plan.display };
  }
  const result = await deps.run(plan.command, interactive);
  if (result.code === 0) return { status: 'installed' };
  if (plan.elevated && !interactive && SUDO_NEEDS_PASSWORD.test(result.stderr)) {
    return { status: 'needs_privileges', command: plan.display };
  }
  const args = aptArgs(plan.command);
  if (result.code !== null && args?.[0] === 'install' && APT_DEPENDENCY_ERROR.test(`${result.stdout ?? ''}\n${result.stderr}`)) {
    // A fresh image may have no package lists. Reuse sudo's credentials
    // without prompting again, and keep the first diagnostic if recovery fails.
    const runApt = (argv: string[]) => deps.run(plan.elevated
      ? { file: SUDO, args: ['-n', APT_GET, ...argv] }
      : { file: APT_GET, args: argv }, interactive);
    const refresh = await runApt(['update']);
    if (refresh.code === 0) {
      const retry = await runApt(args);
      if (retry.code === 0) return { status: 'installed' };
      if (plan.elevated && SUDO_NEEDS_PASSWORD.test(retry.stderr)) {
        return { status: 'needs_privileges', command: plan.display };
      }
    } else if (plan.elevated && SUDO_NEEDS_PASSWORD.test(refresh.stderr)) {
      return { status: 'needs_privileges', command: `sudo apt-get update && ${plan.display}` };
    }
  }
  const detail = lastLine(result.stderr);
  return {
    status: 'failed',
    reason: `The package was not installed (exit ${result.code ?? 'unknown'})${detail ? `: ${detail}` : ''}.`,
    code: result.code,
  };
}

/** `process.getuid` does not exist on Windows, where nothing here asks for root. */
export function isRootUser(): boolean {
  return typeof process.getuid === 'function' && process.getuid() === 0;
}

/**
 * The root of an installed package from its orchestrator directory
 * (`config.daemon.installDir` of a packaged CLI): `<root>/resources/orchestrator`
 * on Linux and Windows, `<App>.app/Contents/Resources/orchestrator` on macOS,
 * whose root is the `.app`.
 */
export function packageRootOf(installDir: string, platform: NodeJS.Platform): string {
  const path = platform === 'win32' ? win32 : posix;
  return path.resolve(installDir, ...(platform === 'darwin' ? ['..', '..', '..'] : ['..', '..']));
}

/** Where each package installs itself, for a daemon that did not record its source. */
export function defaultPackageRoot(platform: NodeJS.Platform): string | null {
  // portability: the fixed install locations of the .deb and the .pkg.
  if (platform === 'linux') return '/opt/Timon';
  if (platform === 'darwin') return '/Applications/Timon.app';
  return null;
}

function resourcesOf(root: string, platform: NodeJS.Platform): string {
  const path = platform === 'win32' ? win32 : posix;
  return platform === 'darwin' ? path.join(root, 'Contents', 'Resources') : path.join(root, 'resources');
}

/** The package's command-line launcher (`packaged-cli.mjs`). */
export function cliLauncherIn(root: string, platform: NodeJS.Platform): string {
  const path = platform === 'win32' ? win32 : posix;
  if (platform === 'darwin') return path.join(root, 'Contents', 'cli', 'timon');
  return path.join(root, 'cli', platform === 'win32' ? 'timon.cmd' : 'timon');
}

/** The version of the package installed at `root`, `null` when none is there. */
export function installedPackageVersion(root: string, platform: NodeJS.Platform, read: (file: string) => string = (file) => readFileSync(file, 'utf8')): string | null {
  const path = platform === 'win32' ? win32 : posix;
  try {
    const version = (JSON.parse(read(path.join(resourcesOf(root, platform), 'orchestrator', 'package.json'))) as { version?: unknown }).version;
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}

/**
 * The installer format that replaces the package at `root`: an AppImage runs
 * from a mount (`/tmp/.mount_…`), anything else on Linux came from the .deb.
 */
export function packageFormatOf(platform: NodeJS.Platform, root: string, env: NodeJS.ProcessEnv = process.env): PackageFormat | null {
  if (platform === 'linux') return env.APPIMAGE || /\/\.mount_[^/]*/.test(root) ? 'appimage' : 'deb';
  if (platform === 'darwin') return 'pkg';
  if (platform === 'win32') return 'nsis';
  return null;
}

/**
 * The package a running daemon belongs to. The service runs from a staged
 * copy, so its own directory says nothing: Linux records where the copy came
 * from (`packaged-handback.ts`), the macOS .pkg always installs in the same
 * place.
 */
export async function daemonPackageRoot(home: string, platform: NodeJS.Platform): Promise<string | null> {
  if (platform === 'linux') {
    const { readReleaseSource } = await import('./packaged-handback.js');
    return readReleaseSource(home)?.root ?? defaultPackageRoot(platform);
  }
  return defaultPackageRoot(platform);
}

/**
 * Variables of the service that would make the CLI believe it is the
 * desktop's upgrade runner or an Electron process.
 */
const SERVICE_ONLY_ENV = /^(TIMON_DESKTOP_|ELECTRON_RUN_AS_NODE$|TIMON_CLI_REEXEC$)/;

export type FinisherSpec = {
  platform: NodeJS.Platform;
  /** The installed package's CLI launcher (`cliLauncherIn`). */
  launcher: string;
  args: string[];
  home: string;
  logFile: string;
  env?: NodeJS.ProcessEnv;
};

/**
 * Starts the new package's CLI to move the service onto it and approve the
 * migration. That restarts the daemon that calls this, so the CLI must live
 * outside it: a transient scope on Linux (the service's cgroup is emptied on
 * restart), a new session on macOS (launchd kills the job's group), a
 * scheduled task of its own on Windows (stopping the service's task ends its
 * job, a detached child included). The task carries `TIMON_HOME` only: the
 * rest of the daemon's environment can hold secrets, and a task's definition
 * is readable.
 */
export async function launchUpgradeFinisher(spec: FinisherSpec): Promise<void> {
  if (spec.platform === 'win32') {
    const { runInWindowsTask } = await import('./windows-run-task.js');
    await runInWindowsTask({ name: 'TimonUpgradeFinisher', file: spec.launcher, args: spec.args, cwd: spec.home, env: { TIMON_HOME: spec.home }, logFile: spec.logFile });
    return;
  }
  const source = spec.env ?? process.env;
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) if (!SERVICE_ONLY_ENV.test(key)) env[key] = value;
  env.TIMON_HOME = spec.home;
  const { spawnDetachedGeneric, spawnInScope } = await import('./detached.js');
  const detached = { cmd: spec.launcher, args: spec.args, env, cwd: spec.home, logFile: spec.logFile, name: 'timon-upgrade' };
  if (spec.platform === 'linux') await spawnInScope(detached);
  else await spawnDetachedGeneric(detached, spec.platform);
}
