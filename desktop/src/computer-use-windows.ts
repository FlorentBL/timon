/**
 * The window system, read and driven through the same injected executor as the input: which
 * application is in front, which windows are open, bringing one forward, and the list of
 * applications an agent may act in.
 *
 * Nothing here is spliced into a script: macOS and Windows run fixed text, a window id travels as
 * JSON, and Linux builds an argv array.
 */
import { macCommand, windowsQueryCommand, type InputPlatform, type SystemCommand } from './computer-use-input.js';
import { MacHelperError, helperCall, type Exec } from './computer-use-mac-port.js';
import { stricterComputerUseMode, type ComputerUseMode } from './computer-use-protocol.js';

export type { Exec };

/** What identifies an application: every spelling the user may have put in the list. */
export interface AppIdentity {
  /** macOS bundle identifier. */
  bundle?: string;
  /** The name a person sees. */
  name: string;
  /** The executable's name. */
  exe?: string;
}

export interface WindowInfo { id: string; title: string; app: string; focused: boolean }
/** A window's rectangle in points of the virtual desktop, the coordinates Electron gives the displays in. */
export interface WindowBounds { x: number; y: number; width: number; height: number }
export interface WindowEntry extends WindowInfo {
  identity: AppIdentity;
  /** The process that owns the window, when the system gives it: the desktop app's own windows are told by it. */
  pid?: number;
  /** Read with the list where it costs nothing (macOS); elsewhere `windowBounds` asks for it. */
  bounds?: WindowBounds;
}

const MAX_WINDOWS = 60;

/**
 * JXA that picks the Accessibility window for a CGWindowNumber, shared by the focus and the a11y
 * scripts. The window server tells which windows of the application are floating (a layer above 0:
 * the computer-use banner, tooltips, palettes); those are never a target. The wanted window is found
 * by its bounds, then its title; without a match the focused window, the main window and only then
 * the first one are used, so the banner cannot be read in place of the application's own window.
 */
export const MAC_PICK_WINDOW_JS = `
function axGet(el, name) {
  const ref = Ref();
  if ($.AXUIElementCopyAttributeValue(el, $(name), ref) !== 0 || !ref[0]) return null;
  return ObjC.castRefToObject(ref[0]);
}
function axText(el, name) {
  const v = axGet(el, name);
  if (v === null) return '';
  const u = ObjC.unwrap(v);
  return typeof u === 'string' ? u : '';
}
function axBox(el) {
  const p = axGet(el, 'AXPosition');
  const s = axGet(el, 'AXSize');
  if (p === null || s === null) return null;
  const pm = String(ObjC.unwrap(p.description)).match(/x:(-?[0-9.]+) y:(-?[0-9.]+)/);
  const sm = String(ObjC.unwrap(s.description)).match(/w:(-?[0-9.]+) h:(-?[0-9.]+)/);
  return pm && sm ? { x: Number(pm[1]), y: Number(pm[2]), w: Number(sm[1]), h: Number(sm[2]) } : null;
}
function sameBox(a, b) {
  return a !== null && b !== null && Math.abs(a.x - b.x) <= 2 && Math.abs(a.y - b.y) <= 2 && Math.abs(a.w - b.w) <= 2 && Math.abs(a.h - b.h) <= 2;
}
function pickWindow(app, pid, number) {
  const infos = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0))) || [];
  const box = (info) => info && info.kCGWindowBounds ? { x: info.kCGWindowBounds.X, y: info.kCGWindowBounds.Y, w: info.kCGWindowBounds.Width, h: info.kCGWindowBounds.Height } : null;
  const floating = infos.filter((info) => info.kCGWindowOwnerPID === pid && info.kCGWindowLayer !== 0).map(box);
  const list = axGet(app, 'AXWindows');
  const all = [];
  const count = list === null ? 0 : Number(list.count);
  for (let i = 0; i < count; i++) all.push(list.objectAtIndex(i));
  const targets = all.filter((w) => { const b = axBox(w); return !floating.some((f) => sameBox(f, b)); });
  if (targets.length === 0) return null;
  const mine = infos.find((info) => info.kCGWindowNumber === number);
  if (mine) {
    const wanted = box(mine);
    const byBox = targets.find((w) => sameBox(axBox(w), wanted));
    if (byBox) return byBox;
    if (mine.kCGWindowName) {
      const byTitle = targets.find((w) => axText(w, 'AXTitle') === mine.kCGWindowName);
      if (byTitle) return byTitle;
    }
  }
  const sameAs = (candidate) => candidate !== null && targets.find((w) => sameBox(axBox(w), axBox(candidate)) && axText(w, 'AXTitle') === axText(candidate, 'AXTitle')) || null;
  return sameAs(axGet(app, 'AXFocusedWindow')) || sameAs(axGet(app, 'AXMainWindow')) || targets[0];
}
`.trim();

