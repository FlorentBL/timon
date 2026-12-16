/**
 * Computer use, screen side: what the daemon answers on `status`, and the
 * calls a person may make (status, stop, resume, setup).
 */

export interface ComputerStatus {
  /** An agent is controlling the mouse and keyboard right now. */
  active: boolean;
  /** The human stop is in force: agent commands are refused until a resume. */
  stopped: boolean;
  /** An agent's action was just refused because the screen is locked or asleep: it waits for the person. */
  screenLocked?: boolean;
}

const IDLE: ComputerStatus = { active: false, stopped: false };

/** Reads a `status` answer defensively: anything unexpected is "idle". */
export function parseComputerStatus(raw: unknown): ComputerStatus {
  if (!raw || typeof raw !== 'object') return IDLE;
  const body = raw as Record<string, unknown>;
  // The daemon may wrap the desktop's answer in `result`.
  const inner = body.result && typeof body.result === 'object' ? (body.result as Record<string, unknown>) : body;
  return { active: inner.active === true, stopped: inner.stopped === true, ...(inner.screenLocked === true ? { screenLocked: true } : {}) };
}

/** One status poll. Desktop absent, feature off, signed out: idle, never an error. */
export async function fetchComputerStatus(): Promise<ComputerStatus> {
  try {
    const r = await fetch('/api/ui/computer/status', { cache: 'no-store' });
    if (!r.ok) return IDLE;
    return parseComputerStatus(await r.json());
  } catch {
    return IDLE;
  }
}

/** The human stop / resume. Resolves true when the daemon accepted it. */
export async function sendComputerControl(command: 'stop' | 'resume'): Promise<boolean> {
  try {
    const r = await fetch(`/api/ui/computer/${command}`, { method: 'POST' });
    return r.ok;
  } catch {
    return false;
  }
}

export type ComputerCheck = 'ok' | 'missing' | 'unsupported';
export const COMPUTER_CHECK_KEYS = ['desktop', 'accessibility', 'screen', 'inputTool', 'session', 'a11y'] as const;
export type ComputerCheckKey = (typeof COMPUTER_CHECK_KEYS)[number];

/** What the setup card shows: one entry per prerequisite the desktop reported. */
export interface ComputerSetup {
  /** The desktop app answered. False in a browser, or when the app is closed. */
  reachable: boolean;
  platform: string;
  available: boolean;
  checks: Partial<Record<ComputerCheckKey, ComputerCheck>>;
  /** macOS: Screen Recording was just granted and only a restart makes it work. */
  needsRestart: boolean;
  /** The Cua Driver engine, when the desktop drives the computer through it: install state and, on macOS, its own grants. */
  cua?: ComputerCuaSetup | null;
  /** What drives the computer right now: Cua Driver when it answers, else the legacy scripts. Absent when unreachable. */
  engine?: ComputerEngine;
}

export type ComputerEngine = 'cua' | 'legacy';

/** What the desktop reports about Cua Driver. The grants are null where the system has none to give (Windows, Linux). */
export interface ComputerCuaSetup {
  installed: boolean;
  version: string | null;
  versionOk: boolean;
  updateAvailable: boolean;
  latestVersion: string | null;
  accessibility: boolean | null;
  screenRecording: boolean | null;
  /** False when macOS answers for another app (Timon) instead of Cua Driver. */
  ownerOk: boolean | null;
  ready: boolean;
  /** Why the engine could not be used at its last try (binary not found, too old, daemon that does not start). */
  problem: ComputerCuaProblem | null;
}

export type ComputerCuaProblemCode = 'absent' | 'version' | 'daemon_lost' | 'timeout' | 'refused' | 'protocol';

export interface ComputerCuaProblem {
  code: ComputerCuaProblemCode;
  /** The desktop's own sentence, in English: shown only where no translated line fits the code. */
  message: string;
  /** `absent`: the paths the desktop looked for the program at. */
  searched: string[];
}

const CUA_PROBLEM_CODES: ReadonlySet<string> = new Set<ComputerCuaProblemCode>(['absent', 'version', 'daemon_lost', 'timeout', 'refused', 'protocol']);

