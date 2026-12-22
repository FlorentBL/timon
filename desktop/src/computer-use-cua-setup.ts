/**
 * Installing, updating and authorising Cua Driver from the desktop app: what the setup card reads and
 * the three gestures it offers (install, update, grant). Nothing here runs without the person's say-so:
 * `installCua` and `updateCua` refuse unless the caller passes the consent the person gave on the card.
 *
 * Cua's installer is run with `--no-connect` (Timon never lets it wire Cua's MCP server into Claude
 * Code, Codex or Cursor), `--no-test`, and with telemetry off in the environment; telemetry is then
 * switched off again in the driver's own settings, which is what counts. On Windows it also gets
 * `-NoAutoStart`: install.ps1 otherwise registers a `cua-driver-serve` scheduled task that runs at
 * every logon with the highest privileges, behind a UAC prompt, and Timon never uses that daemon (it
 * starts its own, on its own pipe, see `cuaSocketPath`).
 *
 * Effects go through {@link CuaDeps}, so the tests run a scripted CLI.
 */
import { CuaError, MIN_CUA_VERSION, cuaVersionAtLeast, findCuaDriver, parseCuaPermissions, parseCuaVersion, realCuaDeps, type CuaDeps, type CuaErrorCode, type CuaPermissions } from './computer-use-cua.js';

export const CUA_INSTALL_SH_URL = 'https://cua.ai/driver/install.sh';
export const CUA_INSTALL_PS1_URL = 'https://cua.ai/driver/install.ps1';

/** Environment for every installer or update run: no telemetry, no tests, no connection to other agents. */
const INSTALLER_ENV: NodeJS.ProcessEnv = {
  CUA_DRIVER_RS_TELEMETRY_ENABLED: '0',
  CUA_TELEMETRY_ENABLED: '0',
  CUA_DRIVER_NO_CONNECT: '1',
  CUA_DRIVER_NO_TEST: '1',
};

const INSTALL_TIMEOUT_MS = 10 * 60_000;
/** The permission guide waits for a person to tick two switches. */
const GRANT_TIMEOUT_MS = 10 * 60_000;

export interface CuaSetupState {
  installed: boolean;
  binary: string | null;
  /** `0.73.7`, or null when absent or unreadable. */
  version: string | null;
  /** Installed and at least {@link MIN_CUA_VERSION}. */
  versionOk: boolean;
  /** A newer release exists (a read-only GitHub check, cached by the driver for 20 h). */
  updateAvailable: boolean;
  latestVersion: string | null;
  telemetry: 'disabled' | 'enabled' | 'unknown';
  /** macOS only; null elsewhere or when the driver could not answer. */
  permissions: CuaPermissions | null;
}

/** One read of everything the card shows. Never installs, never prompts, never starts the daemon on its own. */
export async function readCuaSetup(deps: CuaDeps = realCuaDeps()): Promise<CuaSetupState> {
  const binary = findCuaDriver(deps.environment);
  const empty: CuaSetupState = { installed: false, binary: null, version: null, versionOk: false, updateAvailable: false, latestVersion: null, telemetry: 'unknown', permissions: null };
  if (!binary) return empty;
  const parsed = parseCuaVersion((await deps.run(binary, ['--version'], 10_000)).stdout);
  const telemetryOut = (await deps.run(binary, ['telemetry', 'status'], 10_000)).stdout;
  const update = readUpdate((await deps.run(binary, ['check-update', '--json'], 30_000)).stdout);
  // `permissions status` may start the driver briefly in the background, as itself: it answers for Cua Driver's own grants.
  const permissions = deps.environment.platform === 'darwin' && parsed
    ? parseCuaPermissions((await deps.run(binary, ['permissions', 'status', '--json'], 20_000)).stdout)
    : null;
  return {
    installed: true,
    binary,
    version: parsed ? parsed.join('.') : null,
    versionOk: !!parsed && cuaVersionAtLeast(parsed, MIN_CUA_VERSION),
    updateAvailable: update.available,
    latestVersion: update.latest,
    telemetry: /disabled/i.test(telemetryOut) ? 'disabled' : /enabled/i.test(telemetryOut) ? 'enabled' : 'unknown',
    permissions,
  };
}

