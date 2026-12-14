/**
 * Linux: Timon's half of a standalone app's own process
 * (`linux-app-process.ts`).
 *
 * A dock ties a window to a launcher by its class (`StartupWMClass` against
 * X11 `WM_CLASS` or Wayland `app_id`), but GNOME also goes by the process a
 * window belongs to: on GNOME 46 under X11 (12/12/2026), an app's window
 * living in Timon's process stayed under Timon's icon although its class was
 * the app's (both windows had the same `_NET_WM_PID`). An installed app's
 * window therefore runs in a process of its own: Timon's executable, started
 * the way its launchers start it, with `--timon-app=<id>`, and the person's
 * session on stdin (`mac-app-handoff.ts`), as macOS does with the app's bundle.
 *
 * No Electron here: the tests drive it with fakes.
 */
import { rmSync } from 'node:fs';
import { isStandaloneAppId } from './app-install-format.js';
import type { LaunchCommand } from './app-install.js';
import { lockHolder, macAppProfileDir } from './mac-app-bundle.js';
import { quitHandoff, rereadHandoff, type MacAppHandoff } from './mac-app-handoff.js';

/** The flag that makes Timon's executable the process of one app. */
export const LINUX_APP_FLAG = '--timon-app=';

export function linuxAppArg(id: string): string {
  if (!isStandaloneAppId(id)) throw new Error('invalid standalone app id');
  return `${LINUX_APP_FLAG}${id}`;
}

/**
 * The app this launch is the process of: `undefined` when the flag is absent
 * (Timon itself), `null` when it names no app id (nothing is started).
 */
export function linuxAppFromArgv(argv: readonly string[]): string | null | undefined {
  const arg = argv.find((value) => typeof value === 'string' && value.startsWith(LINUX_APP_FLAG));
  if (arg === undefined) return undefined;
  const id = arg.slice(LINUX_APP_FLAG.length);
  return isStandaloneAppId(id) ? id : null;
}

export interface LinuxAppDeps {
  /** Timon's shell data folder (`shellUserData`): each app's folder lives under it. */
  userData: string;
  /** How Timon starts itself (`shellLaunchCommand`): an app's process is the same command with its flag. */
  command: LaunchCommand;
  /** `startWithHandoff` of `mac-app-ops.ts`. */
  start(file: string, handoff: MacAppHandoff, args: readonly string[]): Promise<{ exited: Promise<void> }>;
  /** The pid holding a data folder's lock (`lockHolder`). */
  holder?(profile: string): number | null;
  sleep?(ms: number): Promise<void>;
  log(line: string): void;
}

/** How long an app asked to quit gets before its folder is left as it is. */
const QUIT_BUDGET_MS = 10_000;
const QUIT_POLL_MS = 200;
/** How long a new app process has to take its lock before Timon stops watching it fail. */
const START_BUDGET_MS = 10_000;

/**
 * The arguments every start of Timon's executable needs on this system: a
 * Timon that had to run without Chromium's sandbox (an AppImage where the
 * kernel refuses its user namespaces) starts the app's process the same way,
 * or that process would die before its window.
 */
export function inheritedSwitches(hasSwitch: (name: string) => boolean): string[] {
  return hasSwitch('no-sandbox') ? ['--no-sandbox'] : [];
}

export class LinuxAppProcesses {
  constructor(private readonly deps: LinuxAppDeps) {}

  /** The data folder of app `id`'s process: its lock, its session, its window's place. */
  profile(id: string): string {
    return macAppProfileDir(this.deps.userData, id);
  }

  /** Whether app `id`'s process runs: it holds its folder's lock. */
  running(id: string): boolean {
    return isStandaloneAppId(id) && (this.deps.holder ?? lockHolder)(this.profile(id)) !== null;
  }

  /**
   * Starts app `id`'s process with `handoff`. A process already running gets
   * the handoff from this one (its lock is taken) and shows its window.
   */
  async start(id: string, handoff: MacAppHandoff): Promise<{ exited: Promise<void> }> {
    const { file, args } = this.deps.command;
    return this.deps.start(file, handoff, [...args, linuxAppArg(id)]);
  }

  /**
   * Whether the start made for app `id` reached a process: `false` only when
   * it exited without any process holding the app's lock (it died before its
   * window), so the caller can open the window elsewhere. A relay leaves once
   * it handed over, the running process keeping the lock; a slow start still
   * counts as started, never as a second window.
   */
  async started(id: string, exited: Promise<void>): Promise<boolean> {
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((done) => { setTimeout(done, ms); }));
    let gone = false;
    void exited.then(() => { gone = true; });
    for (let waited = 0; waited < START_BUDGET_MS; waited += QUIT_POLL_MS) {
      if (this.running(id)) return true;
      if (gone) return this.running(id);
      await sleep(QUIT_POLL_MS);
    }
    return true;
  }

  /** The app's name or logo changed: its running window shows them. */
  async reread(id: string): Promise<void> {
    if (!this.running(id)) return;
    await this.start(id, rereadHandoff()).catch((error: unknown) => {
      this.deps.log(`[standalone] ${id}: its process was not told of the change (${error instanceof Error ? error.message : String(error)})`);
    });
  }

  /** The app left this computer: its process quits, then its data folder goes. */
  async forget(id: string): Promise<void> {
    if (!isStandaloneAppId(id)) return;
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((done) => { setTimeout(done, ms); }));
    if (this.running(id)) {
      try {
        const { exited } = await this.start(id, quitHandoff());
        await Promise.race([exited, sleep(QUIT_BUDGET_MS)]);
      } catch (error) {
        this.deps.log(`[standalone] ${id}: its process was not asked to quit (${error instanceof Error ? error.message : String(error)})`);
      }
      for (let waited = 0; waited < QUIT_BUDGET_MS && this.running(id); waited += QUIT_POLL_MS) await sleep(QUIT_POLL_MS);
    }
    if (this.running(id)) {
      this.deps.log(`[standalone] ${id}: its process still runs, its data folder stays`);
      return;
    }
    // A symbolic link in its place is removed, never followed.
    rmSync(this.profile(id), { recursive: true, force: true });
  }
}