function parseCuaProblem(raw: unknown): ComputerCuaProblem | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.code !== 'string' || !CUA_PROBLEM_CODES.has(p.code)) return null;
  const searched = Array.isArray(p.searched) ? p.searched.filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 1024).slice(0, 12) : [];
  return { code: p.code as ComputerCuaProblemCode, message: typeof p.message === 'string' ? p.message.slice(0, 500) : '', searched };
}

function parseCuaSetup(raw: unknown): ComputerCuaSetup | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const flag = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
  const text = (v: unknown): string | null => (typeof v === 'string' && v.length <= 40 ? v : null);
  return {
    installed: c.installed === true,
    version: text(c.version),
    versionOk: c.versionOk === true,
    updateAvailable: c.updateAvailable === true,
    latestVersion: text(c.latestVersion),
    accessibility: flag(c.accessibility),
    screenRecording: flag(c.screenRecording),
    ownerOk: flag(c.ownerOk),
    ready: c.ready === true,
    problem: parseCuaProblem(c.problem),
  };
}

export const COMPUTER_UNREACHABLE: ComputerSetup = { reachable: false, platform: '', available: false, checks: { desktop: 'missing' }, needsRestart: false };

/** Reads a `status` answer for the setup card; anything unexpected reads as "desktop not reachable". */
export function parseComputerSetup(raw: unknown): ComputerSetup {
  if (!raw || typeof raw !== 'object') return COMPUTER_UNREACHABLE;
  const body = raw as Record<string, unknown>;
  const inner = body.result && typeof body.result === 'object' ? (body.result as Record<string, unknown>) : body;
  const rawChecks = inner.checks && typeof inner.checks === 'object' ? (inner.checks as Record<string, unknown>) : null;
  if (!rawChecks) return COMPUTER_UNREACHABLE;
  const checks: ComputerSetup['checks'] = {};
  for (const key of COMPUTER_CHECK_KEYS) {
    const value = rawChecks[key];
    if (value === 'ok' || value === 'missing' || value === 'unsupported') checks[key] = value;
  }
  return {
    reachable: true,
    platform: typeof inner.platform === 'string' ? inner.platform : '',
    available: inner.available === true,
    checks,
    needsRestart: inner.needsRestart === true,
    cua: parseCuaSetup(inner.cua),
    // The desktop names the engine only when Cua Driver answers: no name is the legacy path.
    engine: inner.engine === 'cua' ? 'cua' : 'legacy',
  };
}

export async function fetchComputerSetup(): Promise<ComputerSetup> {
  try {
    const r = await fetch('/api/ui/computer/status', { cache: 'no-store' });
    return r.ok ? parseComputerSetup(await r.json()) : COMPUTER_UNREACHABLE;
  } catch {
    return COMPUTER_UNREACHABLE;
  }
}

/** An open window, as `list_windows` answers it. */
export interface ComputerWindow { id: string; title: string; app: string; focused: boolean }

/** Reads a `list_windows` answer defensively: anything unexpected is an empty list. */
export function parseComputerWindows(raw: unknown): ComputerWindow[] {
  const result = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).result : undefined;
  if (!Array.isArray(result)) return [];
  const out: ComputerWindow[] = [];
  for (const item of result) {
    if (!item || typeof item !== 'object') continue;
    const w = item as Record<string, unknown>;
    if (typeof w.id !== 'string' || typeof w.app !== 'string' || !w.app.trim()) continue;
    out.push({ id: w.id, title: typeof w.title === 'string' ? w.title : '', app: w.app, focused: w.focused === true });
  }
  return out;
}

/** The open windows, to offer their applications for the agent's list. Null when the desktop cannot answer. */
export async function fetchComputerWindows(): Promise<ComputerWindow[] | null> {
  try {
    const r = await fetch('/api/ui/computer/list_windows', { method: 'POST' });
    return r.ok ? parseComputerWindows(await r.json()) : null;
  } catch {
    return null;
  }
}

/**
 * How an application is driven: `foreground` (the screen, the real pointer and keyboard), `virtual`
 * ("Foreground, free pointer", macOS: its own window, the person keeps their pointer and keyboard) or
 * `background` (accessibility only). A copy of the daemon's `ComputerUseMode`.
 */
export type ComputerAppMode = 'foreground' | 'virtual' | 'background';

export function isComputerAppMode(value: unknown): value is ComputerAppMode {
  return value === 'foreground' || value === 'virtual' || value === 'background';
}