/** Reads `check-update --json`; a failed check reads as "no update known". */
export function readUpdate(output: string): { available: boolean; latest: string | null } {
  try {
    const raw = JSON.parse(output) as { update_available?: unknown; latest_version?: unknown };
    return { available: raw.update_available === true, latest: typeof raw.latest_version === 'string' ? raw.latest_version : null };
  } catch {
    return { available: false, latest: null };
  }
}

/**
 * The official installer as a command to run. macOS and Linux pipe install.sh into bash; Windows runs
 * install.ps1 as a script block so its switches can be passed (a plain `irm | iex` cannot take any).
 * The command is fixed text: no value from outside is interpolated.
 */
export function cuaInstallerCommand(platform: NodeJS.Platform): { command: string; args: string[] } {
  if (platform === 'win32') {
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `& ([scriptblock]::Create((irm ${CUA_INSTALL_PS1_URL}))) -NoConnect -NoTest -NoAutoStart`],
    };
  }
  return {
    command: '/bin/bash',
    args: ['-c', 'curl -fsSL "$1" | /bin/bash -s -- --no-connect --no-test', 'cua-driver-install', CUA_INSTALL_SH_URL],
  };
}

function requireConsent(consent: boolean, what: string): void {
  if (consent !== true) throw new CuaError('refused', `${what} needs the person's agreement.`, { refusal: 'consent_required' });
}

/** Switches telemetry off in the driver's own settings, whatever the installer did. Throws if it stays on. */
async function disableTelemetry(deps: CuaDeps, binary: string): Promise<void> {
  await deps.run(binary, ['telemetry', 'disable'], 10_000);
  const status = await deps.run(binary, ['telemetry', 'status'], 10_000);
  if (!/disabled/i.test(status.stdout)) {
    throw new CuaError('refused', 'Cua Driver telemetry could not be switched off.', { refusal: 'telemetry_on' });
  }
}

/** Runs the official installer. `consent` is what the person accepted on the card; without it nothing runs. */
export async function installCua(deps: CuaDeps = realCuaDeps(), consent = false): Promise<CuaSetupState> {
  requireConsent(consent, 'Installing Cua Driver');
  const { command, args } = cuaInstallerCommand(deps.environment.platform);
  const out = await deps.run(command, args, INSTALL_TIMEOUT_MS, INSTALLER_ENV);
  const binary = findCuaDriver(deps.environment);
  if (out.code !== 0 || !binary) {
    throw new CuaError('absent', 'The Cua Driver installer did not finish.', { hint: `Run it yourself: ${command === '/bin/bash' ? `/bin/bash -c "$(curl -fsSL ${CUA_INSTALL_SH_URL})"` : args[args.length - 1]}` });
  }
  await disableTelemetry(deps, binary);
  return readCuaSetup(deps);
}

/**
 * `cua-driver update --apply`, which delegates to the same official installer. Needs the person's agreement.
 * On Windows the installer is run directly instead: `update --apply` pipes install.ps1 into `iex`, which
 * takes no switch, so it would register the logon task this module keeps out.
 */
export async function updateCua(deps: CuaDeps = realCuaDeps(), consent = false): Promise<CuaSetupState> {
  requireConsent(consent, 'Updating Cua Driver');
  const binary = findCuaDriver(deps.environment);
  if (!binary) throw new CuaError('absent', 'Cua Driver is not installed.');
  const installer = deps.environment.platform === 'win32' ? cuaInstallerCommand('win32') : { command: binary, args: ['update', '--apply'] };
  const out = await deps.run(installer.command, installer.args, INSTALL_TIMEOUT_MS, INSTALLER_ENV);
  if (out.code !== 0) throw new CuaError('refused', 'The Cua Driver update did not finish.', { refusal: 'update_failed' });
  await disableTelemetry(deps, findCuaDriver(deps.environment) ?? binary);
  return readCuaSetup(deps);
}

/**
 * macOS: opens Cua's own guide (`permissions grant`), which walks the person through the Accessibility and
 * Screen Recording switches in System Settings and takes a test screenshot. The CLI launches the app through
 * LaunchServices itself, so the grants go to Cua Driver. Resolves with the permissions read afterwards.
 */