// ── macOS ──────────────────────────────────────────────────────────────────

// The title of the focused window comes from the Accessibility API the input already needs: the window
// server only gives titles under Screen Recording, and a browser's AXTitle is its page's title.
const MAC_FOREGROUND_SCRIPT = `
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
function run() {
  const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  const text = (value) => { const v = value ? ObjC.unwrap(value) : ''; return typeof v === 'string' ? v : ''; };
  let title = '';
  try {
    const win = Ref();
    if ($.AXUIElementCopyAttributeValue($.AXUIElementCreateApplication(Number(app.processIdentifier)), $('AXFocusedWindow'), win) === 0 && win[0]) {
      const name = Ref();
      if ($.AXUIElementCopyAttributeValue(ObjC.castRefToObject(win[0]), $('AXTitle'), name) === 0 && name[0]) title = text(ObjC.castRefToObject(name[0]));
    }
  } catch (e) { title = ''; }
  return JSON.stringify({ bundle: text(app.bundleIdentifier), name: text(app.localizedName), exe: text(app.executableURL ? app.executableURL.lastPathComponent : null), title, pid: Number(app.processIdentifier) });
}
`.trim();

// Both scripts avoid Apple Events (System Events), which need an Automation grant of their own:
// the list reads the window server, the focus uses AppKit and the Accessibility API the input
// already needs. Window ids are `<unix pid>:<CGWindowID>`.
const MAC_LIST_SCRIPT = `
ObjC.import('CoreGraphics');
ObjC.import('AppKit');
function run() {
  const read = (option) => ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(option, 0))) || [];
  // On-screen first; some systems report none there for a window another Space or a runner shows.
  let infos = read($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements);
  if (!infos.some((info) => info.kCGWindowLayer === 0)) infos = read($.kCGWindowListOptionAll);
  const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  const frontPid = front ? Number(front.processIdentifier) : -1;
  const out = [];
  let frontSeen = false;
  for (const info of infos) {
    if (info.kCGWindowLayer !== 0) continue;
    const pid = info.kCGWindowOwnerPID;
    const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    const bundle = app && app.bundleIdentifier ? String(ObjC.unwrap(app.bundleIdentifier) || '') : '';
    // The window list is ordered front to back: the first window of the front application is the focused one.
    const focused = pid === frontPid && !frontSeen;
    if (focused) frontSeen = true;
    const b = info.kCGWindowBounds;
    const bounds = b ? { x: b.X, y: b.Y, width: b.Width, height: b.Height } : null;
    out.push({ id: pid + ':' + info.kCGWindowNumber, title: info.kCGWindowName || '', app: info.kCGWindowOwnerName || '', bundle, focused, bounds, pid });
    if (out.length >= ${MAX_WINDOWS}) break;
  }
  return JSON.stringify(out);
}
`.trim();

const MAC_FOCUS_SCRIPT = `
ObjC.import('CoreGraphics');
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
${MAC_PICK_WINDOW_JS}
function run(argv) {
  const [pid, number] = JSON.parse(argv[0]);
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  if (!app) return 'gone';
  app.activateWithOptions($.NSApplicationActivateIgnoringOtherApps);
  const window = pickWindow($.AXUIElementCreateApplication(pid), pid, number);
  if (window === null) return 'activated';
  $.AXUIElementPerformAction(window, $('AXRaise'));
  return 'raised';
}
`.trim();

/**
 * The window a click at a point of the screen reaches. The window server lists the on-screen windows
 * front to back; those above the normal level (a layer above 0) are skipped: the menu bar, the Dock,
 * and Timon's own click-through sheet for the ghost pointer, which covers the whole display at the
 * screen-saver level and would hide every window under it. AXUIElementCopyElementAtPosition was the
 * other way, but the Accessibility hit test may stop on that sheet, and it waits on a busy application.
 * The title is the window's AXTitle (a browser's page title), the window server's name otherwise.
 */
