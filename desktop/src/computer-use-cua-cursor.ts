/**
 * The agent's own cursor and its optional virtual screen, both drawn and managed by Cua Driver.
 *
 * - The cursor: an overlay owned by the Cua session, named after the agent, that glides with a
 *   natural motion. It replaces the macOS "free pointer" drawing of Timon's own overlay. It never
 *   moves the person's real mouse: aiming goes through `move_cursor` in `window` scope, which only
 *   moves the overlay. The real pointer (`desktop` scope) and the foreground delivery mode need an
 *   explicit consent, passed by the caller once Timon asked the person; without it the call is
 *   refused here, before anything is sent.
 * - The virtual display: an extra screen created for the session (`agent_display`), where windows
 *   are moved (`set_window_frame`) so the agent works off the person's screen. It is removed when
 *   the work ends, and Cua removes it too when the session ends or the daemon exits.
 *
 * Everything here is cosmetic or reversible: a failure to draw the cursor never fails an action.
 * Nothing imports Electron; it runs on a {@link CuaSession}.
 */
import { CuaError, type CuaSession, type CuaToolResult } from './computer-use-cua.js';
import { POINTER_SETTINGS_FILE } from './computer-use-pointer.js';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The subset of a Cua session these helpers need; a fake in the tests. */
export type CuaCaller = Pick<CuaSession, 'call'> & { label?: string };

// ── Settings ────────────────────────────────────────────────────────────────

/** The natural styles offered: a careful approach on small targets, or one soft arc. */
export const CURSOR_STYLES = ['adaptive', 'signature_arc'] as const;
export type CursorStyle = (typeof CURSOR_STYLES)[number];

/** Timings that keep a minimum duration (a move never looks like a teleport), plus distance-based ones. */
export const CURSOR_TIMINGS = ['steady', 'relaxed', 'calm', 'fitts', 'deliberate', 'native', 'fixed'] as const;
export type CursorTiming = (typeof CURSOR_TIMINGS)[number];

export const DEFAULT_VIRTUAL_DISPLAY = { width: 1920, height: 1080 } as const;
/** Cua refuses a virtual display outside these sizes (measured on 0.73.7: a 600-pixel height is refused). */
const DISPLAY_MIN = 640;
const DISPLAY_MAX = 7680;
const MAX_GLIDE_MS = 5000;

export interface AgentCursorSettings {
  /** Draw the agent's cursor (on by default). */
  enabled: boolean;
  style: CursorStyle;
  timing: CursorTiming;
  /** Duration of one move for the `fixed` timing, or a fixed duration with another one; 0 = the timing's own. */
  glideMs: number;
  /** Work on a virtual display instead of the person's screen (off by default). */
  virtualDisplay: boolean;
  displayWidth: number;
  displayHeight: number;
}

export const DEFAULT_CURSOR_SETTINGS: AgentCursorSettings = {
  enabled: true,
  style: 'adaptive',
  // A short fixed glide: the driver's own `steady` pace (600 ms minimum a move) added about 0.25 s to
  // every action on Cua Driver 0.73.7, `fixed` at 200 ms adds about 0.2 s and still reads as a move.
  timing: 'fixed',
  glideMs: 200,
  virtualDisplay: false,
  displayWidth: DEFAULT_VIRTUAL_DISPLAY.width,
  displayHeight: DEFAULT_VIRTUAL_DISPLAY.height,
};

function bool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === '1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return null;
}

function oneOf<T extends string>(value: unknown, list: readonly T[]): T | null {
  return typeof value === 'string' && (list as readonly string[]).includes(value) ? value as T : null;
}

function int(value: unknown, min: number, max: number): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Math.min(Math.max(Math.round(n), min), max);
}

/**
 * Environment (`TIMON_COMPUTER_AGENT_CURSOR`, `…_CURSOR_STYLE`, `…_CURSOR_TIMING`, `…_CURSOR_GLIDE_MS`,
 * `…_VIRTUAL_DISPLAY`), then `computer-pointer.json`, then the defaults. An unreadable value is
 * ignored, never an error: this is cosmetic.
 */