export async function grantCuaPermissions(deps: CuaDeps = realCuaDeps()): Promise<CuaPermissions | null> {
  if (deps.environment.platform !== 'darwin') return null;
  const binary = findCuaDriver(deps.environment);
  if (!binary) throw new CuaError('absent', 'Cua Driver is not installed.');
  await deps.run(binary, ['permissions', 'grant'], GRANT_TIMEOUT_MS);
  return parseCuaPermissions((await deps.run(binary, ['permissions', 'status', '--json'], 20_000)).stdout);
}

/**
 * The summary the desktop sends the setup card. `ready` is what the agent needs: installed, recent enough
 * and, on macOS, both grants given to Cua Driver itself.
 */
export interface CuaSetupSummary {
  installed: boolean;
  version: string | null;
  versionOk: boolean;
  updateAvailable: boolean;
  latestVersion: string | null;
  accessibility: boolean | null;
  screenRecording: boolean | null;
  ownerOk: boolean | null;
  ready: boolean;
  /** Why the engine could not be used at its last try; absent while it answers or before any try. */
  problem?: CuaEngineProblem;
}

export function summariseCuaSetup(state: CuaSetupState, platform: NodeJS.Platform, problem: CuaEngineProblem | null = null): CuaSetupSummary {
  const p = state.permissions;
  const mac = platform === 'darwin';
  const grantsOk = !mac || (!!p && p.accessibility && p.screenRecording && p.owner !== 'other');
  return {
    installed: state.installed,
    version: state.version,
    versionOk: state.versionOk,
    updateAvailable: state.updateAvailable,
    latestVersion: state.latestVersion,
    accessibility: mac ? (p ? p.accessibility : false) : null,
    screenRecording: mac ? (p ? p.screenRecording : false) : null,
    ownerOk: mac && p ? p.owner !== 'other' : null,
    ready: state.installed && state.versionOk && state.telemetry !== 'enabled' && grantsOk && !problem,
    ...(problem ? { problem } : {}),
  };
}

// ── Why the engine is down ──────────────────────────────────────────────────

/**
 * The last reason Cua Driver could not be used, kept by the service so that the agent and the setup card
 * name the real cause (a binary not found, a version too old, a daemon that does not start) instead of a
 * vague "not running".
 */
export interface CuaEngineProblem {
  code: CuaErrorCode;
  message: string;
  hint?: string;
  /** `absent`: every path the binary was looked for at. */
  searched?: string[];
}

export function cuaEngineProblem(error: unknown): CuaEngineProblem {
  if (!(error instanceof CuaError)) return { code: 'protocol', message: 'Cua Driver could not be prepared.' };
  return {
    code: error.code,
    message: error.message,
    ...(error.detail.hint ? { hint: error.detail.hint } : {}),
    ...(error.detail.searched ? { searched: [...error.detail.searched] } : {}),
  };
}

const SETUP_CARD = 'the Computer use setup card of the agent\'s settings, in the Timon desktop app';

/**
 * What an agent is told about the engine when a command needed it. Sentences, ending with a full stop; a
 * request to the user that the agent can relay as it is. No problem known: the driver simply is not running.
 */
export function cuaProblemSentence(problem: CuaEngineProblem | null): string {
  if (!problem) return 'Cua Driver is not running.';
  switch (problem.code) {
    case 'absent': {
      const where = problem.searched?.length ? ` Looked for it at: ${problem.searched.join(', ')}.` : '';
      return `Cua Driver is not installed: no cua-driver program was found.${where} `
        + `Ask the user to press "Install Cua Driver" on ${SETUP_CARD}, or to set TIMON_CUA_DRIVER to the program's path.`;
    }
    case 'version':
      return `${problem.message} Ask the user to press "Update Cua Driver" on ${SETUP_CARD}, or to run \`cua-driver update --apply\`.`;
    case 'daemon_lost':
    case 'timeout':
      return `Cua Driver is installed, but its background process does not start or does not answer (${problem.message}). `
        + 'Ask the user to run `cua-driver doctor` in a terminal: it says what is wrong.';
    default:
      return `Cua Driver cannot be used: ${problem.message}${problem.hint ? ` ${problem.hint}` : ''}`;
  }
}