/** A stored mode read defensively: anything unknown is the foreground. */
export const computerAppMode = (value: unknown): ComputerAppMode => (isComputerAppMode(value) ? value : 'foreground');

/** An allowed application with the mode it is driven in. */
export interface AllowedApp { app: string; mode: ComputerAppMode }

/**
 * The list as the daemon sends it (`{ app, mode }`), or as an older one stored it (bare names, which take
 * `fallback`). Blank names and repeats (case apart) are dropped.
 */
export function normalizeAllowedApps(raw: unknown, fallback: ComputerAppMode = 'foreground'): AllowedApp[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AllowedApp[] = [];
  for (const item of raw) {
    let app = '';
    let mode = fallback;
    if (typeof item === 'string') app = item;
    else if (item && typeof item === 'object' && typeof (item as { app?: unknown }).app === 'string') {
      app = (item as { app: string }).app;
      const own = (item as { mode?: unknown }).mode;
      if (isComputerAppMode(own)) mode = own;
    }
    app = app.trim();
    if (!app || seen.has(app.toLowerCase())) continue;
    seen.add(app.toLowerCase());
    out.push({ app, mode });
  }
  return out;
}

/**
 * What "All applications" leaves out until a person edits the list. A copy of the daemon's
 * `DEFAULT_COMPUTER_USE_EXCLUDED_APPS` (orchestrator/src/agent-config.ts): the editor needs it for an
 * agent not saved yet, and to tell whether a list is still the default one. `computer-use.test.ts`
 * compares the two.
 */
export const DEFAULT_EXCLUDED_APPS: readonly string[] = Object.freeze([
  // Password managers and key stores.
  'KeePassXC', 'org.keepassxc.keepassxc', 'KeePass', 'KeeWeb',
  '1Password', 'com.1password.1password', 'com.agilebits.onepassword7',
  'Bitwarden', 'com.bitwarden.desktop',
  'Dashlane', 'LastPass', 'Enpass', 'Proton Pass', 'ProtonPass', 'NordPass', 'RoboForm', 'Keeper Password Manager',
  'Keychain Access', 'com.apple.keychainaccess', 'Passwords', 'com.apple.Passwords',
  'Seahorse', 'org.gnome.seahorse.Application', 'kwalletmanager5', 'KWalletManager',
  // Terminals.
  'Terminal', 'com.apple.Terminal', 'iTerm2', 'com.googlecode.iterm2', 'Warp', 'dev.warp.Warp-Stable',
  'Ghostty', 'com.mitchellh.ghostty', 'Alacritty', 'kitty', 'WezTerm', 'wezterm-gui', 'org.wezfurlong.wezterm',
  'Hyper', 'Tabby',
  'gnome-terminal', 'gnome-terminal-server', 'org.gnome.Terminal', 'kgx', 'org.gnome.Console', 'ptyxis', 'org.gnome.Ptyxis',
  'konsole', 'xterm', 'uxterm', 'urxvt', 'rxvt', 'xfce4-terminal', 'tilix', 'terminator', 'mate-terminal', 'lxterminal',
  'qterminal', 'foot', 'terminology', 'deepin-terminal', 'guake', 'yakuake', 'tilda', 'st',
  'WindowsTerminal', 'Windows Terminal', 'wt', 'cmd', 'powershell', 'pwsh', 'Windows PowerShell', 'conhost', 'OpenConsole', 'mintty',
  // Timon itself, packaged and run from the sources.
  'Timon', 'com.timon.desktop', 'timon-desktop', 'timon-dev',
]);

/** The excluded applications as the daemon serves them; the defaults when absent. Blanks and repeats (case apart) are dropped. */
export function normalizeExcludedApps(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_EXCLUDED_APPS];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const app = item.trim();
    if (!app || seen.has(app.toLowerCase())) continue;
    seen.add(app.toLowerCase());
    out.push(app);
  }
  return out;
}

/** Whether a list names exactly the default applications, in any order and case. */
export function isDefaultExcludedApps(list: readonly string[]): boolean {
  const wanted = new Set(DEFAULT_EXCLUDED_APPS.map((app) => app.toLowerCase()));
  const got = new Set(list.map((app) => app.trim().toLowerCase()));
  return got.size === wanted.size && [...wanted].every((app) => got.has(app));
}

