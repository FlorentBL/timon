import { execFile, spawnSync } from 'node:child_process';

/**
 * Whether the process runs in a session that has a desktop a window can appear
 * on. `unknown` is not a guess to round up: callers treat it as `none`, since a
 * window that may be invisible must never be reported as opened.
 */
export type DesktopSession = 'graphical' | 'none' | 'unknown';

/** Runs a probe command and resolves with its stdout; rejects when it cannot run. */
export type SessionProbe = (file: string, args: string[]) => Promise<string>;

const PROBE_TIMEOUT_MS = 5_000;

export const probeSession: SessionProbe = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
    if (error) reject(error);
    else resolve(String(stdout));
  });
});

/**
 * The scheduled task that keeps the daemon alive (LogonType=S4U) and a macOS
 * LaunchDaemon both run outside the user's desktop: whatever they launch has
 * no window anyone can see. Asking the OS is the only reliable signal — the
 * same binary also runs inside the user's session (embedded daemon, terminal).
 *
 * - Windows: the session id of this very process; 0 is the non-interactive
 *   services session, every logged-on user session is 1 or more.
 * - macOS: `launchctl managername` names the launchd domain this process lives
 *   in — `Aqua` for a graphical login, `System` under a LaunchDaemon.
 */
export async function detectDesktopSession(
  platform: NodeJS.Platform,
  probe: SessionProbe = probeSession,
  pid: number = process.pid,
): Promise<DesktopSession> {
  try {
    if (platform === 'win32') {
      const out = (await probe('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${Math.trunc(pid)}).SessionId`,
      ])).trim();
      if (out === '0') return 'none';
      return /^[1-9]\d*$/.test(out) ? 'graphical' : 'unknown';
    }
    if (platform === 'darwin') {
      // portability: macOS-only branch, absolute path on purpose
      const name = (await probe('/bin/launchctl', ['managername'])).trim();
      if (!name) return 'unknown';
      return name === 'Aqua' ? 'graphical' : 'none';
    }
  } catch { /* probe unavailable → unknown */ }
  return 'unknown';
}

/** A synchronous command runner, `ServiceOpts.exec` shaped. */
export type SessionExec = (name: string, args: string[]) => { code: number; stdout: string; stderr: string };

/**
 * Linux: does the account this process runs under have a desktop session? The installing
 * shell's own variables are not enough: an SSH login to a workstation has no DISPLAY either.
 * The user's systemd manager holds the variables a graphical login exported to it, and logind
 * names the account's primary session (`Display`) even when the desktop did not export them.
 * That session counts only if its own type is graphical: with no desktop, logind elects a `tty`
 * session instead, which is what an SSH login is, and a server administered over SSH has no
 * desktop. Any one signal is enough; a probe that cannot run says nothing, and a server answers
 * no to all.
 *
 * A running display manager is no signal: it is machine-wide, and a dedicated account with no
 * desktop on a workstation would be taken for the person whose desktop it is. An account that
 * logs in graphically later loses nothing: the app takes the browser over from the host.
 */
export function linuxGraphicalSession(env: NodeJS.ProcessEnv, exec: SessionExec, uid: number | undefined = currentUid()): boolean {
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return true;
  const ask = (name: string, args: string[]): string => {
    try {
      const result = exec(name, args);
      return result.code === 0 ? result.stdout : '';
    } catch { return ''; }
  };
  if (EXPORTED_DISPLAY.test(ask('systemctl', SHOW_ENVIRONMENT))) return true;
  if (uid === undefined) return false;
  const session = primarySession(ask('loginctl', userDisplay(uid)));
  return session !== null && GRAPHICAL_TYPE.test(ask('loginctl', sessionType(session)));
}

/** `SessionExec` on `spawnSync`, bounded: a `systemd --user` that hangs costs two seconds, once. */
const syncSessionExec: SessionExec = (name, args) => {
  const result = spawnSync(name, args, { encoding: 'utf8', timeout: 2_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
};

let linuxDesktopCache: boolean | undefined;

/**
 * `linuxGraphicalSession` for this process, asked once: the configuration default reads
 * it on every parse, and whether the account has a desktop does not change under it.
 */
export function linuxHasDesktop(): boolean {
  linuxDesktopCache ??= linuxGraphicalSession(process.env, syncSessionExec);
  return linuxDesktopCache;
}

const EXPORTED_DISPLAY = /^(?:DISPLAY|WAYLAND_DISPLAY)=\S/m;
const SHOW_ENVIRONMENT = ['--user', 'show-environment'];
/**
 * logind's `Display` is the account's primary session id, empty when it has none. It is a
 * graphical session when the account has one, and a text one (an SSH login) otherwise.
 */
const PRIMARY_SESSION = /^Display=(\S+)/m;
/** The session types a desktop runs in; `tty` and `unspecified` have no window to show. */
const GRAPHICAL_TYPE = /^Type=(?:x11|wayland|mir)\s*$/m;
const userDisplay = (uid: number): string[] => ['show-user', String(uid), '--property=Display'];
const sessionType = (session: string): string[] => ['show-session', session, '--property=Type'];
const primarySession = (out: string): string | null => PRIMARY_SESSION.exec(out)?.[1] ?? null;
const currentUid = (): number | undefined => process.getuid?.();

/** `SessionExec` that does not hold the event loop: what a daemon asks with. */
export type AsyncSessionExec = (name: string, args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

/**
 * `linuxGraphicalSession` for the daemon: a `systemd --user` that does not answer must not
 * freeze every mission while `systemctl` waits for its timeout.
 */
export async function linuxGraphicalSessionAsync(
  env: NodeJS.ProcessEnv,
  exec: AsyncSessionExec,
  uid: number | undefined = currentUid(),
): Promise<boolean> {
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return true;
  const ask = async (name: string, args: string[]): Promise<string> => {
    try {
      const result = await exec(name, args);
      return result.code === 0 ? result.stdout : '';
    } catch { return ''; }
  };
  if (EXPORTED_DISPLAY.test(await ask('systemctl', SHOW_ENVIRONMENT))) return true;
  if (uid === undefined) return false;
  const session = primarySession(await ask('loginctl', userDisplay(uid)));
  return session !== null && GRAPHICAL_TYPE.test(await ask('loginctl', sessionType(session)));
}