const MAC_WINDOW_AT_SCRIPT = `
ObjC.import('CoreGraphics');
ObjC.import('ApplicationServices');
${MAC_PICK_WINDOW_JS}
function run(argv) {
  const [x, y] = JSON.parse(argv[0]);
  const infos = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))) || [];
  for (const info of infos) {
    if (info.kCGWindowLayer !== 0 || info.kCGWindowAlpha === 0) continue;
    const b = info.kCGWindowBounds;
    if (!b || x < b.X || y < b.Y || x >= b.X + b.Width || y >= b.Y + b.Height) continue;
    let title = '';
    try {
      const list = axGet($.AXUIElementCreateApplication(info.kCGWindowOwnerPID), 'AXWindows');
      const wanted = { x: b.X, y: b.Y, w: b.Width, h: b.Height };
      const count = list === null ? 0 : Number(list.count);
      for (let i = 0; i < count && !title; i++) { const w = list.objectAtIndex(i); if (sameBox(axBox(w), wanted)) title = axText(w, 'AXTitle'); }
    } catch (e) { title = ''; }
    return JSON.stringify({ title: title || info.kCGWindowName || '', pid: info.kCGWindowOwnerPID });
  }
  return JSON.stringify({ title: '' });
}
`.trim();

/** The AXTitle of window `<pid>:<CGWindowID>`, picked as the accessibility actions pick it. */
const MAC_WINDOW_TITLE_SCRIPT = `
ObjC.import('CoreGraphics');
ObjC.import('ApplicationServices');
${MAC_PICK_WINDOW_JS}
function run(argv) {
  const [pid, number] = JSON.parse(argv[0]);
  const window = pickWindow($.AXUIElementCreateApplication(pid), pid, number);
  return JSON.stringify({ title: window === null ? '' : axText(window, 'AXTitle') });
}
`.trim();

// ── Parsing ────────────────────────────────────────────────────────────────

function parseJson(stdout: string): unknown {
  try { return JSON.parse(stdout.trim()); } catch { return undefined; }
}

const str = (value: unknown): string => typeof value === 'string' ? value : '';

/** A process id as a script printed it (a number, or digits from a command): a positive integer, or nothing. */
function pidOf(value: unknown): number | undefined {
  const pid = typeof value === 'string' && /^\d{1,10}$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

/** A rectangle as a script printed it: four finite numbers and a size of at least one point, or nothing. */
function boundsOf(value: unknown): WindowBounds | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { x, y, width, height } = value as Record<string, unknown>;
  const all = [x, y, width, height];
  if (!all.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1_000_000)) return undefined;
  if ((width as number) < 1 || (height as number) < 1) return undefined;
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}

function identityOf(value: unknown): AppIdentity | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const identity: AppIdentity = { name: str(raw.name) };
  if (str(raw.bundle)) identity.bundle = str(raw.bundle);
  if (str(raw.exe)) identity.exe = str(raw.exe);
  return identity.name || identity.bundle || identity.exe ? identity : null;
}

function entriesOf(value: unknown): WindowEntry[] {
  if (!Array.isArray(value)) return [];
  const out: WindowEntry[] = [];
  for (const item of value.slice(0, MAX_WINDOWS)) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const id = str(raw.id);
    if (!/^[A-Za-z0-9:_.-]{1,64}$/.test(id)) continue;
    const identity = identityOf({ name: raw.app, bundle: raw.bundle, exe: raw.exe });
    if (!identity) continue;
    const entry: WindowEntry = { id, title: str(raw.title), app: identity.name || identity.exe || identity.bundle || '', focused: raw.focused === true, identity };
    const bounds = boundsOf(raw.bounds);
    if (bounds) entry.bounds = bounds;
    const pid = pidOf(raw.pid);
    if (pid !== undefined) entry.pid = pid;
    out.push(entry);
  }
  return out;
}

// ── Linux ──────────────────────────────────────────────────────────────────

const xdotool = (...args: string[]): SystemCommand => ({ file: 'xdotool', args });

/**
 * Commands known to be absent, per executor: a missing tool is asked once, not once per window and
 * action (xdotool 3.20160805 of Ubuntu 24.04 has no getwindowclassname, and was asked dozens of times).
 */
const missingTools = new WeakMap<Exec, Set<string>>();

/** Runs `command` unless it is known to be missing; resolves null on any failure and remembers ENOENT. */
async function tryTool(exec: Exec, command: SystemCommand): Promise<string | null> {
  let missing = missingTools.get(exec);
  if (missing?.has(command.file)) return null;
  try { return (await exec(command)).stdout; } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      if (!missing) { missing = new Set(); missingTools.set(exec, missing); }
      missing.add(command.file);
    }
    return null;
  }
}