export function resolveAgentCursorSettings(env: NodeJS.ProcessEnv, fileText: string | null): AgentCursorSettings {
  let file: Record<string, unknown> = {};
  if (fileText) {
    try {
      const parsed: unknown = JSON.parse(fileText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) file = parsed as Record<string, unknown>;
    } catch { /* a damaged file: the defaults */ }
  }
  const d = DEFAULT_CURSOR_SETTINGS;
  return {
    enabled: bool(env.TIMON_COMPUTER_AGENT_CURSOR) ?? bool(file.agentCursor) ?? d.enabled,
    style: oneOf(env.TIMON_COMPUTER_CURSOR_STYLE, CURSOR_STYLES) ?? oneOf(file.cursorStyle, CURSOR_STYLES) ?? d.style,
    timing: oneOf(env.TIMON_COMPUTER_CURSOR_TIMING, CURSOR_TIMINGS) ?? oneOf(file.cursorTiming, CURSOR_TIMINGS) ?? d.timing,
    glideMs: int(env.TIMON_COMPUTER_CURSOR_GLIDE_MS, 0, MAX_GLIDE_MS) ?? int(file.cursorGlideMs, 0, MAX_GLIDE_MS) ?? d.glideMs,
    virtualDisplay: bool(env.TIMON_COMPUTER_VIRTUAL_DISPLAY) ?? bool(file.virtualDisplay) ?? d.virtualDisplay,
    displayWidth: int(file.displayWidth, DISPLAY_MIN, DISPLAY_MAX) ?? d.displayWidth,
    displayHeight: int(file.displayHeight, DISPLAY_MIN, DISPLAY_MAX) ?? d.displayHeight,
  };
}

/** Read at each session start, so a change applies without restarting Timon. */
export function readAgentCursorSettings(home: string, env: NodeJS.ProcessEnv = process.env): AgentCursorSettings {
  let text: string | null = null;
  try { text = readFileSync(join(home, POINTER_SETTINGS_FILE), 'utf8'); } catch { /* never written */ }
  return resolveAgentCursorSettings(env, text);
}

/** The keys of `computer-pointer.json` the cursor settings use, by setting. */
const FILE_KEYS = {
  enabled: 'agentCursor', style: 'cursorStyle', timing: 'cursorTiming', glideMs: 'cursorGlideMs',
  virtualDisplay: 'virtualDisplay', displayWidth: 'displayWidth', displayHeight: 'displayHeight',
} as const satisfies Record<keyof AgentCursorSettings, string>;

/**
 * Writes the given settings into `computer-pointer.json`, keeping every other key (the free-pointer
 * glide, the ghost, keep-awake live in the same file). The caller has validated the values.
 */
export function writeAgentCursorSettings(home: string, patch: Partial<AgentCursorSettings>): void {
  let file: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(home, POINTER_SETTINGS_FILE), 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) file = parsed as Record<string, unknown>;
  } catch { /* never written, or damaged: start again from the patch */ }
  for (const key of Object.keys(FILE_KEYS) as Array<keyof AgentCursorSettings>) {
    if (patch[key] !== undefined) file[FILE_KEYS[key]] = patch[key];
  }
  const target = join(home, POINTER_SETTINGS_FILE);
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, target);
}

/**
 * Validates what a person sends from Settings: unknown keys and out-of-range values are errors here
 * (unlike the file, which is read leniently). Returns the message of the first problem, or the patch.
 */
