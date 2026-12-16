/**
 * Cua Driver as the engine of the computer-use service: what Timon's commands become as Cua tool calls,
 * and what Cua's answers become as Timon's shapes (windows, accessibility trees, captures).
 *
 * Nothing here decides who may act: the service judges applications, the stop bar, the locked screen and
 * the journal before it calls anything in this file. Nothing here imports Electron or touches a socket;
 * the session is a port, so tests run with a scripted one.
 *
 * Addressing. A Timon window id is Cua's integer `window_id` as text. An element id is
 * `<windowId>#<row>`, the row being the `[N]` of the last read of that window by this session: the Cua
 * token `<snapshot_id>:<row>` is rebuilt from the snapshot id the engine keeps for the window, so a
 * window read again by someone else makes the old ids refuse (`a11y_element_stale`) instead of acting on
 * the wrong element. Pixels are the pixels of the last Cua capture of the window (`get_window_state`),
 * which is exactly the space Cua's `x`/`y` use: no conversion.
 */
import { ComputerCommandError } from './computer-use-protocol.js';
import { CuaError, type CuaToolResult } from './computer-use-cua.js';
import type { A11yAction, A11yBounds, A11yNode, A11yRawNode, A11yRole, A11yTree } from './computer-use-a11y.js';
import { A11Y_ROLES } from './computer-use-a11y.js';
import { selectMarks, type ScreenMark } from './computer-use-marks.js';
import type { DrawnMark } from './computer-use-marks-draw.js';
import type { AppIdentity, WindowBounds, WindowEntry } from './computer-use-windows.js';

