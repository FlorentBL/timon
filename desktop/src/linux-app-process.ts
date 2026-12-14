/**
 * Linux: the process of a standalone app (`linux-app-launch.ts`), Timon's
 * executable started with `--timon-app=<id>`, recognised by `main.ts` before
 * anything of Timon runs. What it does once started is every system's
 * (`standalone-app-process.ts`); this module holds what is Linux's own.
 *
 * Its name and `CHROME_DESKTOP` are the app launcher's from the first line,
 * so the windows it makes carry the class the launcher's `StartupWMClass`
 * names (X11 `WM_CLASS`, Wayland `app_id`), and a process id that is not
 * Timon's. Timon's own identity is kept aside for the email links: Timon
 * receives them from the system, and hands them to the app.
 *
 * Started without a handoff (from a terminal), it asks Timon to start the
 * app, which makes one, and quits.
 */
import { spawn } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { app } from 'electron';
import { shellLaunchCommand } from './app-install-electron.js';
import { linuxWmClass, standaloneAppLink } from './app-install-format.js';
import { resolveTimonHome } from './config.js';
import { installDesktopLog } from './desktop-log.js';
import { devShellName } from './linux-desktop.js';
import { macAppProfileDir } from './mac-app-bundle.js';
import { inheritedSwitches } from './linux-app-launch.js';
import { routeArg } from './mac-app-handoff.js';
import { runStandaloneAppProcess, shellUserData } from './standalone-app-process.js';
import { withLinuxIdentity, type LinuxIdentity } from './standalone-policy.js';
import { STANDALONE_WINDOW_FILES, linuxIdentity } from './standalone-windows.js';

/**
 * Where the app's window was and what the person answered for it, as Timon
 * kept them while the window lived in Timon's process: copied once into the
 * app's own folder, so moving to a process of its own loses neither.
 */
function seedProfile(home: string, profile: string): void {
  for (const name of STANDALONE_WINDOW_FILES) {
    const from = join(home, name);
    if (!existsSync(from)) continue;
    try { copyFileSync(from, join(profile, name), constants.COPYFILE_EXCL); } catch { /* already there, or unreadable: the defaults apply */ }
  }
}

/** Runs app `id`'s process; called by `main.ts` instead of Timon's shell. */
export function runLinuxAppProcess(id: string): void {
  const requested = resolve(resolveTimonHome());
  const home = existsSync(requested) ? realpathSync(requested) : requested;
  installDesktopLog(home);
  const log = (line: string): void => console.log(line.startsWith('[') ? line.replace(/^\[([^\]]+)\]/, `[$1 ${id}]`) : `[app ${id}] ${line}`);
  // Timon's identity, the one its shell takes (`main.ts`): what the system starts for an email link.
  const dev = devShellName(process.platform, app.isPackaged);
  const timon: LinuxIdentity = dev ? { name: dev, desktop: `${dev}.desktop` } : linuxIdentity.get();
  const windowClass = linuxWmClass(id);
  // Before `ready` and before any window: the class of every window, and the name notifications go by.
  linuxIdentity.set({ name: windowClass, desktop: `${windowClass}.desktop` });
  const profile = macAppProfileDir(shellUserData(home), id);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  seedProfile(home, profile);
  app.setPath('userData', profile);
  // Its cookies are of this run only: never an entry of its own in the person's keyring.
  app.commandLine.appendSwitch('password-store', 'basic');
  log(`[app] starting as ${windowClass} (Timon ${app.getVersion()}, pid ${process.pid}), home ${home}`);

  const shell = shellLaunchCommand();
  const command = { file: shell.file, args: [...shell.args, ...inheritedSwitches((name) => app.commandLine.hasSwitch(name))] };
  /** Timon, started as its launchers start it: a running Timon receives the arguments and the start leaves. */
  const startTimon = (args: readonly string[]): void => {
    spawn(command.file, [...command.args, ...args], { detached: true, stdio: 'ignore' })
      .on('error', (error) => log(`[app] Timon could not be started (${error.message})`))
      .unref();
  };
  const asTimon = <T>(run: () => T): T => withLinuxIdentity(timon, linuxIdentity, run);

  runStandaloneAppProcess({
    id,
    name: 'Timon',
    home,
    profile,
    log,
    menu: null,
    askTimon: () => startTimon([standaloneAppLink(id, { window: true })]),
    openInTimon: (_handoff, route) => {
      const arg = routeArg(route);
      if (!arg) return false;
      startTimon([arg]);
      return true;
    },
    // The system sends email links to Timon, which opens them in the app recorded in its home.
    mailto: {
      claim: () => asTimon(() => app.setAsDefaultProtocolClient('mailto')),
      release: () => asTimon(() => app.removeAsDefaultProtocolClient('mailto')),
      held: () => asTimon(() => app.isDefaultProtocolClient('mailto')),
    },
    mailHome: home,
  });
}