export function parseCursorSettingsPatch(args: Record<string, unknown>): { patch: Partial<AgentCursorSettings> } | { error: string } {
  const patch: Partial<AgentCursorSettings> = {};
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(FILE_KEYS, key)) return { error: `Unknown setting "${key}".` };
  }
  for (const key of ['enabled', 'virtualDisplay'] as const) {
    if (args[key] === undefined) continue;
    if (typeof args[key] !== 'boolean') return { error: `"${key}" must be true or false.` };
    patch[key] = args[key] as boolean;
  }
  if (args.style !== undefined) {
    const style = oneOf(args.style, CURSOR_STYLES);
    if (!style) return { error: `"style" must be one of ${CURSOR_STYLES.join(', ')}.` };
    patch.style = style;
  }
  if (args.timing !== undefined) {
    const timing = oneOf(args.timing, CURSOR_TIMINGS);
    if (!timing) return { error: `"timing" must be one of ${CURSOR_TIMINGS.join(', ')}.` };
    patch.timing = timing;
  }
  const ranges = { glideMs: [0, MAX_GLIDE_MS], displayWidth: [DISPLAY_MIN, DISPLAY_MAX], displayHeight: [DISPLAY_MIN, DISPLAY_MAX] } as const;
  for (const key of Object.keys(ranges) as Array<keyof typeof ranges>) {
    if (args[key] === undefined) continue;
    const [min, max] = ranges[key];
    const value = args[key];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return { error: `"${key}" must be a whole number from ${min} to ${max}.` };
    patch[key] = value;
  }
  return { patch };
}

// ── The cursor ──────────────────────────────────────────────────────────────

/** The window an action aims at; `x`/`y` are pixels of that window's screenshot, as for `click`. */
export interface WindowAim { pid: number; windowId: number; x: number; y: number }

/**
 * What the person agreed to through a Timon card. Both are false by default: the cursor stays an
 * overlay. `realPointer` allows `desktop` scope (the real OS pointer moves); `foreground` also allows
 * moving it over a window of an app that is not in front.
 */
export interface PointerConsent { realPointer?: boolean; foreground?: boolean }

export class AgentCursor {
  private shown = false;

  constructor(private readonly session: CuaCaller, private readonly settings: AgentCursorSettings = DEFAULT_CURSOR_SETTINGS) {}

  get visible(): boolean { return this.shown; }

  /**
   * Turns the overlay on with its motion. The badge under it is the session label, which Timon
   * builds from the agent's name alone, numbered only when another live session uses it (see
   * `cuaSessionLabel` and `CuaClient.session`). Returns false, without throwing, when the
   * settings turn it off or the driver refuses: a missing cursor must not stop the work.
   */
  async start(): Promise<boolean> {
    if (!this.settings.enabled) return false;
    try {
      await this.session.call('set_agent_cursor_enabled', { enabled: true });
      await this.session.call('set_agent_cursor_badge', { show_session_label: true });
      await this.session.call('set_agent_cursor_motion', cursorMotionArgs(this.settings));
      this.shown = true;
    } catch {
      this.shown = false;
    }
    return this.shown;
  }

  /**
   * Glides the overlay to a point of a window. `scope: 'window'` is fixed: it only moves the overlay
   * (and hovers by a route that leaves the real pointer alone where one exists). Never throws when
   * the cursor is off; a refusal of the driver is dropped, the real action decides success.
   */
  async moveTo(aim: WindowAim): Promise<void> {
    if (!this.shown) return;
    try {
      await this.session.call('move_cursor', {
        scope: 'window',
        target: { kind: 'window', pid: aim.pid, window_id: aim.windowId },
        x: aim.x,
        y: aim.y,
      });
    } catch { /* cosmetic */ }
  }

  /**
   * Moves the person's REAL pointer, in native desktop pixels. Refused with `consent_required`
   * before any call unless the person agreed; `foreground` delivery needs its own agreement, since
   * it may land over a window of an app that is not in front.
   */
  async moveRealPointer(x: number, y: number, consent: PointerConsent | undefined, foreground = false): Promise<CuaToolResult> {
    if (!consent?.realPointer) {
      throw new CuaError('refused', 'Moving the real pointer needs the person\'s agreement through Timon.', { tool: 'move_cursor', refusal: 'consent_required' });
    }
    if (foreground && !consent.foreground) {
      throw new CuaError('refused', 'Moving the real pointer over an app that is not in front needs the person\'s agreement through Timon.', { tool: 'move_cursor', refusal: 'consent_required' });
    }
    return this.session.call('move_cursor', {
      scope: 'desktop',
      target: { kind: 'desktop', display_id: 'primary' },
      x,
      y,
      delivery_mode: foreground ? 'foreground' : 'background',
    });
  }