/**
 * What a save sends: null while the list is the default one, so the agent keeps following the product's
 * defaults (an absent key would keep a list stored earlier), the names otherwise.
 */
export function excludedAppsToSave(list: readonly string[]): string[] | null {
  return isDefaultExcludedApps(list) ? null : [...list];
}

/** How rich an application's accessibility tree is: `rich` can be driven in the background. */
export type AppVerdict = 'rich' | 'poor' | 'empty';

/**
 * What the desktop knows of an open window's application: how rich its accessibility tree is, and, on a Mac
 * where the free pointer is possible, whether the application is known to take it (`works`) or to ignore it
 * (`refuses`); absent when nothing is known.
 */
export interface AppProbe { verdict: AppVerdict; virtualInput?: 'works' | 'refuses' }

/**
 * The mode a probe suggests: a rich tree works without the screen (background); otherwise the free pointer
 * when the application is known to take it, so the person keeps their mouse; otherwise the foreground.
 */
export function modeForVerdict(probe: AppVerdict | AppProbe): ComputerAppMode {
  const { verdict, virtualInput } = typeof probe === 'string' ? { verdict: probe, virtualInput: undefined } : probe;
  if (verdict === 'rich') return 'background';
  return virtualInput === 'works' ? 'virtual' : 'foreground';
}

/** Reads an `a11y_probe_app` answer defensively. */
export function parseProbeVerdict(raw: unknown): AppVerdict | null {
  return parseAppProbe(raw)?.verdict ?? null;
}

/** Reads an `a11y_probe_app` answer defensively, with what is known of the free pointer. */
export function parseAppProbe(raw: unknown): AppProbe | null {
  const result = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).result : undefined;
  const fields = result && typeof result === 'object' ? result as Record<string, unknown> : {};
  const verdict = fields.verdict;
  if (verdict !== 'rich' && verdict !== 'poor' && verdict !== 'empty') return null;
  const virtualInput = fields.virtualInput === 'works' || fields.virtualInput === 'refuses' ? fields.virtualInput : undefined;
  return { verdict, ...(virtualInput ? { virtualInput } : {}) };
}

/** Asks the desktop what an open window's application allows (background, free pointer). Null when it cannot answer. */
export async function probeComputerApp(windowId: string): Promise<AppProbe | null> {
  try {
    const r = await fetch('/api/ui/computer/a11y_probe_app', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ windowId }),
    });
    return r.ok ? parseAppProbe(await r.json()) : null;
  } catch {
    return null;
  }
}

/** "Allow": the desktop shows the system prompts, or opens the Settings pane. */
export async function requestComputerPermissions(): Promise<boolean> {
  try {
    return (await fetch('/api/ui/computer/request_permissions', { method: 'POST' })).ok;
  } catch {
    return false;
  }
}

/** The macOS list to clear: the one the card shows as missing. */
export type ComputerPermissionKind = 'accessibility' | 'screen';

/** "Reset the permission": clears this app's stale macOS entry, and the desktop asks again. */
export async function resetComputerPermission(kind: ComputerPermissionKind): Promise<boolean> {
  try {
    return (await fetch('/api/ui/computer/reset_permission', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind }),
    })).ok;
  } catch {
    return false;
  }
}

/** "Repair permissions": clears both macOS entries of the app that holds the grants, starts it again, and asks again. */
export async function repairComputerPermissions(): Promise<boolean> {
  try {
    return (await fetch('/api/ui/computer/repair_permissions', { method: 'POST' })).ok;
  } catch {
    return false;
  }
}

/** The Cua Driver gestures of the setup card; each runs only because the person clicked its button. */
export type ComputerCuaGesture = 'cua_install' | 'cua_update' | 'cua_grant';

export async function runComputerCuaGesture(command: ComputerCuaGesture): Promise<boolean> {
  try {
    return (await fetch(`/api/ui/computer/${command}`, { method: 'POST' })).ok;
  } catch {
    return false;
  }
}

/** "Restart Timon", after Screen Recording was granted. */
export async function restartComputerApp(): Promise<boolean> {
  try {
    return (await fetch('/api/ui/computer/restart_app', { method: 'POST' })).ok;
  } catch {
    return false;
  }
}

/**
 * What the UI proxy may forward to the daemon, by method. Every other command
 * (click, type…) is the agent's and must never be reachable from a browser
 * request: it answers null, and the route refuses with a 404 and forwards nothing.
 */