/** The WM_CLASS class of an X11 window ("Navigator", "Electron"): the second quoted string xprop prints. */
async function linuxClassName(exec: Exec, windowId: string): Promise<string> {
  const out = await tryTool(exec, { file: 'xprop', args: ['-id', windowId, 'WM_CLASS'] });
  const quoted = out?.match(/"([^"]*)"/g)?.map((part) => part.slice(1, -1)) ?? [];
  return quoted[1] ?? quoted[0] ?? '';
}

/** The process owning an X11 window (_NET_WM_PID, as xdotool reads it), when the window publishes it. */
async function linuxWindowPid(exec: Exec, windowId: string): Promise<number | undefined> {
  try { return pidOf((await exec(xdotool('getwindowpid', windowId))).stdout); } catch { return undefined; }
}

async function linuxProcess(exec: Exec, windowId: string): Promise<{ identity: AppIdentity | null; pid?: number }> {
  const pid = await linuxWindowPid(exec, windowId);
  // Without xprop the process name read below names the application.
  const className = await linuxClassName(exec, windowId);
  let exe = '';
  if (pid !== undefined) {
    // portability: Linux branch only, the same X11 session xdotool needs
    try { exe = (await exec({ file: 'ps', args: ['-p', String(pid), '-o', 'comm='] })).stdout.trim(); } catch { /* gone */ }
  }
  const identity = identityOf({ name: className || exe, exe });
  return pid === undefined ? { identity } : { identity, pid };
}

/**
 * The windows the window manager manages (_NET_CLIENT_LIST on the root window), as decimal ids like
 * xdotool's, or null when it cannot be read: no xprop, or no window manager publishing it.
 */
