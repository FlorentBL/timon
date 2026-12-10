/**
 * Opening an application for an agent: which application a name, a bundle identifier or a path designates,
 * then launching it or bringing it forward.
 *
 * An agent's shell cannot do it: the mission's isolation refuses LaunchServices (`open -a` fails with
 * -54), and Spotlight or the Finder are slow, fragile ways round. The desktop, outside that isolation, does
 * it on the agent's behalf, after judging the RESOLVED application against the agent's allowed list.
 *
 * macOS only for now: the helper (`resolve_app`, `open_app`, PROTOCOL.md) when it answers, else a JXA
 * script to resolve and `open -b` / `open -a` run by the desktop itself. Windows and Linux would need a
 * resolution as safe as this one (a launcher name that hides an excluded application must not pass), so
 * they answer `open_app_unsupported`.
 */
import { macCommand, type InputPlatform } from './computer-use-input.js';
import { MacHelperError, helperCall, type Exec } from './computer-use-mac-port.js';
import { listWindowEntries, type AppIdentity } from './computer-use-windows.js';

/** The application an argument designates, as the allowed list is judged on. */
export interface ResolvedApp {
  identity: AppIdentity;
  /** Already running: opening it only brings it forward. */
  running: boolean;
  pid?: number;
  /** The bundle's location (fallback only): what `open -a` gets when the bundle has no identifier. */
  path?: string;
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
  constructor(readonly kind: 'not_found' | 'launch_failed' | 'unsupported', message: string, readonly launchCode?: number) {
    super(message);
  }
}

/** How long the fallback waits for a window of an application it opened. */
const WINDOW_WAIT_MS = 4000;
const WINDOW_POLL_MS = 250;
/** The helper launches (10 s) then waits for a window (4 s): the request may take that long. */
const HELPER_OPEN_TIMEOUT_MS = 18_000;
/** A bundle identifier `open -b` may receive: it never starts with a dash, so it is never read as an option. */
const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/;

/**
 * JXA run by the desktop when the helper is not there: the same reading as `resolve_app` (a path, a bundle
 * identifier, then a name through LaunchServices). The argument travels as JSON, never spliced into the text.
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
  return new AppOpenError('unsupported', 'Opening an application is only available on macOS for now. Ask the user to open it.');
}

function identityOf(raw: Record<string, unknown>): AppIdentity | null {
  const identity: AppIdentity = { name: str(raw.name) };
  if (str(raw.bundleId)) identity.bundle = str(raw.bundleId);
  if (str(raw.exe)) identity.exe = str(raw.exe);
  return identity.name || identity.bundle || identity.exe ? identity : null;
}

/** The helper lacks the command (an older one still installed): the script does the work instead. */
const helperLacks = (error: unknown): boolean => error instanceof MacHelperError && error.code === 'unknown_command';

/** The application `spec` designates, or an `AppOpenError` (`not_found`, `unsupported`). Nothing is launched. */
export async function resolveApp(platform: InputPlatform, exec: Exec, spec: string): Promise<ResolvedApp> {
  if (platform !== 'darwin') throw unsupported();
  let answer: Record<string, unknown> | null = null;
  try { answer = await helperCall(exec, 'resolve_app', { app: spec }); } catch (error) {
    if (error instanceof MacHelperError && error.code === 'app_not_found') throw new AppOpenError('not_found', `No application matches "${spec.slice(0, 80)}".`);
    if (!helperLacks(error)) throw error;
  }
  let path: string | undefined;
  if (!answer) {
    let parsed: unknown;
    try { parsed = JSON.parse((await exec(macCommand(MAC_RESOLVE_APP_SCRIPT, spec))).stdout.trim()); } catch { parsed = null; }
    const raw = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
    if (raw.found !== true) throw new AppOpenError('not_found', `No application matches "${spec.slice(0, 80)}".`);
    answer = raw;
    path = str(raw.path) || undefined;
  }
  const identity = identityOf(answer);
  if (!identity) throw new AppOpenError('not_found', `No application matches "${spec.slice(0, 80)}".`);
  const pid = pidOf(answer.pid);
  return { identity, running: answer.running === true, ...(pid ? { pid } : {}), ...(path ? { path } : {}) };
}

