/**
 * Opening an application for an agent: which application a name, a bundle identifier or a path designates,
 * then launching it or bringing it forward.
 *
 * An agent's shell cannot do it: the mission's isolation refuses LaunchServices (`open -a` fails with
 * -54), and Spotlight or the Finder are slow, fragile ways round. The desktop, outside that isolation, does
 * it on the agent's behalf, after judging the RESOLVED application against the agent's allowed list.
 *
 * macOS: a JXA script resolves, then `open -b` / `open -a` run by the desktop itself (Cua Driver resolves
 * and launches applications on its own path). Windows, when Cua Driver is not there to do it: the Store
 * applications of the Start menu are resolved by name or id, then started by Explorer through their
 * activation id (`explorer.exe shell:AppsFolder\<AUMID>`; handing Explorer a bare package name opens a folder
 * instead). Linux would need a resolution as safe as these (a launcher name that hides an excluded
 * application must not pass), so it answers `open_app_unsupported`.
 */
import { macCommand, type Exec, type InputPlatform, type SystemCommand } from './computer-use-input.js';
import { listWindowEntries, type AppIdentity, type WindowEntry } from './computer-use-windows.js';
import {
  appxCommand, explorerLaunchCommand, findStartApp, parseAppx, parseStartApps, sameExe, startAppsCommand, storeFamily, windowsStoreExe,
} from './computer-use-apps-win32.js';

/** The application an argument designates, as the allowed list is judged on. */
export interface ResolvedApp {
  identity: AppIdentity;
  /** Already running: opening it only brings it forward. */
  running: boolean;
  pid?: number;
  /** The bundle's location what `open -a` gets when the bundle has no identifier. */
  path?: string;
  /** Windows: the activation id (`<package family>!<application id>`) Explorer starts the application by. */
  aumid?: string;
}

/** What `open_app` answers: the application, its process, whether it was started, and its first window. */
export interface OpenedApp {
  name: string;
  bundleId: string;
  pid?: number;
  launched: boolean;
  windowId?: string;
}

export class AppOpenError extends Error {
  constructor(readonly kind: 'not_found' | 'ambiguous' | 'launch_failed' | 'unsupported', message: string, readonly launchCode?: number) {
    super(message);
  }
}

/** How long it waits for a window of an application it opened. */
const WINDOW_WAIT_MS = 4000;
const WINDOW_POLL_MS = 250;
/** A bundle identifier `open -b` may receive: it never starts with a dash, so it is never read as an option. */
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/;

/**
 * JXA run by the desktop to resolve an application: a path, a bundle identifier, then a name through LaunchServices. The argument travels as JSON, never spliced into the text.
 */
export const MAC_RESOLVE_APP_SCRIPT = `
ObjC.import('AppKit');
function run(argv) {
  const spec = JSON.parse(argv[0]);
  const ws = $.NSWorkspace.sharedWorkspace;
  const str = (value) => { const out = ObjC.unwrap(value); return typeof out === 'string' ? out : ''; };
  let path = '';
  if (spec.indexOf('/') >= 0 || spec[0] === '~') path = str($(spec).stringByExpandingTildeInPath);
  else {
    if (/^[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$/.test(spec)) path = str(ws.URLForApplicationWithBundleIdentifier(spec).path);
    if (!path) path = str(ws.fullPathForApplication(spec.replace(/\\.app$/i, '')));
  }
  if (!/\\.app\\/?$/i.test(path)) return JSON.stringify({ found: false });
  const bundle = $.NSBundle.bundleWithPath(path);
  if (bundle.isNil()) return JSON.stringify({ found: false });
  const bundleId = str(bundle.bundleIdentifier);
  const name = str($.NSFileManager.defaultManager.displayNameAtPath(path)).replace(/\\.app$/i, '');
  const running = bundleId ? $.NSRunningApplication.runningApplicationsWithBundleIdentifier(bundleId) : null;
  const pid = running && running.count > 0 ? running.objectAtIndex(0).processIdentifier : 0;
  return JSON.stringify({ found: true, name, bundleId, exe: str(bundle.objectForInfoDictionaryKey('CFBundleExecutable')), path, running: pid > 0, ...(pid > 0 ? { pid } : {}) });
}
`.trim();

const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const pidOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined);

function unsupported(): AppOpenError {
  return new AppOpenError('unsupported', 'Opening an application is only available on macOS and Windows for now. Ask the user to open it.');
}

function identityOf(raw: Record<string, unknown>): AppIdentity | null {
  const identity: AppIdentity = { name: str(raw.name) };
  if (str(raw.bundleId)) identity.bundle = str(raw.bundleId);
  if (str(raw.exe)) identity.exe = str(raw.exe);
  return identity.name || identity.bundle || identity.exe ? identity : null;
}