async function linuxClientWindows(exec: Exec): Promise<Set<string> | null> {
  const out = await tryTool(exec, { file: 'xprop', args: ['-root', '_NET_CLIENT_LIST'] });
  // "_NET_CLIENT_LIST(WINDOW): window id # 0x1e00003, 0x2400007"; without a window manager: "not found."
  const listed = out?.match(/^_NET_CLIENT_LIST\(WINDOW\): window id #(.*)$/m)?.[1];
  if (listed === undefined) return null;
  const ids = (listed.match(/0x[0-9a-fA-F]{1,8}/g) ?? []).map((hex) => String(Number.parseInt(hex, 16)));
  return ids.length ? new Set(ids) : null;
}

/**
 * Processes and classes that only draw another window's decorations. Mutter (GNOME 44+ under X11)
 * draws server-side frames from a separate client, mutter-x11-frames, whose frame windows carry the
 * client's title: listed, every decorated window came out twice. The client list already leaves them
 * out; this catches them when that list cannot be read.
 */
const FRAME_APPS = new Set(['mutter-x11-frames']);
const isFrame = (identity: AppIdentity): boolean => [identity.name, identity.exe].some((name) => !!name && FRAME_APPS.has(name.toLowerCase()));

async function linuxWindows(exec: Exec): Promise<WindowEntry[]> {
  const active = (await exec(xdotool('getactivewindow')).catch(() => ({ stdout: '' }))).stdout.trim();
  const found = await exec(xdotool('search', '--onlyvisible', '--name', '.'));
  const clients = await linuxClientWindows(exec);
  const out: WindowEntry[] = [];
  const ids = found.stdout.split('\n').map((line) => line.trim()).filter((line) => /^\d{1,20}$/.test(line));
  for (const id of ids.filter((candidate) => !clients || clients.has(candidate)).slice(0, MAX_WINDOWS)) {
    let title = '';
    try { title = (await exec(xdotool('getwindowname', id))).stdout.trim(); } catch { continue; }
    const { identity, pid } = await linuxProcess(exec, id);
    if (!identity || isFrame(identity)) continue;
    out.push({ id, title, app: identity.name || identity.exe || '', focused: id === active, identity, ...(pid === undefined ? {} : { pid }) });
  }
  return out;
}

const activeWindow = async (exec: Exec): Promise<string> => (await exec(xdotool('getactivewindow')).catch(() => ({ stdout: '' }))).stdout.trim();

/**
 * windowactivate asks the window manager (_NET_ACTIVE_WINDOW): with none running, as on a bare X
 * server, it does nothing. The fallback maps, raises and focuses the window directly. Either way the
 * result is read back, and a window that is still not active is an error, not a silent success.
 */
async function linuxFocus(exec: Exec, id: string): Promise<boolean> {
  try { await exec(xdotool('windowactivate', '--sync', id)); } catch { /* handled below */ }
  if (await activeWindow(exec) === id) return true;
  for (const step of ['windowmap', 'windowraise', 'windowfocus']) {
    try { await exec(xdotool(step, '--sync', id)); } catch { /* the check below says whether it worked */ }
  }
  if (await activeWindow(exec) === id) return true;
  throw new Error('The window did not become active.');
}

const numberAfter = (text: string, label: RegExp): number | null => {
  const match = text.match(label);
  return match ? Number(match[1]) : null;
};

/**
 * The window's rectangle in X11 pixels, frame included. xwininfo gives the absolute position of the
 * client area (xdotool getwindowgeometry adds the frame's offset twice under a reparenting window
 * manager, so it is only the fallback); _NET_FRAME_EXTENTS adds the title bar and the borders the
 * window manager draws around it. An unmapped (minimised) window has no rectangle.
 */
async function linuxBounds(exec: Exec, id: string): Promise<WindowBounds | null> {
  let rect: WindowBounds | null = null;
  const info = await tryTool(exec, { file: 'xwininfo', args: ['-id', id] });
  if (info !== null) {
    if (/Map State:\s*Is(UnMapped|Unviewable)/.test(info)) return null;
    const x = numberAfter(info, /Absolute upper-left X:\s*(-?\d+)/);
    const y = numberAfter(info, /Absolute upper-left Y:\s*(-?\d+)/);
    const width = numberAfter(info, /\n\s*Width:\s*(\d+)/);
    const height = numberAfter(info, /\n\s*Height:\s*(\d+)/);
    if (x !== null && y !== null && width !== null && height !== null) rect = { x, y, width, height };
  }
  if (!rect) {
    const shell = await tryTool(exec, xdotool('getwindowgeometry', '--shell', id));
    if (shell === null) return null;
    const read = (name: string) => numberAfter(shell, new RegExp(`^${name}=(-?\\d+)$`, 'm'));
    const [x, y, width, height] = [read('X'), read('Y'), read('WIDTH'), read('HEIGHT')];
    if (x === null || y === null || width === null || height === null) return null;
    rect = { x, y, width, height };
  }
  const extents = await tryTool(exec, { file: 'xprop', args: ['-id', id, '_NET_FRAME_EXTENTS'] });
  const sides = extents?.match(/=\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)/);
  if (sides) {
    const [left, right, top, bottom] = sides.slice(1, 5).map(Number) as [number, number, number, number];
    rect = { x: rect.x - left, y: rect.y - top, width: rect.width + left + right, height: rect.height + top + bottom };
  }
  return boundsOf(rect) ?? null;
}

/** The managed windows from the bottom of the stack to its top (_NET_CLIENT_LIST_STACKING), as decimal ids; null when unreadable. */
export function parseClientStacking(out: string | null): string[] | null {
  const listed = out?.match(/^_NET_CLIENT_LIST_STACKING\(WINDOW\): window id #(.*)$/m)?.[1];
  if (listed === undefined) return null;
  const ids = (listed.match(/0x[0-9a-fA-F]{1,8}/g) ?? []).map((hex) => String(Number.parseInt(hex, 16)));
  return ids.length ? ids : null;
}

/**
 * The window under X11 pixel (`x`, `y`): the topmost managed, visible and titled window
 * whose frame holds it. X11 has no "window at a point" short of moving the pointer there
 * (`xdotool getmouselocation`), which would hover, or focus under focus-follows-mouse, before the
 * verdict. Untitled windows are skipped as the window list skips them: Timon's ghost pointer sheet
 * is one, click-through and covering the display. Null when the stacking order cannot be read (no
 * xprop, no window manager publishing it); an empty title when no window holds the point.
 */
async function linuxWindowAt(exec: Exec, x: number, y: number): Promise<WindowAt | null> {
  const stack = parseClientStacking(await tryTool(exec, { file: 'xprop', args: ['-root', '_NET_CLIENT_LIST_STACKING'] }));
  if (!stack) return null;
  const found = await tryTool(exec, xdotool('search', '--onlyvisible', '--name', '.'));
  if (found === null) return null;
  const visible = new Set(found.split('\n').map((line) => line.trim()).filter((line) => /^\d{1,20}$/.test(line)));
  for (const id of stack.reverse().filter((candidate) => visible.has(candidate)).slice(0, MAX_WINDOWS)) {
    const rect = await linuxBounds(exec, id);
    if (!rect || x < rect.x || y < rect.y || x >= rect.x + rect.width || y >= rect.y + rect.height) continue;
    const title = await tryTool(exec, xdotool('getwindowname', id));
    if (title === null) return null;
    const pid = await linuxWindowPid(exec, id);
    return pid === undefined ? { title: title.trim() } : { title: title.trim(), pid };
  }
  return { title: '' };
}

// ── Per-OS entry points ────────────────────────────────────────────────────

/** A point of the virtual desktop, in points: the coordinates Electron gives the displays in. */
export interface ScreenPoint { x: number; y: number }

/** The top-level window at a point: its title ('' when no window is there) and its owning process when known. */
export interface WindowAt { title: string; pid?: number }

/** A script's or the helper's answer `{ title, pid? }`, or null when it is nothing readable. */
function windowAtOf(value: unknown): WindowAt | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.title !== 'string') return null;
  const pid = pidOf(raw.pid);
  return pid === undefined ? { title: raw.title } : { title: raw.title, pid };
}