const UI_ALLOWED: Record<'GET' | 'POST', ReadonlySet<string>> = {
  GET: new Set(['status']),
  // The person's setup of the machine: system prompts and the restart they may need.
  // list_windows is read-only: a person fills the agent's allowed applications from it. focus_window stays the agent's.
  POST: new Set(['status', 'list_windows', 'a11y_probe_app', 'stop', 'resume', 'request_permissions', 'reset_permission', 'repair_permissions', 'cua_install', 'cua_update', 'cua_grant', 'cursor_settings', 'restart_app']),
};

export function uiComputerPath(method: 'GET' | 'POST', command: string): string | null {
  return UI_ALLOWED[method].has(command) ? `/api/computer/${command}` : null;
}

/** The agent's cursor and virtual screen, as Settings → Computer use shows them. A copy of the desktop's `AgentCursorSettings`. */
export interface CursorSettings {
  enabled: boolean;
  style: 'adaptive' | 'signature_arc';
  timing: 'steady' | 'relaxed' | 'calm' | 'fitts' | 'deliberate' | 'native' | 'fixed';
  glideMs: number;
  virtualDisplay: boolean;
  displayWidth: number;
  displayHeight: number;
}

export const CURSOR_STYLES: readonly CursorSettings['style'][] = ['adaptive', 'signature_arc'];
export const CURSOR_TIMINGS: readonly CursorSettings['timing'][] = ['steady', 'relaxed', 'calm', 'fitts', 'deliberate', 'native', 'fixed'];
export const CURSOR_GLIDE_MAX_MS = 5000;
export const CURSOR_DISPLAY_MIN = 640;
export const CURSOR_DISPLAY_MAX = 7680;

const inRange = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** What a save may carry: known keys with valid values only; null when anything else comes (the route answers 400). */
export function cursorSettingsBody(raw: unknown): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const ok = key === 'enabled' || key === 'virtualDisplay' ? typeof value === 'boolean'
      : key === 'style' ? CURSOR_STYLES.includes(value as CursorSettings['style'])
      : key === 'timing' ? CURSOR_TIMINGS.includes(value as CursorSettings['timing'])
      : key === 'glideMs' ? inRange(value, 0, CURSOR_GLIDE_MAX_MS)
      : key === 'displayWidth' || key === 'displayHeight' ? inRange(value, CURSOR_DISPLAY_MIN, CURSOR_DISPLAY_MAX)
      : false;
    if (!ok) return null;
    out[key] = value;
  }
  return out;
}

/** Reads a `cursor_settings` answer; null when the desktop did not answer. */
export function parseCursorSettings(raw: unknown): CursorSettings | null {
  const result = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).result : undefined;
  if (!result || typeof result !== 'object') return null;
  const body = cursorSettingsBody(Object.fromEntries(Object.entries(result as Record<string, unknown>).filter(([k]) => k !== 'engine')));
  const r = result as Record<string, unknown>;
  if (!body || typeof r.enabled !== 'boolean' || typeof r.virtualDisplay !== 'boolean' || !CURSOR_STYLES.includes(r.style as CursorSettings['style']) || !CURSOR_TIMINGS.includes(r.timing as CursorSettings['timing'])) return null;
  return { enabled: r.enabled, style: r.style as CursorSettings['style'], timing: r.timing as CursorSettings['timing'], glideMs: r.glideMs as number, virtualDisplay: r.virtualDisplay, displayWidth: r.displayWidth as number, displayHeight: r.displayHeight as number };
}

/** The current settings (an empty change), or a change: the desktop answers with the settings in force. Null when it cannot. */
export async function sendCursorSettings(patch: Partial<CursorSettings> = {}): Promise<CursorSettings | null> {
  try {
    const r = await fetch('/api/ui/computer/cursor_settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) });
    return r.ok ? parseCursorSettings(await r.json()) : null;
  } catch {
    return null;
  }
}

/** The only bodies the UI proxy forwards: a window id for the probe, a fixed kind for the reset, nothing for every other command. */
export function uiComputerBody(command: string, raw: unknown): Record<string, unknown> | null {
  if (command === 'reset_permission') {
    const kind = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).kind : undefined;
    return kind === 'accessibility' || kind === 'screen' ? { kind } : null;
  }
  if (command === 'cursor_settings') return cursorSettingsBody(raw);
  if (command !== 'a11y_probe_app') return {};
  const id = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).windowId : undefined;
  return typeof id === 'string' && /^[A-Za-z0-9:_.-]{1,64}$/.test(id) ? { windowId: id } : null;
}