/** What the engine needs of a Cua session: `CuaSession` satisfies it, tests script it. */
export interface CuaSessionPort {
  call(tool: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<CuaToolResult>;
  end(): Promise<void>;
}

/** What the service needs of the Cua client: `CuaClient` satisfies it. */
export interface CuaPort {
  /** Resolves once the driver is found, current, telemetry-free and answering; rejects with a `CuaError`. */
  ready(): Promise<unknown>;
  session(missionId: string, agentName?: string): CuaSessionPort;
}

/** The refusal Cua gives when the screen cannot be used: the service turns it into `computer_screen_locked`. */
export const CUA_SCREEN_LOCKED = 'screen_locked';

export interface CuaWindow {
  /** Timon's id: Cua's `window_id` as text. */
  id: string;
  windowId: number;
  pid: number;
  app: string;
  title: string;
  bounds?: WindowBounds;
  onScreen: boolean;
  /** Higher is nearer the front; null when the driver cannot tell. */
  z: number | null;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** `list_windows` → windows, normal ones only (a window-sharing indicator is not an application's window). */
export function parseCuaWindows(data: Record<string, unknown> | null): CuaWindow[] {
  const list = Array.isArray(data?.windows) ? data.windows : [];
  const out: CuaWindow[] = [];
  for (const item of list) {
    const w = record(item);
    const windowId = num(w?.window_id);
    const pid = num(w?.pid);
    if (!w || windowId === undefined || pid === undefined || w.kind === 'window_sharing_indicator') continue;
    const b = record(w.bounds);
    const bounds = b && [b.x, b.y, b.width, b.height].every((n) => typeof n === 'number') ? { x: b.x as number, y: b.y as number, width: b.width as number, height: b.height as number } : undefined;
    out.push({ id: String(windowId), windowId, pid, app: text(w.app_name), title: text(w.title), ...(bounds ? { bounds } : {}), onScreen: w.is_on_screen === true && w.on_current_space !== false, z: num(w.z_index) ?? null });
  }
  return out;
}

/** The window in front: the highest `z_index` among those on screen. Null when none is, or the order is unknown. */
export function frontCuaWindow(windows: readonly CuaWindow[]): CuaWindow | null {
  let best: CuaWindow | null = null;
  for (const w of windows) {
    if (!w.onScreen || w.z === null) continue;
    if (!best || (w.z > (best.z ?? -1))) best = w;
  }
  return best;
}

/** What `list_apps` knows of a process: the names the allowed-applications list may use for it. */
export interface CuaAppInfo { bundle?: string; name?: string }

export function parseCuaApps(data: Record<string, unknown> | null): Map<number, CuaAppInfo> {
  const out = new Map<number, CuaAppInfo>();
  for (const item of Array.isArray(data?.apps) ? data.apps : []) {
    const a = record(item);
    const pid = num(a?.pid);
    if (!a || pid === undefined || a.running === false) continue;
    out.set(pid, { ...(text(a.bundle_id) ? { bundle: text(a.bundle_id) } : {}), ...(text(a.name) ? { name: text(a.name) } : {}) });
  }
  return out;
}

/**
 * Every spelling the list may use: the localized name the window shows, the bundle id, and the app's own
 * name (`Calculator` for a window that says `Calculatrice`), which `AppIdentity` keeps as `exe`.
 */
export function cuaIdentity(window: CuaWindow, apps: ReadonlyMap<number, CuaAppInfo>): AppIdentity {
  const info = apps.get(window.pid);
  return {
    name: window.app,
    ...(info?.bundle ? { bundle: info.bundle } : {}),
    ...(info?.name && info.name !== window.app ? { exe: info.name } : {}),
  };
}

export function cuaEntry(window: CuaWindow, apps: ReadonlyMap<number, CuaAppInfo>, focused: boolean): WindowEntry {
  return { id: window.id, title: window.title, app: window.app, focused, identity: cuaIdentity(window, apps), pid: window.pid, ...(window.bounds ? { bounds: window.bounds } : {}) };
}

// ── Refusals ────────────────────────────────────────────────────────────────

/** Typed refusal for Cua's X11 background-keyboard limit: fixed text, so nothing typed can echo back. Timon never switches to the foreground by itself. */
export const BACKGROUND_KEYBOARD_MESSAGE = 'Typing and keys in the background are not available on this X11 desktop (the driver has no virtual keyboard: /dev/uinput is not usable). Press the elements with a11y_action or the click on an element, or set a text field with a11y_action set_value. The person can enable background typing once in the Computer use card.';

const STALE = /stale|snapshot|expired|token/i;

/**
 * A Cua failure as a command error. The driver's own refusal code stays in the error's `code`
 * (`cua_<refusal>`), so the journal shows why Cua said no; a key, a text or an element label never
 * reaches the message (Cua's text can echo what was typed).
 */
export function cuaCommandError(error: unknown, fallback: string, lockedMessage: string): ComputerCommandError {
  if (error instanceof ComputerCommandError) return error;
  if (!(error instanceof CuaError)) return new ComputerCommandError(fallback, 502, 'cua_failed');
  const { refusal, degradedReason } = error.detail;
  if (degradedReason === CUA_SCREEN_LOCKED || refusal === CUA_SCREEN_LOCKED) return new ComputerCommandError(lockedMessage, 409, 'computer_screen_locked');
  switch (error.code) {
    case 'absent': return new ComputerCommandError('Cua Driver is not installed.', 503, 'cua_absent');
    case 'version': return new ComputerCommandError('The installed Cua Driver is too old for Timon: update it.', 503, 'cua_version');
    case 'timeout': return new ComputerCommandError('Cua Driver did not answer in time.', 504, 'cua_timeout');
    case 'daemon_lost': return new ComputerCommandError('Cua Driver is not reachable.', 502, 'cua_daemon_lost');
    case 'protocol': return new ComputerCommandError(fallback, 502, 'cua_protocol');
    case 'refused': break;
  }
  if (/background[ _]keyboard|uinput|virtual master keyboard/i.test(`${refusal ?? ''} ${error.message}`)) {
    return new ComputerCommandError(BACKGROUND_KEYBOARD_MESSAGE, 409, 'computer_background_keyboard_unavailable');
  }
  if (refusal && /window.*not_found|not_found.*window/.test(refusal)) return new ComputerCommandError('No open window has this id.', 404, 'window_not_found');
  if (refusal && STALE.test(refusal)) return new ComputerCommandError('That element or window no longer exists: read the tree again with a11y_tree.', 409, 'a11y_element_stale');
  const code = refusal ? `cua_${refusal.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 60)}` : 'cua_refused';
  return new ComputerCommandError(`${fallback}${degradedReason ? ` (${degradedReason})` : ''}`, 502, code);
}

// ── Accessibility trees ─────────────────────────────────────────────────────

const ROLE_SET: ReadonlySet<string> = new Set(A11Y_ROLES);
/** AX roles whose name differs from the lower-cased one Timon uses. */
const ROLE_ALIASES: Record<string, A11yRole> = {
  textfield: 'textfield', textarea: 'textarea', checkbox: 'checkbox', radiobutton: 'radio', popupbutton: 'combobox', combobox: 'combobox',
  menubaritem: 'menuitem', menuitem: 'menuitem', tabgroup: 'tablist', statictext: 'text', outline: 'list', scrollarea: 'group',
};

export function cuaRole(role: string): A11yRole {
  const lower = role.replace(/^AX/, '').toLowerCase();
  return ROLE_ALIASES[lower] ?? (ROLE_SET.has(lower) ? lower as A11yRole : 'other');
}

const ACTION_NAMES: Record<string, string> = {
  AXPress: 'press', AXShowMenu: 'show_menu', AXPick: 'select', AXConfirm: 'press', AXOpen: 'press', AXIncrement: 'press', AXDecrement: 'press', AXScrollToVisible: 'scroll_into_view',
};

/** Cua's AX action names, as Timon's `a11y_action` knows them. Anything Cua lists that Timon has no name for is dropped. */
function timonActions(actions: unknown, settable: boolean): string[] {
  const out = new Set<string>();
  for (const a of Array.isArray(actions) ? actions : []) {
    const mapped = ACTION_NAMES[String(a)];
    if (mapped) out.add(mapped);
  }
  if (settable) out.add('set_value');
  return [...out];
}

/** The roles whose value `set_value` writes. */
const SETTABLE_ROLES: ReadonlySet<A11yRole> = new Set(['textfield', 'textarea', 'combobox', 'slider', 'checkbox']);

const TEXT_CAP = 200;
const cap = (s: string): string => (s.length > TEXT_CAP ? `${s.slice(0, TEXT_CAP)}…` : s);

export interface CuaRead {
  snapshotId: string;
  tree: A11yTree;
  /** Raw rows, kept for the next read to answer "unchanged" without sending them again. */
  truncated: boolean;
}

/** The structured `elements` of a `get_window_state` answer as Timon's tree. Bounds are screen points. */
export function cuaTree(window: Pick<CuaWindow, 'id' | 'title' | 'app'>, data: Record<string, unknown>): CuaRead | null {
  const snapshotId = text(data.snapshot_id);
  if (!snapshotId) return null;
  const rows = Array.isArray(data.elements) ? data.elements : [];
  const nodes: A11yNode[] = [];
  const idOf = (index: number): string => `${window.id}#${index}`;
  for (const item of rows) {
    const e = record(item);
    const index = num(e?.element_index);
    if (!e || index === undefined) continue;
    const f = record(e.frame);
    const bounds: A11yBounds | undefined = f && [f.x, f.y, f.w, f.h].every((n) => typeof n === 'number')
      ? { x: f.x as number, y: f.y as number, width: f.w as number, height: f.h as number } : undefined;
    const parent = num(e.parent_index);
    const value = text(e.value);
    const role = cuaRole(text(e.role));
    nodes.push({
      id: idOf(index),
      parent: parent === undefined ? null : idOf(parent),
      depth: num(e.depth) ?? 0,
      role,
      name: cap(text(e.label) || text(e.title)),
      ...(value ? { value: cap(value) } : {}),
      enabled: e.enabled !== false,
      ...(e.focused === true ? { focused: true } : {}),
      ...(bounds ? { bounds } : {}),
      actions: timonActions(e.actions, SETTABLE_ROLES.has(role)),
    });
  }
  const truncated = data.truncated === true;
  return { snapshotId, truncated, tree: { window: { id: window.id, title: text(data.window_title) || window.title, app: window.app }, truncated, nodes } };
}

/** A numbered element: the mark, and the row of the Cua read it came from (its token is `<snapshot_id>:<row>`). */
export interface CuaMark extends ScreenMark { row: number }

/**
 * The elements of a read to number. Cua's tree is flat with parent indices, so the hierarchical paths the
 * selection clips by are rebuilt from them; the mark's id goes back to the `<windowId>#<row>` form `a11y_action`
 * takes. `area` is the window's rectangle in screen points, the space of the elements' frames.
 */
export function cuaMarkSelection(windowId: string, tree: A11yTree, area: A11yBounds, max: number): CuaMark[] {
  const parentOf = new Map<string, string | null>();
  for (const n of tree.nodes) parentOf.set(n.id, n.parent);
  const rowOf = (id: string): string => id.slice(id.indexOf('#') + 1);
  const paths = new Map<string, string>();
  const pathOf = (id: string, depth = 0): string => {
    const known = paths.get(id);
    if (known !== undefined) return known;
    const parent = parentOf.get(id);
    const path = parent && depth < 200 && parentOf.has(parent) ? `${pathOf(parent, depth + 1)}.${rowOf(id)}` : rowOf(id);
    paths.set(id, path);
    return path;
  };
  const raw: A11yRawNode[] = tree.nodes.map((n) => ({
    path: pathOf(n.id), role: n.role, name: n.name, enabled: n.enabled, actions: n.actions, ...(n.bounds ? { bounds: n.bounds } : {}),
  }));
  return selectMarks(raw, { windowId, area, max }).map((mark) => {
    const row = Number(mark.id.slice(mark.id.lastIndexOf('.') + 1).replace(/^.*#/, ''));
    return { ...mark, id: `${windowId}#${row}`, row };
  });
}

/** Marks in the pixels of a capture of the window: its rectangle (points) scaled to the picture's size. */
export function cuaMarkPixels(marks: readonly ScreenMark[], window: A11yBounds, picture: { width: number; height: number }): DrawnMark[] {
  const kx = picture.width / window.width;
  const ky = picture.height / window.height;
  return marks.map((m) => ({
    n: m.n, x: Math.round((m.bounds.x - window.x) * kx), y: Math.round((m.bounds.y - window.y) * ky),
    w: Math.max(1, Math.round(m.bounds.width * kx)), h: Math.max(1, Math.round(m.bounds.height * ky)),
  }));
}

/**
 * The actionable element of a read that holds a point of the window's own pixels (the smallest one when they
 * nest), as its row. `tree` is the read in those pixels already. Used on Linux, where the driver's own pixel
 * mapping is off on windows with client-side decorations: the element's token does not depend on it.
 */
export function cuaElementAt(tree: A11yTree, x: number, y: number): number | null {
  let best: { row: number; area: number } | null = null;
  for (const n of tree.nodes) {
    const b = n.bounds;
    if (!b || !n.enabled || b.width <= 0 || b.height <= 0) continue;
    if (!n.actions.some((a) => a !== 'set_value' && a !== 'scroll_into_view')) continue;
    if (x < b.x || y < b.y || x >= b.x + b.width || y >= b.y + b.height) continue;
    const row = cuaRow(n.id.slice(n.id.indexOf('#') + 1));
    if (row === null) continue;
    const area = b.width * b.height;
    if (!best || area < best.area) best = { row, area };
  }
  return best ? best.row : null;
}

/** `<windowId>#<row>` → the row, or null for an id that is not this engine's. */
export function cuaRow(path: string): number | null {
  return /^\d{1,6}$/.test(path) ? Number(path) : null;
}

export const cuaToken = (snapshotId: string, row: number): string => `${snapshotId}:${row}`;

/** Timon's `a11y_action` as the Cua call that does it, or null when Cua has no equivalent. */
export function cuaElementCall(action: A11yAction, token: string, value: string | undefined): { tool: string; args: Record<string, unknown> } | null {
  switch (action) {
    case 'press': return { tool: 'click', args: { element_token: token } };
    case 'show_menu': return { tool: 'click', args: { element_token: token, action: 'show_menu' } };
    case 'select': return { tool: 'click', args: { element_token: token, action: 'pick' } };
    case 'set_value': return { tool: 'set_value', args: { element_token: token, value: value ?? '' } };
    case 'expand': case 'collapse': return { tool: 'click', args: { element_token: token, action: 'press' } };
    case 'focus': case 'scroll_into_view': return null;
  }
}

// ── Keys ────────────────────────────────────────────────────────────────────

const MODIFIERS: Record<string, string> = { cmd: 'cmd', command: 'cmd', super: 'cmd', meta: 'cmd', win: 'cmd', ctrl: 'ctrl', control: 'ctrl', shift: 'shift', alt: 'option', option: 'option', opt: 'option', fn: 'fn' };
const KEY_NAMES: Record<string, string> = { enter: 'return', backspace: 'delete', esc: 'escape', pgup: 'pageup', pgdn: 'pagedown', pageup: 'pageup', pagedown: 'pagedown' };

/** `cmd+shift+a` → one `press_key` call's arguments: the modifiers, and the key that ends the chord. */
export function cuaKey(keys: string): { key: string; modifiers: string[] } | null {
  const parts = keys.split('+').map((p) => p.trim().toLowerCase()).filter(Boolean);
  const last = parts.pop();
  if (!last) return null;
  const modifiers: string[] = [];
  for (const p of parts) {
    const m = MODIFIERS[p];
    if (!m) return null;
    modifiers.push(m);
  }
  return { key: KEY_NAMES[last] ?? last, modifiers };
}

/** Wheel notches from Timon's pixel deltas: Cua scrolls by notch, the sign names the direction. */
export function cuaScroll(deltaX: number, deltaY: number): { direction: 'up' | 'down' | 'left' | 'right'; amount: number } | null {
  const vertical = Math.abs(deltaY) >= Math.abs(deltaX);
  const delta = vertical ? deltaY : deltaX;
  if (!delta) return null;
  const amount = Math.min(50, Math.max(1, Math.round(Math.abs(delta) / 100)));
  return { direction: vertical ? (delta > 0 ? 'down' : 'up') : (delta > 0 ? 'right' : 'left'), amount };
}

/** The capture of a window as `get_window_state` returned it. */
export interface CuaCapture { data: Buffer; mimeType: string; width: number; height: number; captureId?: string }

export function cuaCapture(result: CuaToolResult): CuaCapture | null {
  const data = result.data;
  const b64 = typeof data?.screenshot_png_b64 === 'string' ? data.screenshot_png_b64 : result.images[0]?.data;
  const width = num(data?.screenshot_width);
  const height = num(data?.screenshot_height);
  if (!b64 || width === undefined || height === undefined) return null;
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length === 0) return null;
  return { data: buffer, mimeType: text(data?.screenshot_mime_type) || result.images[0]?.mimeType || 'image/png', width, height, ...(text(data?.capture_id) ? { captureId: text(data?.capture_id) } : {}) };
}

/** An installed or running application, as `list_apps` names it. */
export interface CuaAppEntry { name: string; bundle?: string; path?: string; pid?: number; running: boolean }

/** The application `spec` designates: its bundle id, its name (any case), its `.app` path or that path's name. */
export function cuaFindApp(data: Record<string, unknown> | null, spec: string): CuaAppEntry | null {
  const wanted = spec.trim().toLowerCase();
  if (!wanted) return null;
  for (const item of Array.isArray(data?.apps) ? data.apps : []) {
    const a = record(item);
    if (!a) continue;
    const name = text(a.name);
    const bundle = text(a.bundle_id);
    const path = text(a.launch_path);
    const file = path.split(/[\\/]/).pop()?.replace(/\.app$/i, '') ?? '';
    if ([bundle, name, path, file].some((one) => one && one.toLowerCase() === wanted)) {
      const pid = num(a.pid);
      return { name, ...(bundle ? { bundle } : {}), ...(path ? { path } : {}), ...(pid !== undefined ? { pid } : {}), running: a.running === true };
    }
  }
  return null;
}

/**
 * What `launch_app` is given to start an application `cuaFindApp` found. Cua resolves a bundle identifier on macOS
 * and Windows only: on Linux it ignores one (a desktop entry's id such as `org.gnome.Calculator`) and refuses a call
 * that carries nothing else. There, the launch path `list_apps` gave is what Cua asks to be sent back, else the name.
 */
export function cuaLaunchArgs(found: CuaAppEntry, platform: NodeJS.Platform): Record<string, string> {
  if (platform === 'linux') return found.path ? { launch_path: found.path } : { name: found.name };
  const aumid = cuaPackagedAumid(found, platform);
  if (aumid) return { aumid };
  return found.bundle ? { bundle_id: found.bundle } : { name: found.path ?? found.name };
}

const APPS_FOLDER = /^shell:appsfolder\\+([^\\!]+![^\\!]+)$/i;

/**
 * The application user model id (`<PackageFamilyName>!<AppId>`) of a Windows Store application, or null for any
 * other one. Cua's `list_apps` gives a packaged app's family name alone as its `bundle_id`, which `launch_app`
 * takes for a file name: Explorer then opens a folder of that name and no application starts. The full id is
 * in its `launch_path`, `shell:appsFolder\<id>`, and Cua activates it through the activation manager when it is
 * sent as `aumid`, which also returns the real process.
 */
export function cuaPackagedAumid(found: CuaAppEntry, platform: NodeJS.Platform): string | null {
  if (platform !== 'win32') return null;
  const fromPath = found.path ? APPS_FOLDER.exec(found.path.trim())?.[1] : undefined;
  if (fromPath) return fromPath;
  return found.bundle && /^[^\\!]+![^\\!]+$/.test(found.bundle) ? found.bundle : null;
}

/**
 * The windows `launch_app` answered with, in `list_windows`'s shape. Cua on Windows leaves out the process and the
 * application of each window there: they are the launched process's.
 */
export function cuaLaunchedWindows(launched: Record<string, unknown> | null, pid: number | undefined, app: string): CuaWindow[] {
  const list = Array.isArray(launched?.windows) ? launched.windows : [];
  return parseCuaWindows({ windows: list.map((item) => {
    const w = record(item);
    if (!w) return item;
    return { ...w, ...(num(w.pid) === undefined && pid ? { pid } : {}), ...(!text(w.app_name) ? { app_name: app } : {}) };
  }) });
}