/** A script's answer `{ title }`: the title, or null when the script printed nothing readable. */
function titleOf(stdout: string): string | null {
  const value = parseJson(stdout);
  if (!value || typeof value !== 'object') return null;
  const title = (value as Record<string, unknown>).title;
  return typeof title === 'string' ? title : null;
}

/**
 * The top-level window a click at `point` reaches (an empty title when no window is there), null when
 * the system cannot tell. `scaleFactor` turns points into the physical pixels Windows (once DPI-aware)
 * and X11 work in; macOS answers in points.
 */
export async function readWindowAt(platform: InputPlatform, exec: Exec, point: ScreenPoint, scaleFactor: number): Promise<WindowAt | null> {
  const scale = scaleFactor > 0 ? scaleFactor : 1;
  const px = { x: Math.round(point.x * scale), y: Math.round(point.y * scale) };
  try {
    if (platform === 'darwin') {
      const answer = await helperCall(exec, 'window_at', { x: point.x, y: point.y });
      return windowAtOf(answer ?? parseJson((await exec(macCommand(MAC_WINDOW_AT_SCRIPT, [point.x, point.y]))).stdout));
    }
    if (platform === 'win32') return windowAtOf(parseJson((await exec(windowsQueryCommand({ q: 'at', x: px.x, y: px.y }))).stdout));
    return await linuxWindowAt(exec, px.x, px.y);
  } catch (error) {
    if (process.env.TIMON_COMPUTER_USE_DEBUG === '1') console.error(`[computer-use] reading the window under a point failed: ${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)}`);
    return null;
  }
}

/**
 * macOS: the AXTitle of window `id` (`<pid>:<CGWindowID>`), the window an accessibility action
 * touches. The window list names it from the window server, which only gives titles under Screen
 * Recording; null elsewhere, or when it cannot be read.
 */
export async function readAccessibilityTitle(platform: InputPlatform, exec: Exec, id: string): Promise<string | null> {
  if (platform !== 'darwin') return null;
  const [pid, number] = id.split(':').map(Number);
  if (!Number.isInteger(pid) || !Number.isInteger(number)) return null;
  try {
    // The helper has no title command: the root of the window's tree is the window, and its name is its AXTitle first.
    const answer = await helperCall(exec, 'a11y_tree', { windowId: id, maxDepth: 1, maxNodes: 1 });
    if (answer) return rootName(answer);
    return titleOf((await exec(macCommand(MAC_WINDOW_TITLE_SCRIPT, [pid, number]))).stdout);
  } catch { return null; }
}

/** The name of the window element in a helper `a11y_tree` answer, or null when it holds none. */
function rootName(answer: Record<string, unknown>): string | null {
  const nodes = Array.isArray(answer.nodes) ? answer.nodes as unknown[] : [];
  const root = nodes.find((node) => !!node && typeof node === 'object' && !String((node as Record<string, unknown>).path ?? '').includes('.'));
  const name = root ? (root as Record<string, unknown>).name : undefined;
  return typeof name === 'string' ? name : null;
}

/** The window in front: its application (null when the system cannot tell), its title ('' when unreadable) and its owning process when known. */
export interface ForegroundWindow { app: AppIdentity | null; title: string; pid?: number }