/**
 * The upstream call for a UI request. The daemon exposes only
 * `POST /api/computer/:command` (no GET route), so the screen's status poll
 * (GET) is relayed upstream as a POST: relaying it as a GET would 404 and the
 * banner would never appear.
 */
export function uiComputerUpstream(method: 'GET' | 'POST', command: string): { method: 'POST'; path: string } | null {
  const path = uiComputerPath(method, command);
  return path ? { method: 'POST', path } : null;
}

/** One line of an agent's action journal, as the daemon serves it. */
export interface ComputerJournalEntry {
  id: number;
  at: number;
  command: string;
  args: Record<string, unknown>;
  result: string;
  duration_ms: number;
}

/**
 * The journal read goes through its own UI route, never through the `[command]`
 * allow list: it carries a query, and only people read it (the daemon refuses any token).
 * Null for an empty name; the limit is clamped to what the daemon serves.
 */
export function uiComputerJournalPath(agent: string, limit = 50): string | null {
  if (!agent.trim()) return null;
  const bounded = Math.max(1, Math.min(Math.trunc(limit) || 50, 500));
  return `/api/computer/journal?agent=${encodeURIComponent(agent)}&limit=${bounded}`;
}

/** The last journal lines of an agent, most recent first; null when they cannot be read. */
export async function fetchComputerJournal(agent: string, limit = 50): Promise<ComputerJournalEntry[] | null> {
  if (!uiComputerJournalPath(agent, limit)) return [];
  try {
    const r = await fetch(`/api/ui/computer/journal?agent=${encodeURIComponent(agent)}&limit=${limit}`, { cache: 'no-store' });
    if (!r.ok) return null;
    const body = await r.json() as { entries?: unknown };
    return Array.isArray(body.entries) ? (body.entries as ComputerJournalEntry[]) : null;
  } catch {
    return null;
  }
}

/** A computer an agent can be sent to: what `GET /api/computer/hosts` lists. `status` is its desktop's own answer. */
export interface ComputerHost {
  id: string;
  name: string;
  platform: string;
  online: boolean;
  /** Null while the host is offline or said nothing readable. */
  setup: ComputerSetup | null;
  /** The human stop is in force on that computer. */
  stopped: boolean;
}

/** Reads the hosts list defensively: anything unexpected is an empty list. */
export function parseComputerHosts(raw: unknown): ComputerHost[] {
  const list = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).hosts : undefined;
  if (!Array.isArray(list)) return [];
  const out: ComputerHost[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const h = item as Record<string, unknown>;
    if (typeof h.id !== 'string' || typeof h.name !== 'string') continue;
    const online = h.online === true;
    const setup = online && h.status && typeof h.status === 'object' ? parseComputerSetup(h.status) : null;
    out.push({
      id: h.id, name: h.name, platform: typeof h.platform === 'string' ? h.platform : '', online,
      setup: setup && setup.reachable ? { ...setup, platform: setup.platform || (typeof h.platform === 'string' ? h.platform : '') } : null,
      stopped: online && parseComputerStatus(h.status).stopped,
    });
  }
  return out;
}

/** The computers this daemon's agents can control, or null when the list cannot be read. */
export async function fetchComputerHosts(): Promise<ComputerHost[] | null> {
  try {
    const r = await fetch('/api/ui/computer/hosts', { cache: 'no-store' });
    return r.ok ? parseComputerHosts(await r.json()) : null;
  } catch {
    return null;
  }
}

/** The name of the machine the daemon runs on, as the hosts list gives it; null when absent. */
export function parseThisMachine(raw: unknown): string | null {
  const name = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).thisMachine : undefined;
  return typeof name === 'string' && name.trim() ? name.trim() : null;
}

/** The name of the machine the daemon runs on, or null when the list cannot be read. */
export async function fetchThisMachine(): Promise<string | null> {
  try {
    const r = await fetch('/api/ui/computer/hosts', { cache: 'no-store' });
    return r.ok ? parseThisMachine(await r.json()) : null;
  } catch {
    return null;
  }
}
