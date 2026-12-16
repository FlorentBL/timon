/**
 * The process of a standalone app's macOS bundle (`mac-app-bundle.ts`): the
 * same code as Timon, started from the app's bundle, recognised by the
 * `TimonAppId` key of that bundle's `Info.plist` before anything else runs.
 * What it does once started is every system's (`standalone-app-process.ts`);
 * this module holds what is macOS's own. The keychain is never touched
 * (`use-mock-keychain`: the cookies it would encrypt live in memory only).
 *
 * Started by the Dock or the Finder, the process has no handoff: it asks
 * Timon to start the app (Timon rebuilds the bundle first when it is stale)
 * and quits. An email link it was opened with waits in its data folder.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { app } from 'electron';
import { standaloneAppLink } from './app-install-format.js';
import { resolveTimonHome } from './config.js';
import { installDesktopLog } from './desktop-log.js';
import { bundleOfExecutable, lockHolder, macAppIdentity, macAppProfileDir } from './mac-app-bundle.js';
import { routeArg, type MacAppOpenHandoff } from './mac-app-handoff.js';
import { runStandaloneAppProcess, shellUserData } from './standalone-app-process.js';

export type MacAppIdentity = NonNullable<ReturnType<typeof macAppIdentity>>;

/** This process's app when it was started from an app's bundle, or `null` (Timon itself). */
export function macAppOfThisProcess(): MacAppIdentity | null {
  if (process.platform !== 'darwin') return null;
  try {
    return macAppIdentity(readFileSync(join(bundleOfExecutable(process.execPath), 'Contents', 'Info.plist'), 'utf8'));
  } catch {
    return null;
  }
}

/** Asks Timon to start this app: Timon makes the handoff (and rebuilds a stale bundle first). */
function askTimon(identity: MacAppIdentity, log: (line: string) => void): void {
  const link = standaloneAppLink(identity.id, { window: true });
  const hostApp = identity.hostApp && existsSync(identity.hostApp) ? identity.hostApp : null;
  const args = hostApp ? ['-a', hostApp, link] : ['-b', identity.hostBundleId ?? 'com.timon.desktop', link];
  // portability: macOS only, this process exists only in a macOS bundle
  execFile('/usr/bin/open', args, { timeout: 15_000 }, (error) => {
    if (error) log(`[app ${identity.id}] Timon could not be asked to start the app (${error.message})`);
  });
}

/** Runs the app's process; called by `main.ts` instead of Timon's shell. */
export function runMacAppProcess(identity: MacAppIdentity): void {
  const requested = identity.home ?? resolveTimonHome();
  const home = existsSync(requested) ? realpathSync(requested) : resolve(resolveTimonHome());
  installDesktopLog(home);
  const { id } = identity;
  const log = (line: string): void => console.log(line.startsWith('[') ? line.replace(/^\[([^\]]+)\]/, `[$1 ${id}]`) : `[app ${id}] ${line}`);
  const profile = macAppProfileDir(shellUserData(home), id);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  // Before `ready`: the lock, the session, the name of the menu and of the About panel.
  app.setName(identity.name);
  app.setPath('userData', profile);
  app.commandLine.appendSwitch('use-mock-keychain');
  log(`[app] ${identity.name} starting (Timon ${app.getVersion()}), home ${home}`);

  runStandaloneAppProcess({
    id,
    name: identity.name,
    home,
    profile,
    log,
    menu: [{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }],
    askTimon: () => askTimon(identity, log),
    openInTimon: (handoff, route) => openInTimon(home, handoff, route),
    // The bundle lists `mailto:` in its Info.plist: the app itself becomes the email app.
    mailto: {
      claim: () => app.setAsDefaultProtocolClient('mailto'),
      release: () => app.removeAsDefaultProtocolClient('mailto'),
      held: () => app.isDefaultProtocolClient('mailto'),
    },
  });
}

/** "Open Timon" and a page of Timon reached from the app: Timon's own window, at that route. */
function openInTimon(home: string, handoff: MacAppOpenHandoff, route: string): boolean {
  const arg = routeArg(route);
  if (!arg || !handoff.timon) return false;
  const { app: timonApp, executable } = handoff.timon;
  if (!executable.startsWith(`${timonApp}${sep}`)) return false;
  if (lockHolder(shellUserData(home)) !== null) {
    // Timon runs: a second start of it hands the route over and leaves.
    spawn(executable, [arg], { detached: true, stdio: 'ignore' }).on('error', () => undefined).unref();
  } else {
    // portability: macOS only, this process exists only in a macOS bundle
    execFile('/usr/bin/open', ['-a', timonApp, '--args', arg], { timeout: 15_000 }, () => undefined);
  }
  return true;
}