/** A script's or the helper's answer: the application, and the title and process beside it. */
function foregroundOf(value: unknown): ForegroundWindow {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const pid = pidOf(raw.pid);
  return { app: identityOf(value), title: str(raw.title), ...(pid === undefined ? {} : { pid }) };
}

/** The window in front, read in one go: the allowed applications are judged on its application, the Timon page guard on its title. */
export async function readForegroundWindow(platform: InputPlatform, exec: Exec): Promise<ForegroundWindow> {
  try {
    if (platform === 'darwin') {
      const answer = await helperCall(exec, 'foreground');
      return foregroundOf(answer ?? parseJson((await exec(macCommand(MAC_FOREGROUND_SCRIPT))).stdout));
    }
    if (platform === 'win32') return foregroundOf(parseJson((await exec(windowsQueryCommand({ q: 'foreground' }))).stdout));
    // Without a window manager there is no active window: the window holding the input focus is the next best.
    let active = (await exec(xdotool('getactivewindow')).catch(() => ({ stdout: '' }))).stdout.trim();
    if (!/^\d+$/.test(active)) active = (await exec(xdotool('getwindowfocus'))).stdout.trim();
    if (!/^\d+$/.test(active)) return { app: null, title: '' };
    const { identity: app, pid } = await linuxProcess(exec, active);
    let title = '';
    try { title = (await exec(xdotool('getwindowname', active))).stdout.trim(); } catch { /* untitled */ }
    return { app, title, ...(pid === undefined ? {} : { pid }) };
  } catch (error) {
    // Diagnostic mode only: a null here becomes a refusal ("could not be read"), which said nothing about why.
    if (process.env.TIMON_COMPUTER_USE_DEBUG === '1') console.error(`[computer-use] reading the foreground application failed: ${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)}`);
    return { app: null, title: '' };
  }
}

/** The application in front, or null when the system cannot tell. */
export async function readForegroundApp(platform: InputPlatform, exec: Exec): Promise<AppIdentity | null> {
  return (await readForegroundWindow(platform, exec)).app;
}

async function entries(platform: InputPlatform, exec: Exec): Promise<WindowEntry[]> {
  if (platform === 'darwin') {
    const answer = await helperCall(exec, 'list_windows');
    if (answer) return entriesOf(answer.windows);
    const { stdout } = await exec(macCommand(MAC_LIST_SCRIPT));
    // CI diagnostics only (TIMON_COMPUTER_USE_DEBUG=1): an empty list on a runner said nothing about why.
    if (process.env.TIMON_COMPUTER_USE_DEBUG === '1') console.error(`[computer-use] macOS window list: ${stdout.length} bytes: ${stdout.slice(0, 400)}`);
    return entriesOf(parseJson(stdout));
  }
  if (platform === 'win32') return entriesOf(parseJson((await exec(windowsQueryCommand({ q: 'windows' }))).stdout));
  return linuxWindows(exec);
}

/** The open windows with their application and process, front to back. */
export async function listWindowEntries(platform: InputPlatform, exec: Exec): Promise<WindowEntry[]> {
  return entries(platform, exec);
}

/** The open windows, front to back as far as the system says. */
export async function listWindows(platform: InputPlatform, exec: Exec): Promise<WindowInfo[]> {
  return (await entries(platform, exec)).map(({ id, title, app, focused }) => ({ id, title, app, focused }));
}

/** Window `id`, or the window in front when `id` is null; null when there is no such window. */
export async function findWindow(platform: InputPlatform, exec: Exec, id: string | null): Promise<WindowEntry | null> {
  const all = await entries(platform, exec);
  return (id === null ? all.find((entry) => entry.focused) : all.find((entry) => entry.id === id)) ?? null;
}

/**
 * The window's rectangle in points of the virtual desktop, or null when the system has none to give
 * (minimised, gone). `scaleFactor` turns the X11 pixels of Linux into points; macOS and Windows answer in points.
 */
export async function windowBounds(platform: InputPlatform, exec: Exec, entry: WindowEntry, scaleFactor: number): Promise<WindowBounds | null> {
  if (platform === 'darwin') return entry.bounds ?? null;
  if (platform === 'win32') return boundsOf(parseJson((await exec(windowsQueryCommand({ q: 'rect', id: entry.id }))).stdout)) ?? null;
  const pixels = await linuxBounds(exec, entry.id);
  if (!pixels) return null;
  const scale = scaleFactor > 0 ? scaleFactor : 1;
  return { x: pixels.x / scale, y: pixels.y / scale, width: pixels.width / scale, height: pixels.height / scale };
}