  /** Hides the overlay (the end of an action burst, the Stop button). Idempotent; never throws. */
  async stop(): Promise<void> {
    if (!this.shown) return;
    this.shown = false;
    try { await this.session.call('set_agent_cursor_enabled', { enabled: false }); } catch { /* the session is gone */ }
  }
}

/** The `set_agent_cursor_motion` arguments for these settings. */
export function cursorMotionArgs(s: Pick<AgentCursorSettings, 'style' | 'timing' | 'glideMs'>): Record<string, unknown> {
  const args: Record<string, unknown> = { style: s.style, timing: s.timing };
  if (s.glideMs > 0) args.glide_duration_ms = s.glideMs;
  return args;
}

// ── The virtual display ─────────────────────────────────────────────────────

export interface VirtualDisplay { id: number; x: number; y: number; width: number; height: number }

function num(v: unknown): number | null { return typeof v === 'number' && Number.isFinite(v) ? v : null; }

/** Reads the `create` payload ({display_id, x, y, width, height}); null when it is not that. */
export function parseVirtualDisplay(data: Record<string, unknown> | null): VirtualDisplay | null {
  if (!data) return null;
  const id = num(data.display_id);
  const x = num(data.x);
  const y = num(data.y);
  const width = num(data.width);
  const height = num(data.height);
  if (id === null || x === null || y === null || width === null || height === null) return null;
  return { id, x, y, width, height };
}

/** The frame that puts a window on a display: top left corner of the display, clamped to its size. */
export function frameOnDisplay(display: VirtualDisplay, requested?: { width: number; height: number }): { x: number; y: number; width: number; height: number } {
  const width = Math.min(Math.max(1, Math.round(requested?.width ?? display.width)), display.width);
  const height = Math.min(Math.max(1, Math.round(requested?.height ?? display.height)), display.height);
  return { x: display.x, y: display.y, width, height };
}

export class AgentDisplay {
  private display: VirtualDisplay | null = null;

  constructor(private readonly session: CuaCaller, private readonly settings: AgentCursorSettings = DEFAULT_CURSOR_SETTINGS) {}

  get current(): VirtualDisplay | null { return this.display; }

  /** Creates the display once; the same one is returned afterwards. Throws a `CuaError` when Cua refuses. */
  async create(): Promise<VirtualDisplay> {
    if (this.display) return this.display;
    const result = await this.session.call('agent_display', {
      action: 'create',
      name: 'Timon agent',
      width: this.settings.displayWidth,
      height: this.settings.displayHeight,
    });
    const display = parseVirtualDisplay(result.data);
    if (!display) throw new CuaError('protocol', 'Cua Driver created a display but did not say where.', { tool: 'agent_display' });
    this.display = display;
    return display;
  }

  /**
   * Moves a window onto the display (creating it first when needed). The app's own window is moved,
   * which is visible to the person: it leaves their screen. It is only done when they chose this mode.
   */
  async place(window: { pid: number; windowId: number }, size?: { width: number; height: number }): Promise<VirtualDisplay> {
    const display = await this.create();
    const frame = frameOnDisplay(display, size);
    await this.session.call('set_window_frame', { pid: window.pid, window_id: window.windowId, ...frame });
    return display;
  }

  /** Removes the display. Idempotent; never throws (the session's end removes it anyway). */
  async release(): Promise<void> {
    const display = this.display;
    if (!display) return;
    this.display = null;
    try { await this.session.call('agent_display', { action: 'remove', display_id: display.id }); } catch { /* removed with the session */ }
  }
}