/** The application `spec` designates, or an `AppOpenError` (`not_found`, `unsupported`). Nothing is launched. */
export async function resolveApp(platform: InputPlatform, exec: Exec, spec: string): Promise<ResolvedApp> {
  if (platform === 'win32') return resolveWindowsApp(exec, spec);
  if (platform !== 'darwin') throw unsupported();
  let parsed: unknown;
  try { parsed = JSON.parse((await exec(macCommand(MAC_RESOLVE_APP_SCRIPT, spec))).stdout.trim()); } catch { parsed = null; }
  const raw = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
  if (raw.found !== true) throw new AppOpenError('not_found', `No application matches "${spec.slice(0, 80)}".`);
  const path = str(raw.path) || undefined;
  const identity = identityOf(raw);
  if (!identity) throw new AppOpenError('not_found', `No application matches "${spec.slice(0, 80)}".`);
  const pid = pidOf(raw.pid);
  return { identity, running: raw.running === true, ...(pid ? { pid } : {}), ...(path ? { path } : {}) };
}

/**
 * Windows: a Store application of the Start menu, by name, id or package family. A Start menu that cannot be
 * read (no PowerShell answer) is `unsupported`, not "no such application": the caller then says why nothing
 * could open. The process comes from the package manifest, so an application allowed as `mspaint.exe` opens
 * as `Paint` and is judged on both.
 */
async function resolveWindowsApp(exec: Exec, spec: string): Promise<ResolvedApp> {
  let apps: ReturnType<typeof parseStartApps> = null;
  try { apps = parseStartApps((await exec(startAppsCommand())).stdout); } catch { /* answered below */ }
  if (!apps) throw unsupported();
  const hit = findStartApp(apps, spec);
  if (!hit) throw new AppOpenError('not_found', `No application matches "${spec.slice(0, 80)}".`);
  if ('ambiguous' in hit) throw new AppOpenError('ambiguous', `"${spec.slice(0, 80)}" designates several applications (${hit.ambiguous.join(', ')}). Open one of them by its exact name.`);
  const { app } = hit;
  const family = storeFamily(app.aumid)!;
  let exe: string | null = null;
  try { exe = windowsStoreExe(app.aumid, parseAppx((await exec(appxCommand([family]))).stdout)); } catch { /* judged on its names alone */ }
  let windows: WindowEntry[] = [];
  try { windows = await listWindowEntries('win32', exec); } catch { /* not running, as far as we know */ }
  const live = exe ? windows.find((entry) => entry.identity.exe && sameExe(entry.identity.exe, exe!)) : undefined;
  const identity: AppIdentity = { name: app.name, bundle: family, ...(exe ? { exe } : {}) };
  return { identity, running: !!live, ...(live?.pid ? { pid: live.pid } : {}), aumid: app.aumid };
}

/** Whether a window belongs to the application that was just opened. */
function windowOf(platform: InputPlatform, app: ResolvedApp, bundleId: string): (entry: WindowEntry) => boolean {
  if (platform === 'win32') {
    const exe = app.identity.exe;
    return (entry) => (exe && entry.identity.exe ? sameExe(entry.identity.exe, exe) : entry.identity.name === app.identity.name);
  }
  return (entry) => (bundleId ? entry.identity.bundle === bundleId : entry.identity.name === app.identity.name);
}

/**
 * Launches or brings forward the application `resolveApp` returned. It is named by its bundle identifier
 * when it has one, so what opens is what was judged.
 */
export async function openApp(
  platform: InputPlatform, exec: Exec, spec: string, app: ResolvedApp, sleep: (ms: number) => Promise<void>,
): Promise<OpenedApp> {
  if (platform !== 'darwin' && platform !== 'win32') throw unsupported();
  const bundleId = app.identity.bundle ?? '';
  let command: SystemCommand | null;
  if (platform === 'win32') command = app.aumid ? explorerLaunchCommand(app.aumid) : null;
  else if (BUNDLE_ID.test(bundleId)) command = { file: 'open', args: ['-b', bundleId] };
  // `open` run by the desktop, outside the agent's isolation. `-b` with an identifier, `-a` with
  // the absolute path the script resolved (a path never starts with a dash, so it is never an option).
  else if (app.path && app.path.startsWith('/')) command = { file: 'open', args: ['-a', app.path] };
  else command = null;
  if (!command) throw new AppOpenError('launch_failed', `${app.identity.name} could not be started.`);
  try { await exec(command); } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    // Explorer exits with 1 even when it handed the activation over: the window wait below tells whether it started.
    if (!(platform === 'win32' && code === 1)) {
      throw new AppOpenError('launch_failed', `${app.identity.name || bundleId} could not be started${typeof code === 'number' ? ` (code ${code})` : ''}.`, typeof code === 'number' ? code : undefined);
    }
  }
  const opened: OpenedApp = { name: app.identity.name, bundleId, launched: !app.running, ...(app.pid ? { pid: app.pid } : {}) };
  const isMine = windowOf(platform, app, bundleId);
  for (let waited = 0; waited <= WINDOW_WAIT_MS; waited += WINDOW_POLL_MS) {
    let windows: Awaited<ReturnType<typeof listWindowEntries>> = [];
    try { windows = await listWindowEntries(platform, exec); } catch { /* the window may still come */ }
    const mine = windows.find(isMine);
    if (mine) {
      opened.windowId = mine.id;
      if (!opened.pid && mine.pid) opened.pid = mine.pid;
      break;
    }
    await sleep(WINDOW_POLL_MS);
  }
  return opened;
}