/** The application owning window `id`, or null when no such window is open. */
export async function windowApp(platform: InputPlatform, exec: Exec, id: string): Promise<AppIdentity | null> {
  return (await entries(platform, exec)).find((entry) => entry.id === id)?.identity ?? null;
}

/** Brings window `id` forward. Resolves false when the system did not (Windows reports it). */
export async function focusWindow(platform: InputPlatform, exec: Exec, id: string): Promise<boolean> {
  if (platform === 'darwin') {
    const [pid, number] = id.split(':').map(Number);
    if (!Number.isInteger(pid) || !Number.isInteger(number)) return false;
    let answer: Record<string, unknown> | null;
    // The helper names a window nobody has as an error; the script said 'gone' for it.
    try { answer = await helperCall(exec, 'focus_window', { id }); }
    catch (error) { if (error instanceof MacHelperError && error.code === 'window_not_found') return false; throw error; }
    if (answer) return answer.state !== 'gone';
    return (await exec(macCommand(MAC_FOCUS_SCRIPT, [pid, number]))).stdout.trim() !== 'gone';
  }
  if (platform === 'win32') {
    const answer = parseJson((await exec(windowsQueryCommand({ q: 'focus', id }))).stdout) as { ok?: unknown } | undefined;
    return answer?.ok === true;
  }
  return linuxFocus(exec, id);
}

// ── The allowed applications ───────────────────────────────────────────────

/** Case and a trailing ".exe" never matter: "Notepad", "notepad.exe" and "NOTEPAD.EXE" are one name. */
const normalize = (value: string): string => value.trim().toLowerCase().replace(/\.exe$/, '');

type AllowedEntry = string | { app: string; mode: ComputerUseMode };

/**
 * "All applications", as the daemon sends it: every application is allowed, the unlisted ones in
 * `mode`, except `excluded`, which always wins, an explicit entry included.
 */
export interface AllAppsScope { mode: ComputerUseMode; excluded: readonly string[] }

const namesOf = (app: AppIdentity): string[] => [app.bundle, app.name, app.exe].filter((name): name is string => !!name).map(normalize);

/** Whether `excluded` names this application by any of its three names. */
export function isAppExcluded(app: AppIdentity | null, excluded: readonly string[]): boolean {
  if (!app) return false;
  const names = namesOf(app);
  return excluded.some((entry) => { const wanted = normalize(entry); return !!wanted && names.includes(wanted); });
}

/**
 * How the list allows this application: the mode of the entries that name it (any of its three names),
 * or null when none does. An empty or absent list allows nothing. When two entries name the same
 * application with different modes, the stricter one wins (background, then virtual, then foreground).
 *
 * With `everything` ("All applications"), an excluded application is refused whatever the list says,
 * a listed one keeps its mode and any other takes the scope's mode. An unreadable application is
 * still refused.
 */
export function appMode(
  app: AppIdentity | null, allowed: readonly AllowedEntry[], fallback: ComputerUseMode = 'foreground', everything: AllAppsScope | null = null,
): ComputerUseMode | null {
  if (!app) return null;
  if (everything && isAppExcluded(app, everything.excluded)) return null;
  const names = namesOf(app);
  let found: ComputerUseMode | null = null;
  for (const entry of allowed) {
    const { app: listed, mode } = typeof entry === 'string' ? { app: entry, mode: fallback } : entry;
    const wanted = normalize(listed);
    if (!wanted || !names.includes(wanted)) continue;
    found = found ? stricterComputerUseMode(found, mode) : mode;
  }
  return found ?? everything?.mode ?? null;
}

/** The list is explicit: an empty or absent one allows nothing. Any of the app's three names may be listed, in any mode. */
export function isAppAllowed(app: AppIdentity | null, allowed: readonly AllowedEntry[], everything: AllAppsScope | null = null): boolean {
  return appMode(app, allowed, 'foreground', everything) !== null;
}

/** How an application is named in a refusal: what the agent can read back into the list. */
export function describeApp(app: AppIdentity | null): string {
  if (!app) return 'unknown';
  const detail = [app.bundle, app.exe].filter((part) => part && part !== app.name);
  return `${app.name || app.exe || app.bundle}${detail.length ? ` (${detail.join(', ')})` : ''}`;
}