/**
 * Launches or brings forward the application `resolveApp` returned. It is named by its bundle identifier
 * when it has one, so what opens is what was judged; the helper's answer is checked against it again.
 * `activate: false` (the free pointer) leaves it behind the person's window; only the helper can.
 */
export async function openApp(
  platform: InputPlatform, exec: Exec, spec: string, app: ResolvedApp, sleep: (ms: number) => Promise<void>,
  options: { activate?: false } = {},
): Promise<OpenedApp> {
  if (platform !== 'darwin') throw unsupported();
  const bundleId = app.identity.bundle ?? '';
  const target = bundleId || spec;
  const inactive = options.activate === false;
  let answer: Record<string, unknown> | null = null;
  try { answer = await helperCall(exec, 'open_app', { app: target, ...(inactive ? { activate: false } : {}) }, HELPER_OPEN_TIMEOUT_MS); } catch (error) {
    if (error instanceof MacHelperError && error.code === 'app_not_found') throw new AppOpenError('not_found', `No application matches "${spec.slice(0, 80)}".`);
    if (error instanceof MacHelperError && error.code === 'launch_failed') {
      const code = typeof error.details.launchCode === 'number' ? error.details.launchCode : undefined;
      throw new AppOpenError('launch_failed', `${app.identity.name || bundleId} could not be started${code === undefined ? '' : ` (code ${code})`}.`, code);
    }
    if (!helperLacks(error)) throw error;
  }
  if (answer) {
    // The application that opened must be the one the allowed list was judged on.
    if (bundleId && str(answer.bundleId) !== bundleId) throw new AppOpenError('launch_failed', 'Another application than the one asked for answered.');
    const pid = pidOf(answer.pid);
    const windowId = str(answer.windowId);
    return {
      name: str(answer.name) || app.identity.name, bundleId: str(answer.bundleId), launched: answer.launched === true,
      ...(pid ? { pid } : {}), ...(/^[A-Za-z0-9:_.-]{1,64}$/.test(windowId) ? { windowId } : {}),
    };
  }
  // `open` would bring the application in front: left behind is the helper's work only.
  if (inactive) throw unsupported();
  // No helper: `open` run by the desktop, outside the agent's isolation. `-b` with an identifier, `-a` with
  // the absolute path the script resolved (a path never starts with a dash, so it is never an option).
  let args: string[];
  if (BUNDLE_ID.test(bundleId)) args = ['-b', bundleId];
  else if (app.path && app.path.startsWith('/')) args = ['-a', app.path];
  else throw new AppOpenError('launch_failed', `${app.identity.name} could not be started.`);
  try { await exec({ file: 'open', args }); } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    throw new AppOpenError('launch_failed', `${app.identity.name || bundleId} could not be started${typeof code === 'number' ? ` (code ${code})` : ''}.`, typeof code === 'number' ? code : undefined);
  }
  const opened: OpenedApp = { name: app.identity.name, bundleId, launched: !app.running, ...(app.pid ? { pid: app.pid } : {}) };
  for (let waited = 0; waited <= WINDOW_WAIT_MS; waited += WINDOW_POLL_MS) {
    let windows: Awaited<ReturnType<typeof listWindowEntries>> = [];
    try { windows = await listWindowEntries(platform, exec); } catch { /* the window may still come */ }
    const mine = windows.find((entry) => (bundleId ? entry.identity.bundle === bundleId : entry.identity.name === app.identity.name));
    if (mine) {
      opened.windowId = mine.id;
      if (!opened.pid && mine.pid) opened.pid = mine.pid;
      break;
    }
    await sleep(WINDOW_POLL_MS);
  }
  return opened;
}
