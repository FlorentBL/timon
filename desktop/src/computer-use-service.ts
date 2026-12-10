/**
 * The computer-native service: availability, stop/resume, coordinate conversion and dispatch.
 *
 * Every effect on the machine goes through an injected dependency (executor, capture, display),
 * so the whole decision logic runs under test with simulated ones. This file imports no Electron.
 */
import {
  COMPUTER_DEFAULT_MAX_WIDTH, ComputerCommandError, FRONT_WINDOW, type AllAppsScope, type RefusedApp, type AllowedApp, type ComputerActor, type ComputerUseMode, type ComputerCommand, type PermissionKind, type ComputerUnavailableReason,
} from './computer-use-protocol.js';
import { clipToDisplay, imageToPoints, pointsToImage, screenshotSize, type DisplayInfo, type Frame, type ImageSize, type Region } from './computer-use-geometry.js';
import { A11Y_DEFAULT_MAX_DEPTH, A11Y_MAX_DEPTH, A11Y_MAX_NODES, A11Y_PROBE_MAX_NODES, A11yError, buildTree, elementId, parseElementId, probeVerdict, type A11yBackend, type A11yBounds, type A11yTree } from './computer-use-a11y.js';
import { MarkStaleError, imageMarks, markCentre, resolveMark, selectMarks, type MarkSnapshot, type ScreenMark } from './computer-use-marks.js';
import type { PointerEvent } from './computer-use-pointer.js';
import { selectA11yBackend } from './computer-use-a11y-select.js';
import { CuaError } from './computer-use-cua.js';
import { drawMarks, type DrawnMark } from './computer-use-marks-draw.js';
import { summariseCuaSetup, type CuaSetupState, type CuaSetupSummary } from './computer-use-cua-setup.js';
import { AgentCursor, AgentDisplay, DEFAULT_CURSOR_SETTINGS, type AgentCursorSettings } from './computer-use-cua-cursor.js';
import {
  appMode, describeApp, findWindow, focusWindow, isAppExcluded, listWindowEntries, listWindows, readAccessibilityTitle, readForegroundWindow, readWindowAt, windowApp, windowBounds,
  type AppIdentity, type ScreenPoint, type WindowBounds, type WindowEntry,
} from './computer-use-windows.js';
import { virtualInputKey, virtualInputSupport } from './computer-use-virtual.js';
import { isOwnProcess, isTimonApp, isTimonPage } from './computer-use-timon-page.js';
import { AppOpenError, openApp, resolveApp } from './computer-use-apps.js';
import {
  MAC_HELPER_INPUT_TIMEOUT_MS, MAC_TRUST_SCRIPT, buildInputCommand, macCommand, runInput, type InputAction, type InputPlatform, type PointerMotion, type SystemCommand,
} from './computer-use-input.js';
import { MAC_HELPER_NAME, MacHelperError, MacHelperLost, withMacHelper, type Exec, type MacHelperPort } from './computer-use-mac-port.js';
import {
  CUA_SCREEN_LOCKED, cuaCapture, cuaMarkPixels, cuaMarkSelection, cuaCommandError, cuaElementCall, cuaEntry, cuaFindApp, cuaKey, cuaRow, cuaScroll, cuaToken, cuaTree, frontCuaWindow, parseCuaApps, parseCuaWindows,
  type CuaAppInfo, type CuaMark, type CuaPort, type CuaSessionPort, type CuaWindow,
} from './computer-use-cua-engine.js';
import {
  WAIT_FOR_ELEMENT_POLL_MS, WAIT_FOR_POLL_MS, appMatches, firstElementMatching, pictureDigest, pollUntil, textMatches, type PollClock,
} from './computer-use-wait-for.js';

/** The macOS helper as the service drives it: its requests, its restart, and the bundle id its grants are filed under. */
export interface MacHelperControl extends MacHelperPort {
  /** Quits and starts it again; resolves whether the new one answers. */
  restart(): Promise<boolean>;
  readonly bundleId: string;
}

/** What an agent may act in: its listed applications and, when on, "All applications" with its exclusions. */
interface AppAccess { apps: readonly AllowedApp[]; everything: AllAppsScope | null }

export interface ComputerUseDeps {
  platform: NodeJS.Platform;
  env: { XDG_SESSION_TYPE?: string; WAYLAND_DISPLAY?: string; DISPLAY?: string };
  /** Runs one command without a shell and rejects when it fails. */
  exec: (command: SystemCommand) => Promise<{ stdout: string }>;
  /** The primary display, or null on a machine without one. */
  display: () => DisplayInfo | null;
  /** The pointer, in screen points. */
  cursor: () => { x: number; y: number };
  /** How long the real pointer glides to its target before a click or a move; 0 or absent = it jumps. */
  pointerMotionMs?: () => number;
  /**
   * A JPEG (PNG when JPEG encoding fails) of the primary display, or of `region` of it, at exactly
   * this size, or null when the system gave an empty frame.
   */
  capture: (size: ImageSize, region?: Region) => Promise<Buffer | null>;
  /** macOS Screen Recording grant. `not-determined`: never asked yet, so asking shows the system prompt. */
  screenPermission: () => 'granted' | 'denied' | 'not-determined' | 'unknown';
  /**
   * Asks the system for the missing grant: the macOS prompt when it was never asked,
   * the matching Settings pane when the person already said no. Absent where nothing can be asked.
   */
  requestPermission?: (reason: 'permission-screen' | 'permission-accessibility', force?: boolean) => Promise<void>;
  /** The bundle identifier of this app, read from the app itself; null when it cannot be read (development runs, tests). */
  bundleId?: () => string | null;
  /** The accessibility backend; the one of the platform when absent. */
  a11y?: A11yBackend;
  /** Quits and starts the app again; absent where the shell cannot (tests). */
  restart?: () => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** How long an agent action keeps the indicator on. */
  activeMs?: number;
  onState?: (state: { active: boolean; stopped: boolean; screenLocked: boolean }) => void;
  /**
   * macOS: whether the display is kept from sleeping while an agent works, read at each action so a
   * change applies at once. Absent: kept awake (the default of the setting).
   */
  keepAwake?: () => boolean;
  /** What the ghost pointer draws for an agent's action, with the agent's name when the daemon sent it. */
  onPointer?: (event: PointerEvent, agent: string | undefined) => void;
  /**
   * The origins of the apps of this home (`http://127.0.0.1:3110`), read at each action: a browser
   * window whose title carries one shows a Timon page. Absent: the title's product name alone decides.
   */
  timonOrigins?: () => readonly string[];
  /**
   * The processes of the desktop app itself, read at each action: a window one of them owns is Timon's,
   * whatever its title says. Absent: only the title decides.
   */
  ownPids?: () => readonly number[];
  /**
   * macOS: the helper app that holds the grants and does the system work. When it answers, the scripts
   * and Timon's own grants are no longer used; when it is absent or cannot start, they are.
   */
  macHelper?: MacHelperControl;
  /** macOS: opens the Settings pane of a grant, for the helper's grants once its own prompt was shown. */
  openSettings?: (reason: 'permission-screen' | 'permission-accessibility') => Promise<void>;
  /** macOS: the window numbers of this app's overlays (ghost pointer, stop bar), left out of the helper's captures. */
  overlayWindows?: () => readonly number[];
  /**
   * Cua Driver, the engine that drives other apps' windows on the three systems. When it answers, windows,
   * trees, captures of a window and every input go through it (in the background unless a person chose
   * otherwise); when it is absent, too old or lost, the scripts, xdotool and PowerShell below are used.
   * The guard rails of this file stay in front of it either way.
   */
  cua?: CuaPort;
  /**
   * Install state of Cua Driver and the three gestures of the setup card. `install` and `update` are only
   * called for a person's command (the click on the card is the agreement); an agent never reaches them.
   */
  cuaSetup?: {
    read: () => Promise<CuaSetupState>;
    install: () => Promise<unknown>;
    update: () => Promise<unknown>;
    grant: () => Promise<unknown>;
  };
  /**
   * The agent's cursor and virtual screen settings (Settings → Computer use). Read at each session start, so a
   * change applies to the next session; `write` stores a person's change. Absent: the defaults, unchangeable.
   */
  cursorSettings?: { read: () => AgentCursorSettings; write: (patch: Partial<AgentCursorSettings>) => void };
  /** The free-pointer lists of computer-use-virtual.ts; injected by tests. */
  virtualInputLists?: { works: readonly string[]; refuses: readonly string[] };
}

/** The window an agent acts in under the free-pointer mode, and the rectangle of the display it covers. */
interface VirtualRoute { entry: WindowEntry; region: Region }

/** A capture of one window: the crop of the screen it covers, or the window alone (`windowOnly`, the free pointer). */
interface CaptureTarget { region: Region; window: { id: string }; windowOnly?: boolean }

/** Answered by the Cua branch when a command is not its to run: the usual path takes it. */
const LEGACY = Symbol('legacy');
/** After Cua failed to start, the next attempt waits this long. */
const CUA_RETRY_MS = 15_000;
/** `list_apps` is read at most this often: it names the bundle behind each process. */
const CUA_APPS_TTL_MS = 30_000;
/** What the Cua branch takes: the commands that read or act on another application's window. */
const CUA_ROUTED = new Set(['list_windows', 'focus_window', 'open_app', 'wait_for', 'a11y_tree', 'a11y_action', 'screenshot', 'move', 'click', 'double_click', 'drag', 'type', 'key', 'scroll']);

/** The window pixel an input command aims at, for the agent's cursor; null for a key or a text. */
function cuaAim(command: ComputerCommand): { x: number; y: number } | null {
  switch (command.command) {
    case 'move': case 'click': case 'double_click': case 'scroll': return { x: command.x ?? 0, y: command.y ?? 0 };
    case 'drag': return { x: command.fromX, y: command.fromY };
    default: return null;
  }
}

/**
 * Why an application cannot be opened, for this system and this engine. Cua Driver lists and launches
 * applications on macOS only for now, and the usual path has no safe resolution of a launcher name elsewhere.
 */
export function openUnsupportedMessage(platform: InputPlatform, cuaUp: boolean): string {
  if (platform === 'darwin') return 'Opening an application is unavailable: neither Cua Driver nor the macOS helper answers. Ask the user to open it.';
  const system = platform === 'win32' ? 'Windows' : 'Linux';
  return `Opening an application is not available on ${system} yet (${cuaUp ? 'Cua Driver cannot list or launch applications there' : 'Cua Driver is not running, and nothing else opens applications there'}). Ask the user to open it.`;
}

/** What one agent has with Cua: its session, the window it works in and the last capture it can aim at. */
interface CuaState {
  session: CuaSessionPort;
  /** The window the agent named last (focus_window, open_app, a11y_tree, a capture): where a key or a text goes. */
  current: string | null;
  /** The last Cua capture of a window: pixels aimed at are the pixels of this picture. Null after a whole-screen capture. */
  frame: { windowId: string; width: number; height: number; bounds?: WindowBounds } | null;
  /** Per window, the last tree read: the snapshot that Cua tokens are built on, and the answer to give when nothing changed. */
  reads: Map<string, { snapshotId: string; key: string; tree: A11yTree }>;
  /**
   * The last annotated capture: what a number means until the next capture. `snapshotId` is the Cua read the
   * numbers were taken from, so a window read again (which stales its tokens) makes them stale too.
   */
  marks: { windowId: string; snapshotId: string; windowBounds: WindowBounds | null; marks: readonly CuaMark[]; pixels: readonly DrawnMark[] } | null;
  apps: { at: number; byPid: Map<number, CuaAppInfo> } | null;
  /** The agent's cursor drawn by Cua, started with the session and stopped with it (never null once started). */
  cursor: AgentCursor | null;
  /** The virtual screen of the session, when the settings ask for one; released with the session. */
  display: AgentDisplay | null;
  /** Windows already moved onto the virtual screen: each is placed once. */
  placed: Set<string>;
  /** The overlay was set up for this session (it is set up again after a Stop and a resume). */
  begun: boolean;
  settings: AgentCursorSettings;
}

/** A typed text worth checking: one that would show in a field (whitespace alone may change nothing). */
const VERIFIABLE_TEXT = /\S/;

/** One prerequisite as the setup card shows it. `unsupported`: nothing the person can do on this machine. */
export type ComputerCheck = 'ok' | 'missing' | 'unsupported';

export interface ComputerChecks {
  desktop: ComputerCheck;
  /** macOS Accessibility grant. */
  accessibility?: ComputerCheck;
  /** macOS Screen Recording grant. */
  screen?: ComputerCheck;
  /** `osascript` on macOS, `xdotool` on Linux. */
  inputTool?: ComputerCheck;
  /** Linux: an X11 session (Wayland is `unsupported`). */
  session?: ComputerCheck;
  /** The accessibility tree. Optional: without it the agent works from screenshots. */
  a11y?: ComputerCheck;
}

export interface ComputerStatus {
  platform: string;
  available: boolean;
  reason?: ComputerUnavailableReason;
  display: { width: number; height: number; scaleFactor: number };
  active: boolean;
  stopped: boolean;
  checks: ComputerChecks;
  /** macOS: Screen Recording was granted while the app ran, and captures stay empty until it restarts. */
  needsRestart: boolean;
  /** macOS: the helper app answered; the grants to give are its own, under this name. */
  helper?: { name: string; version: string };
  /** `cua` when windows and inputs go through Cua Driver; absent when the scripts, xdotool or PowerShell do. */
  engine?: 'cua';
  /** Install and grant state of Cua Driver for the setup card; absent when this build has no installer. */
  cua?: CuaSetupSummary;
  /** An agent action was refused because the screen is locked, asleep or not this user's: the banner says it is waiting. */
  screenLocked: boolean;
  /** macOS, with the helper: the state of the session as the helper last read it. */
  screen?: ScreenState;
  /**
   * macOS, with the helper: a grant was asked for a while ago, the helper was started again since, and it
   * is still missing. Either the person has not ticked it yet, or macOS keeps an entry that no longer
   * applies: the card then offers to repair the permissions.
   */
  staleGrant: boolean;
}

/** The session as the macOS helper reports it (PROTOCOL.md, `status`). */
export interface ScreenState { locked: boolean; asleep: boolean; onConsole: boolean }

interface Probe { reason: ComputerUnavailableReason | null; checks: ComputerChecks }

const PROBE_TTL_MS = 3000;
/** The setup card polls; Cua's install state is read with its CLI, so not on every poll. */
const CUA_SETUP_TTL_MS = 15_000;
/** One system prompt per missing grant and per minute: an agent retrying must not stack dialogs. */
const PERMISSION_ASK_INTERVAL_MS = 60_000;
const INPUT_TIMEOUT_NOTE = 'Input command failed.';
/**
 * What acts on the screen with the keyboard or the mouse: refused unless the foreground application is
 * on the agent's list. screenshot, list_windows and wait stay open (the capture shows the whole screen).
 */
/** What a background agent may not do: they use the screen, the mouse, the keyboard or the focus of the user. */
// What takes the user's screen, mouse or keyboard: the application in front must be allowed in the foreground mode.
// `focus_window` is judged on the window it targets, in `focus`.
const FOREGROUND_GATED = new Set(['screenshot', 'cursor_position', 'click', 'double_click', 'move', 'drag', 'type', 'key', 'scroll']);
// The mouse and the keyboard: refused on a window showing Timon, where only a person approves a card or a permission.
// What needs a screen that can be seen and driven: refused with `computer_screen_locked` while the session is
// locked, the screen saver runs, the display sleeps or another user is switched in. `wait_for` is added for its
// `stable` condition only. Reads through accessibility and `cursor_position` are not in it.
const SCREEN_GATED = new Set(['screenshot', 'click', 'double_click', 'move', 'drag', 'type', 'key', 'scroll', 'focus_window', 'open_app']);
/** The helper lets the display-sleep assertion go by itself after this long if nobody renews it. */
const KEEP_AWAKE_TTL_S = 60;
/** The assertion is renewed at most this often while actions keep coming. */
const KEEP_AWAKE_RENEW_MS = 20_000;
const SCREEN_LOCKED_MESSAGE = 'The screen cannot be used right now: it is locked, showing the screen saver, asleep, or another user\'s session is in front. '
  + 'Stop and tell the user, who must unlock it themselves. Never try to unlock it, wake it with the keyboard or type a password; '
  + 'wait for the user to say the screen is ready before trying again.';
const TIMON_PAGE_GATED = new Set(['click', 'double_click', 'move', 'drag', 'type', 'key', 'scroll']);
/**
 * After a grant was asked through the helper, a probe that still finds it missing starts the helper again
 * at most this often: Screen Recording only applies to a process started after it was ticked.
 */
const HELPER_RESTART_INTERVAL_MS = 10_000;
/** How long after the ask a grant still missing reads as possibly stale. */
const STALE_GRANT_AFTER_MS = 20_000;
/** Windows whose element bounds are kept for the ghost pointer's frame: the last trees an agent read. */
const BOUNDS_WINDOWS = 8;
/** The glide the ghost pointer draws for a drag, about as long as the drag itself. */
const DRAG_GLIDE_MS = 180;

/**
 * Listing the windows failed: say whether a system command ran out of time, which a busy window
 * system or a reader still walking a large tree can cause, rather than one sentence for every cause.
 */
function windowsFailure(error: unknown): ComputerCommandError {
  const { killed, code } = (error && typeof error === 'object' ? error : {}) as { killed?: unknown; code?: unknown };
  // Diagnostic mode only: which command failed and how. Window titles are never part of it.
  if (process.env.TIMON_COMPUTER_USE_DEBUG === '1') console.error(`[computer-use] listing the windows failed: ${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)}`);
  if (killed === true || code === 'ETIMEDOUT') return new ComputerCommandError('Listing the windows timed out: the window system did not answer in time. Try again.', 504, 'windows_failed');
  return new ComputerCommandError('Listing the windows failed.', 502, 'windows_failed');
}

/** The points of the screen an action aims at: where a click lands, a drag starts and ends. */
function actionPoints(action: InputAction): ScreenPoint[] {
  if (action.kind === 'drag') return [{ x: action.fromX, y: action.fromY }, { x: action.toX, y: action.toY }];
  if (action.kind === 'click' || action.kind === 'move' || action.kind === 'scroll') return [{ x: action.x, y: action.y }];
  return [];
}

function timonPageRefusal(subject: string): ComputerCommandError {
  return new ComputerCommandError(
    `${subject} shows a Timon page. An agent never clicks, types or acts in Timon: approving a card or a permission there is for the user alone. `
    + 'Bring another window to the front, or ask the user to do this step themselves.', 403, 'computer_timon_page');
}

/** The helper refused because the screen cannot be used (it checks too, in case it was locked after our read). */
function isScreenLocked(error: unknown): boolean {
  return error instanceof MacHelperError && error.code === 'screen_locked';
}

/** The helper's `screen` object; null when it is absent or unreadable (an older helper). */
function parseScreen(value: unknown): ScreenState | null {
  if (!value || typeof value !== 'object') return null;
  const { locked, asleep, onConsole } = value as Record<string, unknown>;
  return { locked: locked === true, asleep: asleep === true, onConsole: onConsole !== false };
}

export class ComputerUseService {
  private stopped = false;
  private lastAgentAt = 0;
  private activeTimer: NodeJS.Timeout | null = null;
  private frame: Frame | null = null;
  private probe: ({ at: number } & Probe) | null = null;
  private screenWasMissing = false;
  private queue: Promise<unknown> = Promise.resolve();
  private reported = { active: false, stopped: false, screenLocked: false };
  /** The last action was refused because the screen could not be used (cleared by the next one that passes). */
  private screenLocked = false;
  /** The state of the session at the last read of the helper's status. */
  private screen: ScreenState | null = null;
  /** The helper holds the display-sleep assertion for us, and when we last took or renewed it. */
  private awakeHeld = false;
  private awakeAt = 0;
  private asked = new Map<string, number>();
  /** The command being run is an agent's (commands run one at a time): only those are drawn. */
  private drawing = false;
  /** The agent behind it, for the pointer's label. */
  private agent: string | undefined;
  /** Screen bounds of the elements of the last trees read, by window then path: the frame of an a11y action. */
  private bounds = new Map<string, Map<string, A11yBounds>>();
  /** The last capture's marks when it was annotated; null after any capture that was not (computer-use-marks.ts). */
  private markSnapshot: MarkSnapshot | null = null;

  /** The helper answered at the last probe: its version, for the setup card. */
  private helperSeen: { version: string } | null = null;
  /** When a grant was last asked through the helper (0: never in this run), and when the helper last restarted. */
  private helperAskedAt = 0;
  private helperRestartedAt = 0;
  /** The helper already showed its system prompts once: a second ask opens the Settings pane. */
  private helperPrompted = false;
  /** What the helper listed under `status.features` at its last read: `virtual_input` allows the free-pointer mode. */
  private helperFeatures: ReadonlySet<string> = new Set();
  /**
   * The free-pointer mode: the window each agent works in, its "foreground" while the person keeps theirs. Set by
   * focus_window, open_app or a window capture of an application in that mode; dropped when the window goes.
   */
  private virtualWindows = new Map<string, string>();
  /** Applications that left a posted text untaken in this session: refused in the free-pointer mode until a restart. */
  private virtualRefused = new Set<string>();
  /** Where the agent's pointer last acted in the free-pointer mode, in points of the display: its cursor_position. */
  private virtualPoint: { x: number; y: number } | null = null;

  /** Cua answered at the start of the current command (see `cuaAvailable`). */
  private cuaUp = false;
  /** When Cua last failed to start; 0 when it has not. */
  private cuaDownAt = 0;
  private cuaStates = new Map<string, CuaState>();
  private cuaSetupCache: { at: number; summary: CuaSetupSummary } | null = null;

  private readonly a11y: A11yBackend;
  /** Every system call: the injected executor, with the macOS helper beside it when there is one. */
  private readonly exec: Exec;

  constructor(private readonly deps: ComputerUseDeps) {
    this.exec = deps.platform === 'darwin' && deps.macHelper ? withMacHelper(deps.exec, deps.macHelper) : deps.exec;
    this.a11y = deps.a11y ?? selectA11yBackend(deps.platform, this.exec);
  }

  private get helper(): MacHelperControl | null {
    return this.deps.platform === 'darwin' ? this.deps.macHelper ?? null : null;
  }

  private now(): number { return (this.deps.now ?? Date.now)(); }
  private get activeMs(): number { return this.deps.activeMs ?? 8000; }
  get isStopped(): boolean { return this.stopped; }
  get isActive(): boolean { return !this.stopped && this.lastAgentAt > 0 && this.now() - this.lastAgentAt < this.activeMs; }

  /** Pushes the state to the indicator when it changed. */
  private publish(): void {
    const state = { active: this.isActive, stopped: this.stopped, screenLocked: this.screenLocked && this.isActive };
    if (state.active === this.reported.active && state.stopped === this.reported.stopped && state.screenLocked === this.reported.screenLocked) return;
    this.reported = state;
    this.deps.onState?.(state);
  }

  private touch(): void {
    this.lastAgentAt = this.now();
    this.armIdleTimer();
    this.publish();
  }

  /** After the same quiet delay as the "agent active" banner, the display may sleep again and the waiting banner goes. */
  private armIdleTimer(): void {
    if (this.activeTimer) clearTimeout(this.activeTimer);
    this.activeTimer = setTimeout(() => { this.activeTimer = null; this.screenLocked = false; this.setAwake(false); this.cuaEndOverlays(); this.publish(); }, this.activeMs + 50);
    this.activeTimer.unref();
  }

  /**
   * Holds the display awake while an agent works (macOS, with the helper), and lets it go. The helper
   * also drops it by itself after KEEP_AWAKE_TTL_S, so a Timon that dies does not keep the screen lit.
   * Never awaited: a slow helper must not slow the action, and a failure only means the display may sleep.
   */
  private setAwake(on: boolean): void {
    const helper = this.helper;
    if (!helper) return;
    if (on) {
      let wanted = true;
      try { wanted = this.deps.keepAwake?.() ?? true; } catch { /* unreadable: the default */ }
      if (!wanted) { this.setAwake(false); return; }
      if (this.awakeHeld && this.now() - this.awakeAt < KEEP_AWAKE_RENEW_MS) return;
      this.awakeHeld = true;
      this.awakeAt = this.now();
      helper.call('keep_awake', { on: true, ttlSeconds: KEEP_AWAKE_TTL_S }).catch(() => { this.awakeHeld = false; });
      return;
    }
    if (!this.awakeHeld) return;
    this.awakeHeld = false;
    helper.call('keep_awake', { on: false }).catch(() => undefined);
  }

  /**
   * The screen is gated for an agent only. Without the helper nothing is read and nothing is refused
   * (the scripts cannot tell a locked session without a tool this app does not ship).
   */
  private async refuseUnusableScreen(command: ComputerCommand): Promise<void> {
    const needs = SCREEN_GATED.has(command.command) || (command.command === 'wait_for' && command.condition.kind === 'stable');
    if (!needs || !this.helper) return;
    let state: ScreenState | null = null;
    try { state = parseScreen((await this.helper.call('status'))?.screen); } catch { /* the helper itself refuses a locked screen */ }
    this.screen = state;
    if (!state || (!state.locked && !state.asleep && state.onConsole)) {
      if (this.screenLocked) { this.screenLocked = false; this.publish(); }
      return;
    }
    // The banner shows an agent waiting, though nothing was done: no assertion is taken for it.
    this.screenLocked = true;
    this.lastAgentAt = this.now();
    this.armIdleTimer();
    this.publish();
    throw new ComputerCommandError(SCREEN_LOCKED_MESSAGE, 409, 'computer_screen_locked');
  }

  /** Called by the global shortcut and the indicator's button: same effect as the `stop` command. */
  stop(): void {
    this.stopped = true;
    this.cuaEndOverlays();
    if (this.activeTimer) { clearTimeout(this.activeTimer); this.activeTimer = null; }
    this.screenLocked = false;
    this.setAwake(false);
    this.publish();
  }

  resume(): void {
    this.stopped = false;
    this.lastAgentAt = 0;
    this.publish();
  }

  dispose(): void {
    if (this.activeTimer) clearTimeout(this.activeTimer);
    this.activeTimer = null;
    this.setAwake(false);
    // Cua's cursor overlay and recording are cleaned once per session.
    this.cuaEndOverlays();
    for (const state of this.cuaStates.values()) void state.session.end();
    this.cuaStates.clear();
  }

  private async probed(): Promise<Probe> {
    if (this.probe && this.now() - this.probe.at < PROBE_TTL_MS) return this.probe;
    const result = await this.probeSystem();
    this.probe = { at: this.now(), ...result };
    return this.probe;
  }

  private async unavailableReason(): Promise<ComputerUnavailableReason | null> {
    return (await this.probed()).reason;
  }

  /** Every prerequisite is checked, not only the first one missing: the setup card lists them all. */
  private async probeSystem(): Promise<Probe> {
    this.cuaUp = await this.cuaAvailable();
    const probe = await this.probePlatform();
    // Never a reason to refuse the other commands: the screen and the input work without the tree.
    try { probe.checks.a11y = await this.a11y.probe(); } catch { probe.checks.a11y = 'missing'; }
    return probe;
  }

  private async probePlatform(): Promise<Probe> {
    const { platform, env } = this.deps;
    const checks: ComputerChecks = { desktop: this.deps.display() === null ? 'missing' : 'ok' };
    if (platform === 'darwin') {
      // Cua's own app holds the grants when it drives: they are the ones to ask for.
      const helped = (await this.cuaGrants()) ?? await this.helperGrants();
      if (helped) {
        checks.inputTool = 'ok';
        checks.accessibility = helped.accessibility ? 'ok' : 'missing';
        checks.screen = helped.screen ? 'ok' : 'missing';
        const reason = checks.desktop === 'missing' ? 'no-desktop'
          : checks.screen === 'missing' ? 'permission-screen'
          : checks.accessibility === 'missing' ? 'permission-accessibility' : null;
        return { reason, checks };
      }
      const screen = this.deps.screenPermission();
      checks.screen = screen === 'granted' || screen === 'unknown' ? 'ok' : 'missing';
      if (checks.screen === 'missing') this.screenWasMissing = true;
      checks.inputTool = 'ok';
      try {
        const out = await this.exec(macCommand(MAC_TRUST_SCRIPT));
        checks.accessibility = out.stdout.trim() === 'true' ? 'ok' : 'missing';
      } catch { checks.inputTool = 'missing'; checks.accessibility = 'missing'; }
      const reason = checks.desktop === 'missing' ? 'no-desktop'
        : checks.screen === 'missing' ? 'permission-screen'
        : checks.inputTool === 'missing' ? 'no-input-tool'
        : checks.accessibility === 'missing' ? 'permission-accessibility' : null;
      return { reason, checks };
    }
    if (platform === 'win32') return { reason: checks.desktop === 'missing' ? 'no-desktop' : null, checks };
    if (platform === 'linux') {
      // Under Wayland, DISPLAY (XWayland) can be set too, and xdotool then only reaches X11 windows:
      // a launcher that drops XDG_SESSION_TYPE must not make the session look like X11.
      const wayland = env.XDG_SESSION_TYPE === 'wayland' || (!!env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE !== 'x11');
      checks.session = wayland ? 'unsupported' : env.DISPLAY ? 'ok' : 'missing';
      checks.inputTool = 'missing';
      // Cua sends the events itself: xdotool is only the fallback.
      if (checks.session === 'ok' && this.cuaUp) checks.inputTool = 'ok';
      else if (checks.session === 'ok') {
        try { await this.exec({ file: 'xdotool', args: ['version'] }); checks.inputTool = 'ok'; } catch { /* absent */ }
      }
      const reason = checks.desktop === 'missing' ? 'no-desktop'
        : wayland ? 'wayland'
        : checks.session === 'missing' ? 'no-desktop'
        : checks.inputTool === 'missing' ? 'no-input-tool' : null;
      return { reason, checks };
    }
    return { reason: 'no-desktop', checks: { desktop: 'unsupported' } };
  }

  /** The helper's own grants, or null when it is not there (the scripts and Timon's grants are probed instead). */
  private async readHelperGrants(): Promise<{ accessibility: boolean; screen: boolean } | null> {
    const helper = this.helper;
    if (!helper) return null;
    let answer;
    try { answer = await helper.call('status'); } catch { answer = null; }
    this.helperSeen = answer ? { version: typeof answer.version === 'string' ? answer.version : '' } : null;
    this.helperFeatures = new Set(Array.isArray(answer?.features) ? answer.features.filter((feature): feature is string => typeof feature === 'string') : []);
    this.screen = parseScreen(answer?.screen);
    return answer ? { accessibility: answer.accessibility === true, screen: answer.screenRecording === true } : null;
  }

  /**
   * The helper's grants for the probe. While one asked for is still missing, the helper is started again
   * now and then: Screen Recording only reaches a process started after the box was ticked.
   */
  private async helperGrants(): Promise<{ accessibility: boolean; screen: boolean } | null> {
    const grants = await this.readHelperGrants();
    if (!grants || (grants.accessibility && grants.screen) || this.helperAskedAt === 0) return grants;
    if (this.now() - this.helperRestartedAt < HELPER_RESTART_INTERVAL_MS) return grants;
    this.helperRestartedAt = this.now();
    if (!(await this.helper!.restart())) return grants;
    // A new process: its own prompts may show again.
    this.helperPrompted = false;
    return (await this.readHelperGrants()) ?? grants;
  }

  /**
   * Asks the helper for its missing grants: its system prompts the first time, the Settings pane of each
   * missing one after that (macOS shows a prompt once, then only Settings can change the answer).
   */
  private async askHelper(reasons: ReadonlyArray<'permission-screen' | 'permission-accessibility'>): Promise<void> {
    const helper = this.helper;
    if (!helper || reasons.length === 0) return;
    this.helperAskedAt = this.now();
    // The restart that makes a new grant apply waits a little: the person is reading the prompt.
    this.helperRestartedAt = this.now();
    if (!this.helperPrompted) {
      this.helperPrompted = true;
      try { await helper.call('request_permissions'); } catch { /* the status shows what is still missing */ }
      return;
    }
    for (const reason of reasons) {
      try { await this.deps.openSettings?.(reason); } catch { /* the path on the card stays */ }
    }
  }

  async status(): Promise<ComputerStatus> {
    const display = this.deps.display();
    const { reason, checks } = await this.probed();
    const helper = this.helperSeen;
    const grantMissing = checks.accessibility === 'missing' || checks.screen === 'missing';
    const cuaSummary = await this.cuaSetupSummary();
    return {
      platform: this.deps.platform,
      available: reason === null,
      ...(reason ? { reason } : {}),
      display: { width: display?.width ?? 0, height: display?.height ?? 0, scaleFactor: display?.scaleFactor ?? 1 },
      active: this.isActive,
      stopped: this.stopped,
      checks,
      // The helper is started again by the service itself: Timon never needs to be.
      needsRestart: !helper && this.screenWasMissing && checks.screen === 'ok',
      ...(helper ? { helper: { name: MAC_HELPER_NAME, version: helper.version } } : {}),
      screenLocked: this.screenLocked,
      ...(this.cuaUp ? { engine: 'cua' as const } : {}),
      ...(cuaSummary ? { cua: cuaSummary } : {}),
      ...(helper && this.screen ? { screen: this.screen } : {}),
      staleGrant: !!helper && grantMissing && this.helperAskedAt > 0
        && this.now() - this.helperAskedAt >= STALE_GRANT_AFTER_MS && this.helperRestartedAt > this.helperAskedAt,
    };
  }

  /** The setup card's view of Cua Driver, read at most every few seconds: the reads run its CLI. */
  private async cuaSetupSummary(): Promise<CuaSetupSummary | null> {
    const port = this.deps.cuaSetup;
    if (!port) return null;
    if (this.cuaSetupCache && this.now() - this.cuaSetupCache.at < CUA_SETUP_TTL_MS) return this.cuaSetupCache.summary;
    let summary: CuaSetupSummary | null = null;
    try { summary = summariseCuaSetup(await port.read(), this.deps.platform); } catch { /* an unreadable driver reads as absent below */ }
    summary ??= summariseCuaSetup({ installed: false, binary: null, version: null, versionOk: false, updateAvailable: false, latestVersion: null, telemetry: 'unknown', permissions: null }, this.deps.platform);
    this.cuaSetupCache = { at: this.now(), summary };
    return summary;
  }

  /** Install, update or grant: a person's gesture only, run once; the next status reads the result afresh. */
  private async cuaGesture(kind: 'install' | 'update' | 'grant'): Promise<unknown> {
    const port = this.deps.cuaSetup;
    if (!port) throw new ComputerCommandError('Cua Driver setup is not available here.', 501, 'cua_setup_unavailable');
    try { await port[kind](); }
    catch (error) {
      this.cuaSetupCache = null;
      const hint = error instanceof CuaError && error.detail.hint ? ` ${error.detail.hint}` : '';
      throw new ComputerCommandError(`Cua Driver ${kind} failed.${hint}`, 502, `cua_${kind}_failed`);
    }
    this.cuaSetupCache = null;
    this.cuaDownAt = 0;
    this.probe = null;
    return { cua: kind, ...(await this.status()) };
  }

  /**
   * The person pressed "Allow": ask for every missing macOS grant now (no rate limit, a person asked).
   * Elsewhere nothing can be asked, so the status alone comes back.
   */
  private async requestPermissions(): Promise<unknown> {
    this.probe = null;
    const { checks } = await this.probed();
    const requested: Array<'permission-screen' | 'permission-accessibility'> = [];
    if (this.helperSeen) {
      if (checks.accessibility === 'missing') requested.push('permission-accessibility');
      if (checks.screen === 'missing') requested.push('permission-screen');
      await this.askHelper(requested);
    } else if (this.deps.platform === 'darwin' && this.deps.requestPermission) {
      if (checks.accessibility === 'missing' && checks.inputTool !== 'missing') requested.push('permission-accessibility');
      if (checks.screen === 'missing') requested.push('permission-screen');
      for (const reason of requested) {
        try { await this.deps.requestPermission(reason); } catch { /* the status shows what is still missing */ }
      }
    }
    this.probe = null;
    return { ...(await this.status()), requested };
  }

  /**
   * macOS keeps the grant of an older version of the app: the entry looks ticked but no longer applies.
   * `tccutil reset` clears this app's entry so the prompt can appear again. The bundle id comes from the app,
   * the service from the fixed kind: no argument of the caller reaches the command.
   */
  private async resetPermission(kind: PermissionKind): Promise<unknown> {
    await this.resetGrants([kind]);
    await this.askAgain([kind]);
    return { reset: kind, ...(await this.status()) };
  }

  /**
   * "Repair permissions": clears both macOS entries of whatever holds the grants (the helper, else this
   * app), starts the helper again so a fresh process asks, then asks for both. For an entry that looks
   * ticked but no longer applies, the usual case after the app that holds it changed.
   */
  private async repairPermissions(): Promise<unknown> {
    await this.resetGrants(['accessibility', 'screen']);
    await this.askAgain(['accessibility', 'screen']);
    return { repaired: true, ...(await this.status()) };
  }

  /**
   * `tccutil reset` for each kind. The bundle id is the helper's when it answers, this app's otherwise (read
   * from the app itself); the service comes from the fixed kind: no argument of the caller reaches the command.
   */
  private async resetGrants(kinds: readonly PermissionKind[]): Promise<void> {
    if (this.deps.platform !== 'darwin') throw new ComputerCommandError('Resetting a permission is only available on macOS.', 501, 'unsupported');
    if (!this.helperSeen) { this.probe = null; await this.probed(); }
    const bundle = this.helperSeen ? this.helper!.bundleId : this.deps.bundleId?.() ?? null;
    if (!bundle || !/^[A-Za-z0-9.-]{1,200}$/.test(bundle)) throw new ComputerCommandError('The identifier of this app could not be read.', 501, 'reset_unavailable');
    for (const kind of kinds) {
      try {
        await this.exec({ file: 'tccutil', args: ['reset', kind === 'screen' ? 'ScreenCapture' : 'Accessibility', bundle] });
      } catch { throw new ComputerCommandError('Resetting the permission failed.', 502, 'reset_failed'); }
    }
    this.probe = null;
  }

  /** Asks at once for grants just reset: the entries are gone, so the system prompts show. */
  private async askAgain(kinds: readonly PermissionKind[]): Promise<void> {
    const reasons = kinds.map((kind) => (kind === 'screen' ? 'permission-screen' : 'permission-accessibility') as 'permission-screen' | 'permission-accessibility');
    const helper = this.helperSeen ? this.helper : null;
    if (helper) {
      // A process that read its grants before the reset may keep them: a new one asks afresh.
      this.helperRestartedAt = this.now();
      try { await helper.restart(); } catch { /* the status shows whether it came back */ }
      this.helperPrompted = false;
      await this.askHelper(reasons);
    } else {
      for (const reason of reasons) {
        try { await this.deps.requestPermission?.(reason, true); } catch { /* the status shows what is still missing */ }
      }
    }
    this.probe = null;
  }

  /** One command at a time: two inputs interleaved would be worse than a short wait. */
  handle(
    actor: ComputerActor, command: ComputerCommand, allowedApps: readonly (string | AllowedApp)[] = [], mode: ComputerUseMode = 'foreground', everything: AllAppsScope | null = null, agent?: string,
  ): Promise<unknown> {
    // A bare name takes `mode`, the agent's default.
    const apps = allowedApps.map((entry): AllowedApp => (typeof entry === 'string' ? { app: entry, mode } : entry));
    const run = this.queue.then(() => {
      this.drawing = actor === 'agent';
      this.agent = this.drawing ? agent : undefined;
      return this.dispatch(actor, command, { apps, everything }).catch((error: unknown) => {
        // The helper checks the screen too, in case it was locked between our read and its action.
        if (actor === 'agent' && isScreenLocked(error)) {
          this.screenLocked = true;
          this.publish();
          throw new ComputerCommandError(SCREEN_LOCKED_MESSAGE, 409, 'computer_screen_locked');
        }
        throw error;
      });
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async dispatch(actor: ComputerActor, command: ComputerCommand, access: AppAccess): Promise<unknown> {
    if (command.command === 'status') return this.status();
    if (command.command === 'request_permissions' || command.command === 'restart_app') {
      if (actor !== 'human') throw new ComputerCommandError('Only a person can change the computer permissions or restart Timon.', 403, 'forbidden');
      if (command.command === 'request_permissions') return this.requestPermissions();
      const restart = this.deps.restart;
      if (!restart) throw new ComputerCommandError('Restarting is not available here.', 501, 'restart_unavailable');
      // After the answer left: the app quits right away.
      setTimeout(restart, 300).unref();
      return { restarting: true };
    }
    if (command.command === 'reset_permission') {
      if (actor !== 'human') throw new ComputerCommandError('Only a person can reset a computer permission.', 403, 'forbidden');
      return this.resetPermission(command.kind);
    }
    if (command.command === 'cursor_settings') {
      if (actor !== 'human') throw new ComputerCommandError('Only a person can change how the agent\'s cursor looks.', 403, 'forbidden');
      return this.cursorSettings(command.patch);
    }
    if (command.command === 'repair_permissions') {
      if (actor !== 'human') throw new ComputerCommandError('Only a person can repair the computer permissions.', 403, 'forbidden');
      return this.repairPermissions();
    }
    if (command.command === 'cua_install' || command.command === 'cua_update' || command.command === 'cua_grant') {
      if (actor !== 'human') throw new ComputerCommandError('Only a person can install, update or authorise Cua Driver.', 403, 'forbidden');
      return this.cuaGesture(command.command === 'cua_install' ? 'install' : command.command === 'cua_update' ? 'update' : 'grant');
    }
    if (command.command === 'stop' || command.command === 'resume') {
      if (actor !== 'human') throw new ComputerCommandError('Only a person can stop or resume computer use.', 403, 'forbidden');
      if (command.command === 'stop') this.stop(); else this.resume();
      return { stopped: this.stopped };
    }
    if (actor === 'agent' && this.stopped) {
      throw new ComputerCommandError('Computer use was stopped by the user.', 409, 'computer_stopped');
    }
    const reason = await this.unavailableReason();
    if (reason) {
      if (reason === 'permission-screen' || reason === 'permission-accessibility') await this.askPermission(reason);
      throw new ComputerCommandError(`Computer use is unavailable: ${reason}.`, 503, 'computer_unavailable');
    }
    const display = this.deps.display();
    if (!display) throw new ComputerCommandError('Computer use is unavailable: no-desktop.', 503, 'computer_unavailable');
    // Before anything is drawn or held: a locked screen is refused, not worked around.
    if (actor === 'agent') await this.refuseUnusableScreen(command);
    if (actor === 'agent') {
      this.touch();
      this.setAwake(true);
    }
    const platform = this.deps.platform as InputPlatform;
    // Cua first: every guard above has already run, and the application of the target window is judged
    // again inside, on the window the action really lands in.
    this.cuaUp = await this.cuaAvailable();
    if (this.cuaUp && CUA_ROUTED.has(command.command)) {
      const done = await this.cuaCommand(actor, display, command, access);
      if (done !== LEGACY) return done;
    }
    // Everything is refused except an explicit list: what takes the screen, mouse or keyboard needs the
    // application in front allowed in the foreground mode, each application carrying its own mode.
    // An application in the free-pointer mode is driven in its own window, whatever is in front: see virtualRoute.
    const route = actor === 'agent' && FOREGROUND_GATED.has(command.command)
      ? await this.virtualRoute(platform, display, access, command.command === 'screenshot' ? command.windowId : undefined)
      : null;
    if (actor === 'agent' && FOREGROUND_GATED.has(command.command) && !route) {
      const front = await readForegroundWindow(platform, this.exec);
      // Before the allowed applications: a browser on the list must not open Timon to the agent's clicks.
      if (TIMON_PAGE_GATED.has(command.command)) this.refuseTimonPage(front, 'The window in front');
      await this.requireForeground(front.app, access, 'The foreground application');
    }
    if (command.command === 'a11y_probe_app' && actor !== 'human') {
      throw new ComputerCommandError('Only a person can probe an application.', 403, 'forbidden');
    }
    if (route) {
      if (command.command === 'screenshot') return this.screenshot(actor, platform, display, command, access, route);
      if (command.command === 'cursor_position') {
        const point = this.virtualPoint ?? { x: route.region.x + route.region.width / 2, y: route.region.y + route.region.height / 2 };
        return pointsToImage(display, this.currentFrame(display), point.x, point.y);
      }
      return this.input(actor, platform, display, command, route);
    }
    switch (command.command) {
      case 'list_windows': return this.windows(platform);
      case 'focus_window': return this.focus(actor, platform, command.id, access);
      case 'open_app': return this.openApplication(actor, platform, command.app, access);
      case 'wait_for': return this.waitFor(actor, platform, display, command, access);
      case 'a11y_tree': return this.a11yTree(actor, platform, display, command, access);
      case 'a11y_action': return this.a11yAction(actor, platform, command, access, display);
      case 'a11y_probe_app': return this.probeApp(display, command.windowId);
      case 'screenshot': return this.screenshot(actor, platform, display, command, access);
      case 'cursor_position': {
        const point = this.deps.cursor();
        return pointsToImage(display, this.currentFrame(display), point.x, point.y);
      }
      case 'wait':
        await (this.deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(command.ms);
        return {};
      default: return this.input(actor, platform, display, command);
    }
  }

  private notAllowed(app: Parameters<typeof describeApp>[0], access: AppAccess, subject = 'The foreground application', needs: RefusedApp['needs'] = 'any'): ComputerCommandError {
    const where = app ? `${subject} is ${describeApp(app)}` : 'The foreground application could not be read';
    if (app && access.everything && isAppExcluded(app, access.everything.excluded)) {
      return new ComputerCommandError(`${where}, which this agent's excluded applications name, so this action is refused even with all applications allowed. Only the user can lift the exclusion.`, 403, 'computer_app_excluded');
    }
    const why = access.apps.length === 0 ? 'this agent has no allowed applications' : 'it is not in this agent\'s allowed applications';
    return new ComputerCommandError(`${where}, and ${why}, so this action is refused.`, 403, 'computer_app_not_allowed', this.refusedApp(app, needs));
  }

  /**
   * What the daemon may offer the person to allow from the conversation: the application's names.
   * Nothing for an unreadable application, nor for Timon itself, which no card ever offers.
   */
  private refusedApp(app: Parameters<typeof describeApp>[0], needs: RefusedApp['needs']): RefusedApp | undefined {
    if (!app) return undefined;
    let ownBundle: string | null = null;
    try { ownBundle = this.deps.bundleId?.() ?? null; } catch { /* the names still decide */ }
    if (isTimonApp(app, undefined, [], ownBundle)) return undefined;
    return { ...(app.name ? { name: app.name } : {}), ...(app.bundle ? { bundle: app.bundle } : {}), ...(app.exe ? { exe: app.exe } : {}), needs };
  }

  /**
   * Only a person approves what Timon asks (a card, a permission), and the app cannot tell an injected
   * click from theirs: an agent's input is refused on any window showing Timon, whatever its application.
   */
  private refuseTimonPage(window: { title: string; pid?: number }, subject: string): void {
    let own: readonly number[] = [];
    try { own = this.deps.ownPids?.() ?? []; } catch { /* unreadable: the title still decides */ }
    if (!isOwnProcess(window.pid, own)) {
      let origins: readonly string[] = [];
      try { origins = this.deps.timonOrigins?.() ?? []; } catch { /* an unreadable configuration: the title's product name still decides */ }
      if (!isTimonPage(window.title, origins)) return;
    }
    throw timonPageRefusal(subject);
  }

  /** The application must be allowed in any mode (reading and acting through accessibility). */
  private requireAllowed(app: Parameters<typeof describeApp>[0], access: AppAccess, subject: string, needs: RefusedApp['needs'] = 'any'): ComputerUseMode {
    const mode = appMode(app, access.apps, 'foreground', access.everything);
    if (!mode) throw this.notAllowed(app, access, subject, needs);
    return mode;
  }

  /**
   * The application must be allowed in the foreground mode: a background one is told to use accessibility.
   * One in the free-pointer mode is driven through its own window (virtualRoute); a path that would use the
   * real screen, pointer or keyboard for it instead is refused, never run.
   */
  private async requireForeground(app: Parameters<typeof describeApp>[0], access: AppAccess, subject: string): Promise<void> {
    const mode = this.requireAllowed(app, access, subject, 'foreground');
    const name = app?.name || app?.exe || app?.bundle || 'This application';
    if (mode === 'background') {
      throw new ComputerCommandError(`${name} is allowed in the background only: use a11y_tree / a11y_action. Screenshots, the mouse and the keyboard are refused for it.`, 403, 'computer_background_only', this.refusedApp(app, 'foreground'));
    }
    if (mode === 'virtual') {
      throw new ComputerCommandError(
        `${name} is allowed with a free pointer only: the user keeps the real pointer and keyboard. Name its window (focus_window, or screenshot with its windowId) and act there.`,
        403, 'computer_virtual_only');
    }
  }

  // ── The free-pointer mode ────────────────────────────────────────────────

  private get virtualKey(): string { return this.agent ?? ''; }

  /**
   * Whether this application can be driven with a free pointer here, or the refusal that proposes the
   * Foreground mode: the macOS helper must be there and list `virtual_input`, and the application must not
   * be known (from the study, or from a text it did not take in this session) to ignore posted events.
   */
  private requireVirtualInput(app: AppIdentity | null): void {
    const name = app?.name || app?.exe || app?.bundle || 'This application';
    const unsupported = (why: string) => new ComputerCommandError(
      `${name} is set to "Foreground, free pointer", but ${why}. Nothing was done, and the real pointer was not used instead. `
      + 'Ask the user to set this application to Foreground in the agent\'s allowed applications, then try again.',
      422, 'computer_virtual_input_unsupported', this.refusedApp(app, 'foreground'));
    if (this.deps.platform !== 'darwin') throw unsupported('the free pointer only exists on macOS');
    if (!this.helperSeen || !this.helper || !this.helperFeatures.has('virtual_input')) throw unsupported('the macOS helper on this computer is missing or too old to send events to one application');
    const key = virtualInputKey(app);
    if (key && this.virtualRefused.has(key)) throw unsupported('it did not take a text typed this way earlier in this session');
    if (virtualInputSupport(app, this.deps.virtualInputLists) === 'refuses') throw unsupported('it is known to ignore events sent to it without the real pointer');
  }

  /** The rectangle of the display a window covers, or `window_not_visible`. */
  private async windowRegion(platform: InputPlatform, display: DisplayInfo, entry: WindowEntry): Promise<Region> {
    let bounds;
    try { bounds = await windowBounds(platform, this.exec, entry, display.scaleFactor); }
    catch { throw new ComputerCommandError('Reading the window\'s position failed.', 502, 'windows_failed'); }
    const region = bounds ? clipToDisplay(display, bounds) : null;
    if (!region) {
      throw new ComputerCommandError('That window is minimised or not on the main screen: bring it forward with focus_window, or capture the whole screen.', 409, 'window_not_visible');
    }
    return region;
  }

  /**
   * Where an agent's screen command goes when it works with a free pointer, or null for the usual path (the
   * screen and the application in front). In order: a capture naming a window (`named`) of an application in
   * that mode; the window the agent last named (focus_window, open_app, a capture), as long as it is open and its
   * application still in that mode; the window in front, when its application is in that mode. The checks of
   * the window in front apply to this window instead: Timon is never a target, the application must be allowed.
   */
  private async virtualRoute(platform: InputPlatform, display: DisplayInfo, access: AppAccess, named?: string): Promise<VirtualRoute | null> {
    // With Cua a window is driven in the background whatever its mode: `cuaCommand` routes it, and the usual
    // path (the real screen) never serves a free-pointer application.
    if (this.cuaUp) return null;
    // Nothing to look up for an agent with no application in that mode: its commands take the usual path untouched.
    if (!access.apps.some((entry) => entry.mode === 'virtual') && access.everything?.mode !== 'virtual') {
      this.virtualWindows.delete(this.virtualKey);
      return null;
    }
    const virtualIn = (entry: WindowEntry | null | undefined): entry is WindowEntry => !!entry && appMode(entry.identity, access.apps, 'foreground', access.everything) === 'virtual';
    let entries: WindowEntry[];
    try { entries = await listWindowEntries(platform, this.exec); } catch (error) { throw windowsFailure(error); }
    let entry: WindowEntry | undefined;
    if (named && named !== FRONT_WINDOW) {
      // A capture of a named window: in that mode it becomes the agent's window; otherwise the usual checks run.
      entry = entries.find((one) => one.id === named);
      if (!virtualIn(entry)) return null;
    } else {
      const kept = this.virtualWindows.get(this.virtualKey);
      if (kept) {
        entry = entries.find((one) => one.id === kept);
        if (!virtualIn(entry)) { this.virtualWindows.delete(this.virtualKey); entry = undefined; }
      }
      if (!entry) {
        const front = entries.find((one) => one.focused);
        if (!virtualIn(front)) return null;
        entry = front;
      }
    }
    await this.refuseVirtualTimon(platform, entry);
    this.requireVirtualInput(entry.identity);
    const region = await this.windowRegion(platform, display, entry);
    this.virtualWindows.set(this.virtualKey, entry.id);
    return { entry, region };
  }

  /** Timon is never driven, with a free pointer or not: by its process, its window's titles, or its bundle. */
  private async refuseVirtualTimon(platform: InputPlatform, entry: WindowEntry): Promise<void> {
    let ownBundle: string | null = null;
    try { ownBundle = this.deps.bundleId?.() ?? null; } catch { /* the names still decide */ }
    let own: readonly number[] = [];
    try { own = this.deps.ownPids?.() ?? []; } catch { /* the title still decides */ }
    if (isTimonApp(entry.identity, entry.pid, own, ownBundle)) throw timonPageRefusal('That window');
    this.refuseTimonPage(entry, 'That window');
    const title = await readAccessibilityTitle(platform, this.exec, entry.id);
    if (title) this.refuseTimonPage({ title }, 'That window');
  }

  /**
   * One action with a free pointer: the helper posts it to the window's process (`input.target`), the real
   * pointer and the person's focus untouched. A text the window did not take is refused, and the application
   * with it for the rest of the session: no fallback to the real keyboard.
   */
  private async virtualInput(route: VirtualRoute, action: InputAction, display: DisplayInfo): Promise<void> {
    const helper = this.helper;
    if (!helper) throw new ComputerCommandError(INPUT_TIMEOUT_NOTE, 502, 'input_failed');
    // Built and dropped: it refuses a key name the way the usual path does, before anything is posted.
    buildInputCommand('darwin', action, display);
    const verify = action.kind === 'type' && VERIFIABLE_TEXT.test(action.text);
    let answer;
    try {
      answer = await helper.call('input', { action, target: { windowId: route.entry.id }, ...(verify ? { verify: true } : {}) }, MAC_HELPER_INPUT_TIMEOUT_MS);
    } catch (error) {
      if (isScreenLocked(error)) throw error;
      if (error instanceof MacHelperError && error.code === 'window_not_found') {
        this.virtualWindows.delete(this.virtualKey);
        throw new ComputerCommandError('That window is gone: list the windows and name another one.', 404, 'window_not_found');
      }
      // Never echo the error: for `type` it could carry the text.
      throw new ComputerCommandError(INPUT_TIMEOUT_NOTE, 502, 'input_failed');
    }
    if (verify && answer?.effect === 'unchanged') {
      const key = virtualInputKey(route.entry.identity);
      if (key) this.virtualRefused.add(key);
      this.requireVirtualInput(route.entry.identity);
    }
  }

  private async windows(platform: InputPlatform): Promise<unknown> {
    try { return await listWindows(platform, this.exec); }
    catch (error) { throw windowsFailure(error); }
  }

  /** The accessibility check as the commands need it: a refusal, with what the person can do, when the tree cannot be read. */
  private async requireA11y(): Promise<void> {
    const check = (await this.probed()).checks.a11y;
    if (check === 'ok') return;
    throw new ComputerCommandError(`The accessibility tree is unavailable on this machine (${check ?? 'missing'}). Work from screenshots instead.`, 503, 'a11y_unavailable');
  }

  private a11yFailure(error: unknown, fallback: string): ComputerCommandError {
    if (error instanceof A11yError) {
      if (error.kind === 'stale') return new ComputerCommandError('That element or window no longer exists: read the tree again with a11y_tree.', 409, 'a11y_element_stale');
      if (error.kind === 'too_large') {
        return new ComputerCommandError(
          'The accessibility tree of this window is too large to read in time. Pass a query (part of the element\'s name or its role), '
          + 'read a smaller window by its windowId, or lower maxDepth.', 504, 'a11y_tree_too_large');
      }
      if (error.kind === 'unsupported') {
        const possible = error.actions.length ? ` Possible actions: ${error.actions.join(', ')}.` : ' This element accepts no action.';
        return new ComputerCommandError(`That element cannot do this.${possible}`, 422, 'a11y_action_unsupported');
      }
    }
    // Never the backend's text: for set_value it could carry the value.
    return new ComputerCommandError(fallback, 502, 'a11y_failed');
  }

  private async a11yTree(
    actor: ComputerActor, platform: InputPlatform, display: DisplayInfo, command: Extract<ComputerCommand, { command: 'a11y_tree' }>, access: AppAccess,
  ): Promise<unknown> {
    await this.requireA11y();
    let windows;
    try { windows = await listWindows(platform, this.exec); }
    catch (error) { throw windowsFailure(error); }
    const info = command.windowId ? windows.find((window) => window.id === command.windowId) : windows.find((window) => window.focused);
    if (!info) throw new ComputerCommandError(command.windowId ? 'No open window has this id.' : 'No window is in front.', 404, 'window_not_found');
    let app;
    try { app = await windowApp(platform, this.exec, info.id); }
    catch { throw new ComputerCommandError('Reading the windows failed.', 502, 'windows_failed'); }
    if (actor === 'agent') this.requireAllowed(app, access, 'The application of that window');
    const query = command.query?.trim().toLowerCase();
    let raw;
    try { raw = await this.a11y.tree({ windowId: info.id, maxDepth: command.maxDepth, maxNodes: command.maxNodes, ...(query ? { query } : {}) }); }
    catch (error) { throw this.a11yFailure(error, 'Reading the accessibility tree failed.'); }
    this.keepBounds(info.id, raw.nodes);
    return buildTree({ id: info.id, title: info.title, app: info.app }, raw, { maxDepth: command.maxDepth, maxNodes: command.maxNodes, ...(query ? { query } : {}) }, display, this.currentFrame(display));
  }

  private async a11yAction(
    actor: ComputerActor, platform: InputPlatform, command: Extract<ComputerCommand, { command: 'a11y_action' }>, access: AppAccess,
    display?: DisplayInfo,
  ): Promise<unknown> {
    await this.requireA11y();
    // A mark names the element it numbered: the same checks follow as for its id.
    const id = command.mark !== undefined ? (await this.markAt(platform, display?.scaleFactor ?? 1, command.mark)).id : command.id;
    const target = parseElementId(id);
    if (!target) throw new ComputerCommandError('"id" must be an element id returned by a11y_tree.');
    let entry;
    try { entry = await findWindow(platform, this.exec, target.windowId); }
    catch { throw new ComputerCommandError('Reading the windows failed.', 502, 'windows_failed'); }
    if (!entry) throw this.a11yFailure(new A11yError('stale', 'No such window.'), '');
    const app = entry.identity;
    // Pressing a button through accessibility approves a card as surely as a click does. On macOS the
    // list's title comes from the window server; the window's AXTitle is judged as well.
    if (actor === 'agent') {
      this.refuseTimonPage(entry, 'That window');
      const title = await readAccessibilityTitle(platform, this.exec, entry.id);
      if (title) this.refuseTimonPage({ title }, 'That window');
    }
    // An application driven in the background never gets the user's focus, mouse or keyboard.
    const mode = actor === 'agent' ? this.requireAllowed(app, access, 'The application of that element') : 'foreground';
    const background = mode === 'background';
    if (background && command.action === 'focus') {
      throw new ComputerCommandError('This application is allowed in the background only: use a11y_tree and a11y_action. Focusing an element would take the user\'s focus.', 403, 'computer_background_only', this.refusedApp(app, 'foreground'));
    }
    if (display) this.frameElement(display, target.windowId, target.path);
    try {
      await this.a11y.act({ windowId: target.windowId, path: target.path, action: command.action, ...(command.value === undefined ? {} : { value: command.value }), ...(background ? { background: true } : {}) });
    } catch (error) {
      if (background && command.action === 'set_value' && error instanceof A11yError && error.kind === 'failed') {
        throw new ComputerCommandError('This field refused the value through accessibility, and an application allowed in the background only may not be typed into with the keyboard. Try another element, or ask the user to allow this application in the foreground mode.', 502, 'a11y_failed');
      }
      // Some toolkits refuse to write a field's text through accessibility (Chromium under Linux did,
      // CI run 46006353531): focus the element through accessibility, then select its content and type
      // the value with the keyboard. The keyboard goes to the application in front, so the allowed
      // applications are checked again on it, as for any typed text.
      if (command.action !== 'set_value' || !(error instanceof A11yError) || error.kind !== 'failed' || !display) {
        throw this.a11yFailure(error, 'The accessibility action failed.');
      }
      try { await this.a11y.act({ windowId: target.windowId, path: target.path, action: 'focus' }); }
      catch (focusError) { throw this.a11yFailure(focusError, 'The accessibility action failed.'); }
      await (this.deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(150);
      if (mode === 'virtual') {
        // With a free pointer the keys go to the element's own window, never to the application in front.
        await this.refuseVirtualTimon(platform, entry);
        this.requireVirtualInput(app);
        const route: VirtualRoute = { entry, region: await this.windowRegion(platform, display, entry) };
        await this.input(actor, platform, display, { command: 'key', keys: 'cmd+a' }, route);
        if ((command.value ?? '') !== '') await this.input(actor, platform, display, { command: 'type', text: command.value ?? '' }, route);
        else await this.input(actor, platform, display, { command: 'key', keys: 'Backspace' }, route);
        return { ok: true, via: 'keyboard' };
      }
      if (actor === 'agent') {
        const front = await readForegroundWindow(platform, this.exec);
        this.refuseTimonPage(front, 'The window in front');
        await this.requireForeground(front.app, access, 'The foreground application');
      }
      await this.input(actor, platform, display, { command: 'key', keys: platform === 'darwin' ? 'cmd+a' : 'ctrl+a' });
      if ((command.value ?? '') !== '') await this.input(actor, platform, display, { command: 'type', text: command.value ?? '' });
      else await this.input(actor, platform, display, { command: 'key', keys: 'Backspace' });
      return { ok: true, via: 'keyboard' };
    }
    return { ok: true };
  }

  private async focus(actor: ComputerActor, platform: InputPlatform, id: string, access: AppAccess): Promise<unknown> {
    let app;
    try { app = await windowApp(platform, this.exec, id); }
    catch { throw new ComputerCommandError('Reading the windows failed.', 502, 'windows_failed'); }
    if (!app) throw new ComputerCommandError('No open window has this id.', 404, 'window_not_found');
    if (actor === 'agent' && this.requireAllowed(app, access, 'The application of that window', 'foreground') === 'virtual') {
      // With a free pointer nothing comes forward: the window becomes the one the agent works in.
      const entry = await findWindow(platform, this.exec, id).catch(() => { throw new ComputerCommandError('Reading the windows failed.', 502, 'windows_failed'); });
      if (!entry) throw new ComputerCommandError('No open window has this id.', 404, 'window_not_found');
      await this.refuseVirtualTimon(platform, entry);
      this.requireVirtualInput(entry.identity);
      this.virtualWindows.set(this.virtualKey, entry.id);
      return { focused: true, virtual: true };
    }
    // An agent only brings forward the windows of the applications it may drive in the foreground.
    if (actor === 'agent') {
      await this.requireForeground(app, access, 'The application of that window');
      this.virtualWindows.delete(this.virtualKey);
    }
    let focused = false;
    try { focused = await focusWindow(platform, this.exec, id); }
    catch (error) { if (isScreenLocked(error)) throw error; throw new ComputerCommandError('Bringing the window forward failed.', 502, 'windows_failed'); }
    return { focused };
  }

  /**
   * Launches an application, or brings it forward when it runs. Judged as `focus_window` is, on the
   * application the argument RESOLVES to (its bundle id, name and executable), before anything starts:
   * it must be allowed in the foreground mode and not excluded, and Timon itself is never opened.
   */
  private async openApplication(actor: ComputerActor, platform: InputPlatform, spec: string, access: AppAccess): Promise<unknown> {
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    try {
      const app = await resolveApp(platform, this.exec, spec);
      if (actor === 'agent') {
        let own: readonly number[] = [];
        try { own = this.deps.ownPids?.() ?? []; } catch { /* the names still decide */ }
        let ownBundle: string | null = null;
        try { ownBundle = this.deps.bundleId?.() ?? null; } catch { /* idem */ }
        if (isTimonApp(app.identity, app.pid, own, ownBundle)) {
          throw new ComputerCommandError('Timon itself cannot be opened by an agent: only the user acts in Timon, where cards and permissions are approved.', 403, 'computer_timon_page');
        }
        if (this.requireAllowed(app.identity, access, 'That application', 'foreground') === 'virtual') {
          // With a free pointer it opens behind the person's window, and its first window becomes the agent's.
          this.requireVirtualInput(app.identity);
          const opened = await openApp(platform, this.exec, spec, app, sleep, { activate: false });
          if (opened.windowId) this.virtualWindows.set(this.virtualKey, opened.windowId);
          return { ...opened, virtual: true };
        }
        await this.requireForeground(app.identity, access, 'That application');
        this.virtualWindows.delete(this.virtualKey);
      }
      return await openApp(platform, this.exec, spec, app, sleep);
    } catch (error) {
      if (!(error instanceof AppOpenError)) throw error instanceof ComputerCommandError || isScreenLocked(error) ? error : new ComputerCommandError('Opening the application failed.', 502, 'app_launch_failed');
      if (error.kind === 'unsupported') throw new ComputerCommandError(openUnsupportedMessage(platform, this.cuaUp), 501, 'open_app_unsupported');
      if (error.kind === 'not_found') {
        throw new ComputerCommandError(`${error.message} Check its name with the user (the name shown in the Dock, a bundle identifier such as com.apple.TextEdit, or the path of the .app).`, 404, 'app_not_found');
      }
      throw new ComputerCommandError(error.message, 502, 'app_launch_failed');
    }
  }

  /**
   * `wait_for`: hands back control as soon as a window, the foreground application, an element or a still
   * screen is seen, instead of a fixed pause. A deadline that passes is `met: false`, never an error.
   * Judged like the reads it replaces: a window or the foreground can be waited on for any application,
   * an element needs its window's application allowed (in any mode, as `a11y_tree`), and a still screen
   * is a capture, so the application in front (or the window's) must be allowed in the foreground mode, as
   * for `screenshot`. The helper does the polling when it can, else this class does, through the same reads.
   */
  private async waitFor(
    actor: ComputerActor, platform: InputPlatform, display: DisplayInfo, command: Extract<ComputerCommand, { command: 'wait_for' }>, access: AppAccess,
  ): Promise<unknown> {
    const { condition, timeoutMs } = command;
    const clock: PollClock = { now: () => this.now(), sleep: this.deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))) };
    // The user's stop ends a wait that polls from here; one held by the helper ends at its own deadline.
    const interrupted = (): void => {
      if (actor === 'agent' && this.stopped) throw new ComputerCommandError('Computer use was stopped by the user.', 409, 'computer_stopped');
    };
    const answer = (met: boolean, waitedMs: number, extra: Record<string, unknown> = {}) => ({ met, waitedMs, condition: condition.kind, ...extra });
    const fromHelper = (reply: Record<string, unknown>) => {
      const { met, waitedMs, ...rest } = reply;
      return answer(met === true, typeof waitedMs === 'number' ? waitedMs : 0, rest);
    };
    switch (condition.kind) {
      case 'window': {
        const helped = await this.helperWait({ kind: 'window', match: condition.match, ...(condition.gone ? { gone: true } : {}), timeoutMs });
        if (helped) return fromHelper(helped);
        const { found, waitedMs } = await pollUntil(clock, timeoutMs, WAIT_FOR_POLL_MS, async () => {
          let windows;
          try { windows = await listWindows(platform, this.exec); } catch (error) { throw windowsFailure(error); }
          const hit = windows.find((window) => textMatches(window.title, condition.match) || textMatches(window.app, condition.match));
          if (condition.gone) return hit ? null : {};
          return hit ? { windowId: hit.id } : null;
        }, interrupted);
        return answer(found !== null, waitedMs, found ?? {});
      }
      case 'foreground': {
        const helped = await this.helperWait({ kind: 'foreground', app: condition.app, timeoutMs });
        if (helped) return fromHelper(helped);
        const { found, waitedMs } = await pollUntil(clock, timeoutMs, WAIT_FOR_POLL_MS, async () => {
          let front;
          try { front = await readForegroundWindow(platform, this.exec); } catch (error) { throw windowsFailure(error); }
          if (!appMatches(front.app, condition.app)) return null;
          return { app: front.app?.name ?? '', ...(front.app?.bundle ? { bundle: front.app.bundle } : {}), ...(front.pid === undefined ? {} : { pid: front.pid }) };
        }, interrupted);
        return answer(found !== null, waitedMs, found ?? {});
      }
      case 'element': {
        await this.requireA11y();
        const query = condition.query.toLowerCase();
        // The window is the one asked for or, without an id, the one in front; once found it is kept.
        let pinned: string | null = null;
        const target = async (): Promise<string | null> => {
          if (pinned) return pinned;
          let windows;
          try { windows = await listWindows(platform, this.exec); } catch (error) { throw windowsFailure(error); }
          const wanted = condition.windowId && condition.windowId !== FRONT_WINDOW ? condition.windowId : null;
          const info = wanted ? windows.find((window) => window.id === wanted) : windows.find((window) => window.focused);
          if (!info) return null;
          let app;
          try { app = await windowApp(platform, this.exec, info.id); } catch { throw new ComputerCommandError('Reading the windows failed.', 502, 'windows_failed'); }
          if (actor === 'agent') this.requireAllowed(app, access, 'The application of that window');
          pinned = info.id;
          return pinned;
        };
        const first = await target();
        if (first) {
          const helped = await this.helperWait({ kind: 'element', windowId: first, query, timeoutMs });
          if (helped) return fromHelper(helped);
        }
        const { found, waitedMs } = await pollUntil(clock, timeoutMs, WAIT_FOR_ELEMENT_POLL_MS, async () => {
          const windowId = await target();
          if (!windowId) return null;
          let raw;
          try { raw = await this.a11y.tree({ windowId, maxDepth: A11Y_DEFAULT_MAX_DEPTH, maxNodes: A11Y_MAX_NODES, query }); }
          catch (error) {
            // A window that went away, or a tree too slow to read this time, is just "not yet".
            if (error instanceof A11yError && (error.kind === 'stale' || error.kind === 'too_large')) return null;
            throw this.a11yFailure(error, 'Reading the accessibility tree failed.');
          }
          const node = firstElementMatching(raw.nodes, query);
          return node ? { elementId: elementId(windowId, node.path) } : null;
        }, interrupted);
        return answer(found !== null, waitedMs, found ?? {});
      }
      case 'stable': {
        // What it reads is a capture of the screen: the application in front (or the window's) must be allowed in the foreground mode.
        let target: CaptureTarget | null = null;
        // With a free pointer, the agent's window alone is watched, as its captures show it.
        const route = actor === 'agent' ? await this.virtualRoute(platform, display, access, condition.windowId) : null;
        if (route) target = { region: route.region, window: { id: route.entry.id }, windowOnly: true };
        else if (condition.windowId) target = await this.captureWindow(actor, platform, display, condition.windowId, access);
        else if (actor === 'agent') {
          let front;
          try { front = await readForegroundWindow(platform, this.exec); } catch (error) { throw windowsFailure(error); }
          await this.requireForeground(front.app, access, 'The foreground application');
        }
        const helped = await this.helperWait({
          kind: 'stable', quietMs: condition.quietMs, ...(target ? { windowId: target.window.id } : {}), ...(target?.windowOnly ? { windowOnly: true } : {}), timeoutMs, ...this.captureExclusions(),
        });
        if (helped) return fromHelper(helped);
        // Fallback: the digest of a small capture, equal bytes meaning an equal picture. Coarser than the helper's, which tolerates a caret.
        const size = screenshotSize(display, 64, target?.region);
        let last: string | null = null;
        let quietSince = this.now();
        const { found, waitedMs } = await pollUntil(clock, timeoutMs, WAIT_FOR_POLL_MS, async () => {
          const picture = await this.capture(size, target);
          if (!picture || picture.length === 0) throw new ComputerCommandError('Computer use is unavailable: permission-screen.', 503, 'computer_unavailable');
          const digest = pictureDigest(picture);
          if (digest !== last) { last = digest; quietSince = this.now(); return null; }
          return this.now() - quietSince >= condition.quietMs ? { quietMs: condition.quietMs } : null;
        }, interrupted);
        return answer(found !== null, waitedMs, found ?? {});
      }
    }
  }

  /** What a capture leaves out: Timon's own processes and overlay windows, as `capture` passes them. */
  private captureExclusions(): { excludePids: number[]; excludeWindows: number[] } {
    let pids: readonly number[] = [];
    let windows: readonly number[] = [];
    try { pids = this.deps.ownPids?.() ?? []; } catch { /* the helper still leaves out Timon's ghost pointer */ }
    try { windows = this.deps.overlayWindows?.() ?? []; } catch { /* idem */ }
    return { excludePids: [...new Set([...pids, process.pid])], excludeWindows: [...windows] };
  }

  /**
   * The helper's own `wait_for`, which polls inside and answers once; null when there is no helper or it
   * is too old to know the command (the caller then polls). Its socket gets the wait plus a margin.
   */
  private async helperWait(args: Record<string, unknown> & { timeoutMs: number }): Promise<Record<string, unknown> | null> {
    const helper = this.helperSeen ? this.helper : null;
    if (!helper) return null;
    try { return await helper.call('wait_for', args, args.timeoutMs + 5000); }
    catch (error) {
      if (error instanceof MacHelperError) {
        if (error.code === 'unknown_command') return null;
        if (error.code === 'window_not_found') throw new ComputerCommandError('No open window has this id.', 404, 'window_not_found');
        if (error.code === 'window_not_visible') throw new ComputerCommandError('That window is minimised or not on the main screen: bring it forward with focus_window, or wait on the whole screen.', 409, 'window_not_visible');
        if (error.code === 'screen_recording_denied' || error.code === 'accessibility_denied') throw new ComputerCommandError('Computer use is unavailable: a permission is missing.', 503, 'computer_unavailable');
        if (error.code === 'a11y_element_stale') return null;
      }
      if (error instanceof MacHelperLost) throw new ComputerCommandError('The computer use helper did not answer in time.', 504, 'wait_failed');
      throw new ComputerCommandError('Waiting failed.', 502, 'wait_failed');
    }
  }

  /** For a person adding an application: is its accessibility tree rich enough to be driven in the background? */
  private async probeApp(display: DisplayInfo, windowId: string): Promise<unknown> {
    await this.requireA11y();
    let raw;
    try { raw = await this.a11y.tree({ windowId, maxDepth: A11Y_DEFAULT_MAX_DEPTH, maxNodes: A11Y_PROBE_MAX_NODES }); }
    catch (error) { throw this.a11yFailure(error, 'Reading the accessibility tree failed.'); }
    const tree = buildTree({ id: windowId, title: '', app: '' }, raw, { maxDepth: A11Y_DEFAULT_MAX_DEPTH, maxNodes: A11Y_PROBE_MAX_NODES }, display, this.currentFrame(display));
    const verdict = probeVerdict(tree.nodes);
    // Whether the free pointer is worth offering: known to work with this application, and possible here.
    let app: AppIdentity | null = null;
    try { app = await windowApp(this.deps.platform as InputPlatform, this.exec, windowId); } catch { /* no suggestion */ }
    const possible = this.deps.platform === 'darwin' && !!this.helperSeen && this.helperFeatures.has('virtual_input');
    const known = virtualInputSupport(app, this.deps.virtualInputLists);
    return { ...verdict, ...(possible && known !== 'unknown' ? { virtualInput: known } : {}) };
  }

  /**
   * The first refused action is what shows the person the system prompt: without it, a grant
   * that was never asked for stays missing and nothing tells them where to give it.
   */
  private async askPermission(reason: 'permission-screen' | 'permission-accessibility'): Promise<void> {
    const request = this.deps.requestPermission;
    if (!request && !this.helperSeen) return;
    const last = this.asked.get(reason);
    if (last !== undefined && this.now() - last < PERMISSION_ASK_INTERVAL_MS) return;
    this.asked.set(reason, this.now());
    // The grant changes outside the app: probe again at the next command rather than in 3 s.
    this.probe = null;
    if (this.helperSeen) { await this.askHelper([reason]); return; }
    try { await request!(reason); } catch { /* A failed prompt leaves the refusal as it is. */ }
  }

  private currentFrame(display: DisplayInfo): Frame {
    return this.frame ?? screenshotSize(display, COMPUTER_DEFAULT_MAX_WIDTH);
  }

  /**
   * The rectangle of the display a window capture shows, and the window it is. The window's application
   * must be allowed in the foreground mode, as for the screen: the capture is a crop of the screen.
   */
  private async captureWindow(
    actor: ComputerActor, platform: InputPlatform, display: DisplayInfo, windowId: string, access: AppAccess,
  ): Promise<{ region: Region; window: { id: string; title: string; app: string } }> {
    const front = windowId === FRONT_WINDOW;
    let entry;
    try { entry = await findWindow(platform, this.exec, front ? null : windowId); }
    catch { throw new ComputerCommandError('Listing the windows failed.', 502, 'windows_failed'); }
    if (!entry) throw new ComputerCommandError(front ? 'No window is in front.' : 'No open window has this id.', 404, 'window_not_found');
    if (actor === 'agent') await this.requireForeground(entry.identity, access, 'The application of that window');
    const region = await this.windowRegion(platform, display, entry);
    return { region, window: { id: entry.id, title: entry.title, app: entry.app } };
  }

  /**
   * With a free pointer (`route`), the capture is the agent's window alone (`windowOnly`): the person's windows
   * in front of it never reach the model, and the screen around it is not shown.
   */
  private async screenshot(
    actor: ComputerActor, platform: InputPlatform, display: DisplayInfo, command: Extract<ComputerCommand, { command: 'screenshot' }>, access: AppAccess,
    route: VirtualRoute | null = null,
  ): Promise<unknown> {
    const target = route
      ? { region: route.region, window: { id: route.entry.id, title: route.entry.title, app: route.entry.app }, windowOnly: true }
      : command.windowId ? await this.captureWindow(actor, platform, display, command.windowId, access) : null;
    const size = screenshotSize(display, command.maxWidth, target?.region);
    const started = this.now();
    // Read before the capture, drawn on it by the helper: the numbers match what the picture shows.
    const annotation = command.marks === undefined ? null : await this.readMarks(platform, display, target, command.marks);
    let png: Buffer | null = null;
    let drawn = false;
    if (annotation && annotation.marks.length > 0) {
      const shot = await this.captureWithMarks(size, target, annotation.marks);
      if (shot) { png = shot.data; drawn = shot.drawn; }
    }
    png ??= await this.capture(size, target);
    if (!png || png.length === 0) throw new ComputerCommandError('Computer use is unavailable: permission-screen.', 503, 'computer_unavailable');
    // Later coordinates are expressed in this image, and in the rectangle it shows.
    const frame: Frame = target ? { ...size, region: target.region } : size;
    this.frame = frame;
    // A number holds until the next capture: one without marks ends them.
    this.markSnapshot = drawn && annotation ? { ...annotation, frame } : null;
    // The capture is JPEG unless the encoder fell back to PNG: the bytes say which.
    const mimeType = png[0] === 0xff && png[1] === 0xd8 ? 'image/jpeg' : 'image/png';
    let marks: Record<string, unknown> = {};
    if (command.marks !== undefined) {
      marks = drawn && annotation
        ? { marks: imageMarks(annotation.marks, display, frame), marksMs: this.now() - started }
        : { marks: [], marksUnavailable: true };
    }
    return { mimeType, data: png.toString('base64'), width: size.width, height: size.height, ...(target ? { window: target.window } : {}), ...marks };
  }

  /**
   * The elements to number on a capture: those of the captured window, or of the window in front for a
   * capture of the screen. Null when they cannot be had (no helper to draw them, no accessibility, no
   * window, a Timon window, an unreadable tree): the capture then goes out with `marksUnavailable`.
   * The tree is read the way a11y_tree reads it, so the helper's kept copy (TreeCache) serves it.
   */
  private async readMarks(
    platform: InputPlatform, display: DisplayInfo, target: CaptureTarget | null, max: number,
  ): Promise<Omit<MarkSnapshot, 'frame'> | null> {
    if (!this.helperSeen || !this.helper) return null;
    if ((await this.probed()).checks.a11y !== 'ok') return null;
    let entries;
    try { entries = await listWindowEntries(platform, this.exec); } catch { return null; }
    const index = target ? entries.findIndex((entry) => entry.id === target.window.id) : entries.findIndex((entry) => entry.focused);
    if (index < 0) return null;
    const entry = entries[index]!;
    // Never a number on a Timon window: an agent does not act there.
    try { this.refuseTimonPage(entry, 'That window'); } catch { return null; }
    let raw;
    try { raw = await this.a11y.tree({ windowId: entry.id, maxDepth: A11Y_MAX_DEPTH, maxNodes: A11Y_MAX_NODES }); } catch { return null; }
    const region = target?.region ?? { x: 0, y: 0, width: display.width, height: display.height };
    const area = { x: (display.originX ?? 0) + region.x, y: (display.originY ?? 0) + region.y, width: region.width, height: region.height };
    // The list runs front to back: the windows before this one are in front of it. A capture of the window
    // alone shows it whole, so nothing in front hides a mark there.
    const occluders = target?.windowOnly ? [] : entries.slice(0, index).flatMap((other) => (other.bounds ? [other.bounds] : []));
    const marks = selectMarks(raw.nodes, { windowId: entry.id, area, occluders, max });
    return { windowId: entry.id, windowBounds: entry.bounds ?? null, marks };
  }

  /**
   * The helper's capture with the marks drawn on it; `drawn` false when the helper is too old to draw them
   * (it answers without `marksDrawn`). Null when the helper did not answer: the plain capture is taken instead.
   */
  private async captureWithMarks(
    size: ImageSize, target: CaptureTarget | null, marks: readonly ScreenMark[],
  ): Promise<{ data: Buffer; drawn: boolean } | null> {
    const helper = this.helperSeen ? this.helper : null;
    if (!helper) return null;
    let answer;
    try {
      answer = await helper.call('screenshot', {
        maxWidth: size.width, ...(target ? { windowId: target.window.id } : {}), ...(target?.windowOnly ? { windowOnly: true } : {}), ...this.captureExclusions(),
        marks: marks.map((mark) => ({ n: mark.n, x: mark.bounds.x, y: mark.bounds.y, w: mark.bounds.width, h: mark.bounds.height })),
      }, 30_000);
    } catch { return null; }
    const data = answer && typeof answer.data === 'string' ? Buffer.from(answer.data, 'base64') : null;
    if (!data || data.length === 0) return null;
    return { data, drawn: answer?.marksDrawn === marks.length };
  }

  /**
   * Mark `n` of the last annotated capture, or `mark_stale`: no annotated capture is current, it has no
   * such number, or its window is gone, moved or resized since.
   */
  private async markAt(platform: InputPlatform, scaleFactor: number, n: number): Promise<ScreenMark> {
    const snapshot = this.markSnapshot;
    let current: A11yBounds | null | undefined;
    if (snapshot) {
      let entry;
      try { entry = await findWindow(platform, this.exec, snapshot.windowId); }
      catch { throw new ComputerCommandError('Reading the windows failed.', 502, 'windows_failed'); }
      try { current = entry ? (await windowBounds(platform, this.exec, entry, scaleFactor)) ?? undefined : null; }
      catch { current = undefined; }
    }
    try { return resolveMark(snapshot, n, current); }
    catch (error) {
      if (error instanceof MarkStaleError) throw new ComputerCommandError(error.message, 409, 'mark_stale');
      throw error;
    }
  }

  /**
   * The picture: the helper's when it answers (its grant, not Timon's), the app's own capture otherwise.
   * The helper computes the same geometry (computer-use-geometry.ts), so asking for `size.width` gives
   * exactly `size`; a window capture is the same crop, named by the window. Timon's overlays are left out
   * by process and by window number: a development Electron is not com.timon.desktop.
   */
  private async capture(size: ImageSize, target: CaptureTarget | null): Promise<Buffer | null> {
    const helper = this.helperSeen ? this.helper : null;
    if (helper) {
      let pids: readonly number[] = [];
      let windows: readonly number[] = [];
      try { pids = this.deps.ownPids?.() ?? []; } catch { /* the helper still leaves out Timon's ghost pointer */ }
      try { windows = this.deps.overlayWindows?.() ?? []; } catch { /* idem */ }
      let answer;
      try {
        answer = await helper.call('screenshot', {
          maxWidth: size.width, ...(target ? { windowId: target.window.id } : {}), ...(target?.windowOnly ? { windowOnly: true } : {}),
          excludePids: [...new Set([...pids, process.pid])], excludeWindows: [...windows],
        }, 30_000);
      } catch { return null; }
      if (answer) {
        const data = typeof answer.data === 'string' ? Buffer.from(answer.data, 'base64') : null;
        return data && data.length > 0 ? data : null;
      }
    }
    // The app's own capture is a crop of the screen: it would show what covers the window.
    if (target?.windowOnly) return null;
    return this.deps.capture(size, target?.region);
  }

  private pointer(event: PointerEvent): void {
    if (!this.drawing) return;
    // Cosmetic: a failing drawing never fails the action it shows.
    try { this.deps.onPointer?.(event, this.agent); } catch { /* nothing to draw on */ }
  }

  private keepBounds(windowId: string, nodes: ReadonlyArray<{ path: string; bounds?: A11yBounds }>): void {
    const map = new Map<string, A11yBounds>();
    for (const node of nodes) if (node.bounds) map.set(node.path, node.bounds);
    this.bounds.delete(windowId);
    this.bounds.set(windowId, map);
    while (this.bounds.size > BOUNDS_WINDOWS) this.bounds.delete(this.bounds.keys().next().value!);
  }

  /** The frame of the element an action touches, when its last tree gave its bounds. */
  private frameElement(display: DisplayInfo, windowId: string, path: string): void {
    const bounds = this.bounds.get(windowId)?.get(path);
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0) return;
    this.pointer({ t: 'frame', x: bounds.x - (display.originX ?? 0), y: bounds.y - (display.originY ?? 0), w: bounds.width, h: bounds.height });
  }

  /** Where the glide starts: the real pointer, in points of the display, when it is on it. */
  private motion(display: DisplayInfo): PointerMotion | undefined {
    let durationMs = 0;
    try { durationMs = this.deps.pointerMotionMs?.() ?? 0; } catch { /* unreadable settings: the pointer jumps */ }
    if (!(durationMs > 0)) return undefined;
    let cursor: { x: number; y: number };
    try { cursor = this.deps.cursor(); } catch { return undefined; }
    const fromX = cursor.x - (display.originX ?? 0);
    const fromY = cursor.y - (display.originY ?? 0);
    // On another display the glide would cross the screen edge from nowhere: the pointer jumps instead.
    if (!(fromX >= 0 && fromY >= 0 && fromX < display.width && fromY < display.height)) return undefined;
    return { fromX, fromY, durationMs };
  }

  /**
   * The agent's own pointer where a free-pointer action lands: it appears there at once (no glide, as the real
   * pointer does not move), drawn apart from the person's cursor.
   */
  private drawVirtual(action: InputAction): void {
    const at = (x: number, y: number): void => {
      this.virtualPoint = { x, y };
      this.pointer({ t: 'move', fromX: x, fromY: y, x, y, ms: 0, virtual: true });
    };
    switch (action.kind) {
      case 'move': case 'click': case 'scroll': at(action.x, action.y); break;
      case 'drag': at(action.fromX, action.fromY); at(action.toX, action.toY); break;
      default: break;
    }
  }

  private drawAction(action: InputAction, motion: PointerMotion | undefined): void {
    const glide = (x: number, y: number): void => {
      this.pointer({ t: 'move', fromX: motion?.fromX ?? x, fromY: motion?.fromY ?? y, x, y, ms: motion?.durationMs ?? 0 });
    };
    switch (action.kind) {
      case 'move': case 'click': glide(action.x, action.y); break;
      case 'scroll': this.pointer({ t: 'move', fromX: action.x, fromY: action.y, x: action.x, y: action.y, ms: 0 }); break;
      case 'drag':
        this.pointer({ t: 'move', fromX: action.fromX, fromY: action.fromY, x: action.fromX, y: action.fromY, ms: 0 });
        this.pointer({ t: 'move', fromX: action.fromX, fromY: action.fromY, x: action.toX, y: action.toY, ms: DRAG_GLIDE_MS });
        break;
      default: break;
    }
  }

  /**
   * A click lands on whatever is under the pointer, not on the window in front: a corner of a Timon
   * window left visible behind an allowed browser would take it. Each point an action aims at is
   * judged on the top-level window under it. A window the system cannot read there passes, as an
   * unreadable title in front does: refusing it would stop computer use on a machine missing a tool
   * (xprop), while the window in front was already judged.
   */
  private async refuseTimonUnder(platform: InputPlatform, display: DisplayInfo, action: InputAction): Promise<void> {
    for (const point of actionPoints(action)) {
      const screen: ScreenPoint = { x: (display.originX ?? 0) + point.x, y: (display.originY ?? 0) + point.y };
      const under = await readWindowAt(platform, this.exec, screen, display.scaleFactor);
      if (under) this.refuseTimonPage(under, 'The window under that point');
    }
  }

  private async input(actor: ComputerActor, platform: InputPlatform, display: DisplayInfo, command: ComputerCommand, route: VirtualRoute | null = null): Promise<unknown> {
    const frame = this.currentFrame(display);
    const point = (x: number, y: number) => imageToPoints(display, frame, x, y);
    // A mark is clicked at its centre, as the last annotated capture showed it.
    const aimed = async (aim: { x?: number; y?: number; mark?: number }) => (aim.mark !== undefined
      ? markCentre(await this.markAt(platform, display.scaleFactor, aim.mark), display)
      : point(aim.x ?? 0, aim.y ?? 0));
    let action: InputAction;
    switch (command.command) {
      case 'move': action = { kind: 'move', ...await aimed(command) }; break;
      case 'click': action = { kind: 'click', ...await aimed(command), button: command.button, count: 1 }; break;
      case 'double_click': action = { kind: 'click', ...await aimed(command), button: 'left', count: 2 }; break;
      case 'drag': {
        const from = point(command.fromX, command.fromY);
        const to = point(command.toX, command.toY);
        action = { kind: 'drag', fromX: from.x, fromY: from.y, toX: to.x, toY: to.y };
        break;
      }
      case 'type': action = { kind: 'type', text: command.text }; break;
      case 'key': action = { kind: 'key', keys: command.keys }; break;
      case 'scroll': action = { kind: 'scroll', ...await aimed(command), deltaX: command.deltaX, deltaY: command.deltaY }; break;
      default: throw new ComputerCommandError('Unknown computer command.', 404, 'unknown_command');
    }
    if (route) {
      // The events reach the window's process, whatever lies above that point: the point must be in the window.
      for (const point of actionPoints(action)) {
        const { x, y, width, height } = route.region;
        if (!(point.x >= x && point.y >= y && point.x < x + width && point.y < y + height)) {
          throw new ComputerCommandError('That point is outside the window the agent works in: take a capture of the window and aim inside it.', 400, 'point_outside_window');
        }
      }
      // Drawn only once the events were sent: a refused or failed send must not leave the pointer where it aimed.
      await this.virtualInput(route, action, display);
      this.drawVirtual(action);
      if (action.kind === 'click') this.pointer({ t: 'click', x: action.x, y: action.y, n: action.count, virtual: true });
      return {};
    }
    if (actor === 'agent') await this.refuseTimonUnder(platform, display, action);
    const motion = this.motion(display);
    // The ghost pointer glides alongside the real one, from the same place and for the same time.
    this.drawAction(action, motion);
    try {
      await runInput(this.exec, this.deps.platform as InputPlatform, action, display, motion);
    } catch (error) {
      // A key name refused keeps its own answer, as when the command was built before the run.
      if (error instanceof ComputerCommandError || isScreenLocked(error)) throw error;
      // Never echo the error: for `type` it could carry the text.
      throw new ComputerCommandError(INPUT_TIMEOUT_NOTE, 502, 'input_failed');
    }
    if (action.kind === 'click') this.pointer({ t: 'click', x: action.x, y: action.y, n: action.count });
    return {};
  }

  // ── Cua Driver ───────────────────────────────────────────────────────────
  //
  // Everything below runs after the guards of `dispatch` (stop, availability, locked screen, allowed
  // applications are judged again on the target window). It returns LEGACY for what Cua does not take
  // (a whole-screen capture and the pointer actions that follow it, `stable`), and nothing here falls
  // back after an action may have been sent.

  private async cuaAvailable(): Promise<boolean> {
    const cua = this.deps.cua;
    if (!cua) return false;
    if (this.cuaDownAt && this.now() - this.cuaDownAt < CUA_RETRY_MS) return false;
    try { await cua.ready(); this.cuaDownAt = 0; return true; }
    catch { this.cuaDownAt = this.now() || 1; return false; }
  }

  private cuaState(): CuaState {
    const key = this.agent ?? 'timon';
    let state = this.cuaStates.get(key);
    if (!state) {
      state = {
        // The agent's name labels the session, hence the badge under its cursor.
        session: this.deps.cua!.session(key, this.agent), current: null, frame: null, reads: new Map(), marks: null, apps: null,
        cursor: null, display: null, placed: new Set(), begun: false, settings: DEFAULT_CURSOR_SETTINGS,
      };
      this.cuaStates.set(key, state);
    }
    return state;
  }

  /** The agent's cursor settings now (the defaults when nothing stores them). */
  private readCursorSettings(): AgentCursorSettings {
    try { return this.deps.cursorSettings?.read() ?? DEFAULT_CURSOR_SETTINGS; } catch { return DEFAULT_CURSOR_SETTINGS; }
  }

  /** A person's change of the cursor settings, or a plain read when the patch is empty. Applies from the next session. */
  private cursorSettings(patch: Partial<AgentCursorSettings>): AgentCursorSettings & { engine: boolean } {
    const store = this.deps.cursorSettings;
    if (Object.keys(patch).length > 0) {
      if (!store) throw new ComputerCommandError('Cursor settings are not available here.', 501, 'cursor_settings_unavailable');
      store.write(patch);
    }
    return { ...this.readCursorSettings(), engine: !!this.deps.cua };
  }

  /**
   * Sets the session's overlay up once: the cursor drawn by Cua under the agent's name, and the settings of the
   * virtual screen. Settings are read here, so a change applies from the next session. Never fails a command.
   */
  private async cuaBegin(state: CuaState): Promise<void> {
    if (state.begun) return;
    state.begun = true;
    state.settings = this.readCursorSettings();
    state.cursor = new AgentCursor(state.session, state.settings);
    state.display = state.settings.virtualDisplay ? new AgentDisplay(state.session, state.settings) : null;
    await state.cursor.start();
  }

  /** The end of a session or a Stop: hides the cursor, removes the virtual screen. Idempotent; the next command sets it up again. */
  private cuaEndOverlays(): void {
    for (const state of this.cuaStates.values()) {
      if (!state.begun) continue;
      state.begun = false;
      state.placed.clear();
      void state.cursor?.stop();
      void state.display?.release();
    }
  }

  /** With the virtual screen on, moves a window onto it once; a refusal leaves the window where it is. */
  private async cuaPlace(state: CuaState, win: CuaWindow): Promise<void> {
    if (!state.display || state.placed.has(win.id)) return;
    state.placed.add(win.id);
    try { await state.display.place({ pid: win.pid, windowId: win.windowId }, win.bounds); } catch { /* the work goes on, on the person's screen */ }
  }

  /** Cua's own grants (its app holds them on macOS); null when it does not answer. */
  private async cuaGrants(): Promise<{ accessibility: boolean; screen: boolean } | null> {
    if (!this.cuaUp) return null;
    try {
      const answer = await this.cuaState().session.call('check_permissions');
      return { accessibility: answer.data?.accessibility === true, screen: answer.data?.screen_recording === true };
    } catch { return null; }
  }

  /** A Cua failure as the answer an agent reads; the screen being locked shows the banner like the helper's refusal does. */
  private cuaFail(error: unknown, fallback: string): ComputerCommandError {
    const out = cuaCommandError(error, fallback, SCREEN_LOCKED_MESSAGE);
    if (out.code === 'computer_screen_locked') { this.screenLocked = true; this.publish(); }
    if (error instanceof CuaError && (error.code === 'daemon_lost' || error.code === 'timeout')) this.cuaDownAt = this.now() || 1;
    return out;
  }

  /** `degraded_reason: screen_locked` is an answer, not a refusal: the lock hid every window from accessibility. */
  private cuaLocked(data: Record<string, unknown> | null): void {
    if (data?.degraded_reason !== CUA_SCREEN_LOCKED) return;
    throw new ComputerCommandError(SCREEN_LOCKED_MESSAGE, 409, 'computer_screen_locked');
  }

  private async cuaCommand(actor: ComputerActor, display: DisplayInfo, command: ComputerCommand, access: AppAccess): Promise<unknown> {
    const state = this.cuaState();
    try {
      await this.cuaBegin(state);
      switch (command.command) {
        case 'list_windows': return await this.cuaListWindows(state);
        case 'focus_window': return await this.cuaFocus(actor, state, command.id, access);
        case 'open_app': return await this.cuaOpen(actor, state, command.app, access);
        case 'wait_for': return command.condition.kind === 'stable' ? LEGACY : await this.cuaWaitFor(actor, state, command, access);
        case 'a11y_tree': return await this.cuaReadTree(actor, state, command, access);
        case 'a11y_action': return await this.cuaAct(actor, state, display, command, access);
        case 'screenshot': return await this.cuaScreenshot(actor, state, command, access);
        default: return await this.cuaInput(actor, state, display, command, access);
      }
    } catch (error) {
      // The driver went away before anything was sent: the usual path answers instead.
      if (error instanceof CuaError && (error.code === 'absent' || error.code === 'version')) { this.cuaDownAt = this.now() || 1; this.cuaUp = false; return LEGACY; }
      if (error instanceof ComputerCommandError) {
        if (error.code === 'computer_screen_locked') { this.screenLocked = true; this.publish(); }
        throw error;
      }
      const fallback = command.command === 'a11y_tree' ? 'Reading the accessibility tree failed.'
        : command.command === 'a11y_action' ? 'The accessibility action failed.'
        : command.command === 'list_windows' ? 'Listing the windows failed.'
        : command.command === 'screenshot' ? 'Capturing the window failed.'
        : INPUT_TIMEOUT_NOTE;
      throw this.cuaFail(error, fallback);
    }
  }

  /** The windows now, the one in front, and the bundle behind each process (read now and then: it costs a call). */
  private async cuaScan(state: CuaState): Promise<{ wins: CuaWindow[]; front: CuaWindow | null; apps: ReadonlyMap<number, CuaAppInfo> }> {
    const wins = parseCuaWindows((await state.session.call('list_windows')).data);
    const age = state.apps ? this.now() - state.apps.at : Infinity;
    const unknown = !!state.apps && wins.some((w) => !state.apps!.byPid.has(w.pid));
    if (!state.apps || age > CUA_APPS_TTL_MS || (unknown && age > 2000)) {
      let byPid = new Map<number, CuaAppInfo>();
      try { byPid = parseCuaApps((await state.session.call('list_apps')).data); } catch (error) { if (!(error instanceof CuaError)) throw error; }
      state.apps = { at: this.now(), byPid };
    }
    return { wins, front: frontCuaWindow(wins), apps: state.apps.byPid };
  }

  private cuaPick(scan: { wins: CuaWindow[]; front: CuaWindow | null }, id: string | null | undefined): CuaWindow {
    const named = !!id && id !== FRONT_WINDOW;
    const win = named ? scan.wins.find((w) => w.id === id) : scan.front;
    if (!win) throw new ComputerCommandError(named ? 'No open window has this id.' : 'No window is in front.', 404, 'window_not_found');
    return win;
  }

  /**
   * An application may be driven through Cua when it is allowed in the foreground or the free-pointer mode (the
   * two differ only on the usual path: Cua works in the background for both). Background only: a11y only.
   */
  private requireDrivable(app: AppIdentity, access: AppAccess, subject: string): ComputerUseMode {
    const mode = this.requireAllowed(app, access, subject, 'foreground');
    if (mode === 'background') {
      const name = app.name || app.exe || app.bundle || 'This application';
      throw new ComputerCommandError(`${name} is allowed in the background only: use a11y_tree / a11y_action. Screenshots, the mouse and the keyboard are refused for it.`, 403, 'computer_background_only', this.refusedApp(app, 'foreground'));
    }
    return mode;
  }

  /** Timon is never driven: by its process, its bundle or its window's title. */
  private refuseCuaTimon(entry: WindowEntry): void {
    let ownBundle: string | null = null;
    try { ownBundle = this.deps.bundleId?.() ?? null; } catch { /* the names still decide */ }
    let own: readonly number[] = [];
    try { own = this.deps.ownPids?.() ?? []; } catch { /* the title still decides */ }
    if (isTimonApp(entry.identity, entry.pid, own, ownBundle)) throw timonPageRefusal('That window');
    this.refuseTimonPage(entry, 'That window');
  }

  private async cuaListWindows(state: CuaState): Promise<unknown> {
    const scan = await this.cuaScan(state);
    return [...scan.wins].sort((a, b) => (b.z ?? -1) - (a.z ?? -1)).slice(0, 60)
      .map((w) => ({ id: w.id, title: w.title, app: w.app, focused: w.id === scan.front?.id }));
  }

  private async cuaFocus(actor: ComputerActor, state: CuaState, id: string, access: AppAccess): Promise<unknown> {
    const scan = await this.cuaScan(state);
    const win = this.cuaPick(scan, id);
    const entry = cuaEntry(win, scan.apps, scan.front?.id === win.id);
    let mode: ComputerUseMode = 'foreground';
    if (actor === 'agent') {
      this.refuseCuaTimon(entry);
      mode = this.requireDrivable(entry.identity, access, 'The application of that window');
    }
    state.current = win.id;
    // With a free pointer nothing comes forward: the window is the one the agent works in.
    if (mode === 'virtual') return { focused: true, virtual: true };
    await state.session.call('bring_to_front', { pid: win.pid, window_id: win.windowId });
    return { focused: true };
  }

  /**
   * Launches an application in the background (Cua never brings it forward), judged on what the argument resolves
   * to before anything starts. The usual path takes what Cua cannot list (no `list_apps` on this system).
   */
  private async cuaOpen(actor: ComputerActor, state: CuaState, spec: string, access: AppAccess): Promise<unknown> {
    let listed;
    try { listed = (await state.session.call('list_apps')).data; } catch (error) { if (error instanceof CuaError && error.code !== 'timeout') return LEGACY; throw error; }
    const found = cuaFindApp(listed, spec);
    if (!found) throw new ComputerCommandError(`No application matches "${spec.slice(0, 80)}". Check its name with the user (the name shown in the Dock, a bundle identifier such as com.apple.TextEdit, or the path of the .app).`, 404, 'app_not_found');
    const identity: AppIdentity = { name: found.name, ...(found.bundle ? { bundle: found.bundle } : {}) };
    let mode: ComputerUseMode = 'foreground';
    if (actor === 'agent') {
      let own: readonly number[] = [];
      try { own = this.deps.ownPids?.() ?? []; } catch { /* the names still decide */ }
      let ownBundle: string | null = null;
      try { ownBundle = this.deps.bundleId?.() ?? null; } catch { /* idem */ }
      if (isTimonApp(identity, found.pid, own, ownBundle)) {
        throw new ComputerCommandError('Timon itself cannot be opened by an agent: only the user acts in Timon, where cards and permissions are approved.', 403, 'computer_timon_page');
      }
      mode = this.requireDrivable(identity, access, 'That application');
    }
    const launched = (await state.session.call('launch_app', found.bundle ? { bundle_id: found.bundle } : { name: found.path ?? found.name })).data;
    const windows = parseCuaWindows({ windows: launched?.windows });
    const windowId = windows[0]?.id;
    if (windowId) state.current = windowId;
    const pid = typeof launched?.pid === 'number' ? launched.pid : found.pid;
    return {
      name: typeof launched?.name === 'string' ? launched.name : found.name, bundleId: found.bundle ?? '', launched: !found.running,
      ...(pid ? { pid } : {}), ...(windowId ? { windowId } : {}), ...(mode === 'virtual' ? { virtual: true } : {}),
    };
  }

  /** The screen-size-independent part of `wait_for`: a window, the application in front, or an element, through Cua's reads. */
  private async cuaWaitFor(actor: ComputerActor, state: CuaState, command: Extract<ComputerCommand, { command: 'wait_for' }>, access: AppAccess): Promise<unknown> {
    const { condition, timeoutMs } = command;
    const clock: PollClock = { now: () => this.now(), sleep: this.deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))) };
    const interrupted = (): void => {
      if (actor === 'agent' && this.stopped) throw new ComputerCommandError('Computer use was stopped by the user.', 409, 'computer_stopped');
    };
    const answer = (found: Record<string, unknown> | null, waitedMs: number) => ({ met: found !== null, waitedMs, condition: condition.kind, ...(found ?? {}) });
    switch (condition.kind) {
      case 'window': {
        const { found, waitedMs } = await pollUntil(clock, timeoutMs, WAIT_FOR_POLL_MS, async () => {
          const { wins } = await this.cuaScan(state);
          const hit = wins.find((w) => textMatches(w.title, condition.match) || textMatches(w.app, condition.match));
          if (condition.gone) return hit ? null : {};
          return hit ? { windowId: hit.id } : null;
        }, interrupted);
        return answer(found, waitedMs);
      }
      case 'foreground': {
        const { found, waitedMs } = await pollUntil(clock, timeoutMs, WAIT_FOR_POLL_MS, async () => {
          const scan = await this.cuaScan(state);
          if (!scan.front) return null;
          const identity = cuaEntry(scan.front, scan.apps, true).identity;
          if (!appMatches(identity, condition.app)) return null;
          return { app: identity.name, ...(identity.bundle ? { bundle: identity.bundle } : {}), pid: scan.front.pid };
        }, interrupted);
        return answer(found, waitedMs);
      }
      case 'element': {
        const query = condition.query.toLowerCase();
        let pinned: CuaWindow | null = null;
        const { found, waitedMs } = await pollUntil(clock, timeoutMs, WAIT_FOR_ELEMENT_POLL_MS, async () => {
          if (!pinned) {
            const scan = await this.cuaScan(state);
            const wanted = condition.windowId && condition.windowId !== FRONT_WINDOW ? condition.windowId : null;
            const win = wanted ? scan.wins.find((w) => w.id === wanted) : scan.front;
            if (!win) return null;
            if (actor === 'agent') this.requireAllowed(cuaEntry(win, scan.apps, false).identity, access, 'The application of that window');
            pinned = win;
          }
          const data = (await state.session.call('get_window_state', {
            pid: pinned.pid, window_id: pinned.windowId, tree_format: 'elements', include_screenshot: false, query, max_elements: 50,
          })).data;
          this.cuaLocked(data);
          const read = data ? cuaTree(pinned, data) : null;
          const node = read?.tree.nodes.find((n) => n.name.toLowerCase().includes(query) || (n.value ?? '').toLowerCase().includes(query));
          return node ? { elementId: node.id } : null;
        }, interrupted);
        return answer(found, waitedMs);
      }
      case 'stable': return LEGACY;
    }
  }

  /** A tree's bounds in the window's own pixels: those of the last capture of it when there is one, else its points. */
  private cuaLocal(state: CuaState, win: CuaWindow, tree: A11yTree): A11yTree {
    const origin = win.bounds;
    if (!origin) return tree;
    const k = state.frame?.windowId === win.id && origin.width > 0 ? state.frame.width / origin.width : 1;
    return {
      ...tree,
      nodes: tree.nodes.map((n) => (n.bounds
        ? { ...n, bounds: { x: Math.round((n.bounds.x - origin.x) * k), y: Math.round((n.bounds.y - origin.y) * k), width: Math.round(n.bounds.width * k), height: Math.round(n.bounds.height * k) } }
        : n)),
    };
  }

  /**
   * `a11y_tree` through `get_window_state`. A window read again with the same arguments asks for the difference
   * since the snapshot it holds: when nothing changed, the tree it already returned is answered again (`unchanged`)
   * with the fresh snapshot behind its ids; otherwise the window is read in full.
   */
  private async cuaReadTree(actor: ComputerActor, state: CuaState, command: Extract<ComputerCommand, { command: 'a11y_tree' }>, access: AppAccess): Promise<unknown> {
    const scan = await this.cuaScan(state);
    const win = this.cuaPick(scan, command.windowId);
    if (actor === 'agent') this.requireAllowed(cuaEntry(win, scan.apps, scan.front?.id === win.id).identity, access, 'The application of that window');
    state.current = win.id;
    await this.cuaPlace(state, win);
    const query = command.query?.trim().toLowerCase();
    const key = `${query ?? ''}|${command.maxNodes}|${command.maxDepth}`;
    const base = {
      pid: win.pid, window_id: win.windowId, tree_format: 'elements', include_screenshot: false,
      max_elements: command.maxNodes, max_depth: command.maxDepth, ...(query ? { query } : {}),
    };
    const prior = state.reads.get(win.id);
    if (prior && prior.key === key) {
      const diff = (await state.session.call('get_window_state', { ...base, since: prior.snapshotId })).data;
      this.cuaLocked(diff);
      if (diff?.since_status === 'no_change' && typeof diff.snapshot_id === 'string') {
        state.reads.set(win.id, { ...prior, snapshotId: diff.snapshot_id });
        // Nothing changed: the numbers still hold, on the snapshot that now backs the ids.
        if (state.marks?.snapshotId === prior.snapshotId) state.marks = { ...state.marks, snapshotId: diff.snapshot_id };
        return { ...this.cuaLocal(state, win, prior.tree), unchanged: true };
      }
    }
    const data = (await state.session.call('get_window_state', base)).data;
    this.cuaLocked(data);
    const read = data ? cuaTree(win, data) : null;
    if (!read) throw new ComputerCommandError('Reading the accessibility tree failed.', 502, 'a11y_failed');
    state.reads.set(win.id, { snapshotId: read.snapshotId, key, tree: read.tree });
    this.keepBounds(win.id, read.tree.nodes.map((n) => ({ path: n.id.slice(n.id.indexOf('#') + 1), ...(n.bounds ? { bounds: n.bounds } : {}) })));
    const degraded = typeof data?.degraded_reason === 'string' ? { degradedReason: data.degraded_reason } : {};
    return { ...this.cuaLocal(state, win, read.tree), ...degraded };
  }

  /**
   * Mark `n` of the last annotated capture, or `mark_stale`: no annotated capture is current, it has no such
   * number, its window is gone, moved or resized, or the window was read again since (which staled the tokens
   * the numbers stand for).
   */
  private cuaMark(state: CuaState, scan: { wins: CuaWindow[] }, n: number): { windowId: string; mark: CuaMark; pixel: DrawnMark } {
    const held = state.marks;
    let current: WindowBounds | null | undefined;
    if (held) {
      const win = scan.wins.find((w) => w.id === held.windowId);
      current = win ? win.bounds : null;
    }
    try {
      const mark = resolveMark(held ? { windowId: held.windowId, windowBounds: held.windowBounds, frame: { width: 0, height: 0 }, marks: held.marks } : null, n, current);
      if (state.reads.get(held!.windowId)?.snapshotId !== held!.snapshotId) throw new MarkStaleError('The window was read again since the annotated capture. Take a new screenshot with marks.');
      const index = held!.marks.findIndex((m) => m.n === mark.n);
      return { windowId: held!.windowId, mark: held!.marks[index]!, pixel: held!.pixels[index]! };
    } catch (error) {
      if (error instanceof MarkStaleError) throw new ComputerCommandError(error.message, 409, 'mark_stale');
      throw error;
    }
  }

  /** `a11y_action` on an element id of the last read of its window: Cua's AX call with the token of that snapshot. */
  private async cuaAct(
    actor: ComputerActor, state: CuaState, display: DisplayInfo, command: Extract<ComputerCommand, { command: 'a11y_action' }>, access: AppAccess,
  ): Promise<unknown> {
    // An element id of a11y_tree, or a number of the last annotated capture: both end as a row of a read of a window.
    const target = command.mark === undefined ? /^(\d{1,12})#(\d{1,6})$/.exec(command.id ?? '') : null;
    if (command.mark === undefined && !target) throw new ComputerCommandError('"id" must be an element id returned by a11y_tree.');
    const scan = await this.cuaScan(state);
    const marked = command.mark !== undefined ? this.cuaMark(state, scan, command.mark) : null;
    const win = scan.wins.find((w) => w.id === (marked ? marked.windowId : target![1]));
    const read = win ? state.reads.get(win.id) : undefined;
    const row = marked ? marked.mark.row : cuaRow(target![2]!);
    if (!win || !read || row === null) throw this.a11yFailure(new A11yError('stale', 'No such window.'), '');
    const entry = cuaEntry(win, scan.apps, scan.front?.id === win.id);
    let background = false;
    if (actor === 'agent') {
      this.refuseCuaTimon(entry);
      background = this.requireAllowed(entry.identity, access, 'The application of that element') === 'background';
      if (background && command.action === 'focus') {
        throw new ComputerCommandError('This application is allowed in the background only: use a11y_tree and a11y_action. Focusing an element would take the user\'s focus.', 403, 'computer_background_only', this.refusedApp(entry.identity, 'foreground'));
      }
    }
    const call = cuaElementCall(command.action, cuaToken(read.snapshotId, row), command.value);
    if (!call) throw this.a11yFailure(new A11yError('unsupported', 'No such action.', ['press', 'set_value', 'select', 'show_menu']), '');
    this.frameElement(display, win.id, String(row));
    await state.session.call(call.tool, { pid: win.pid, window_id: win.windowId, ...call.args });
    return { ok: true };
  }

  /**
   * A capture of a window (`windowId`, or `front`): Cua's picture, whose pixels are the ones later clicks aim at.
   * A capture of the whole screen is not Cua's (a window is its unit): the usual path takes it.
   */
  private async cuaScreenshot(actor: ComputerActor, state: CuaState, command: Extract<ComputerCommand, { command: 'screenshot' }>, access: AppAccess): Promise<unknown> {
    // Numbers are the window's own: a capture with marks and no window names the one in front.
    const marked = command.marks !== undefined;
    if (command.windowId === undefined && !marked) { state.frame = null; state.marks = null; return LEGACY; }
    const scan = await this.cuaScan(state);
    if (command.windowId === undefined && !scan.front) { state.frame = null; state.marks = null; return LEGACY; }
    const win = this.cuaPick(scan, command.windowId);
    const entry = cuaEntry(win, scan.apps, scan.front?.id === win.id);
    if (actor === 'agent') {
      this.refuseCuaTimon(entry);
      this.requireDrivable(entry.identity, access, 'The application of that window');
    }
    await this.cuaPlace(state, win);
    const started = this.now();
    // One read gives the picture and the elements it shows, so the numbers match what is drawn.
    const answer = await state.session.call('get_window_state', marked
      ? { pid: win.pid, window_id: win.windowId, tree_format: 'elements', max_elements: A11Y_MAX_NODES, max_dimension: command.maxWidth }
      : { pid: win.pid, window_id: win.windowId, include_accessibility_tree: false, max_dimension: command.maxWidth }, 30_000);
    this.cuaLocked(answer.data);
    const shot = cuaCapture(answer);
    if (!shot) throw new ComputerCommandError('Computer use is unavailable: permission-screen.', 503, 'computer_unavailable');
    state.frame = { windowId: win.id, width: shot.width, height: shot.height, ...(win.bounds ? { bounds: win.bounds } : {}) };
    state.current = win.id;
    state.marks = null;
    this.markSnapshot = null;
    let picture = shot.data;
    let mimeType = shot.mimeType;
    let marks: Record<string, unknown> = {};
    if (marked) {
      const read = answer.data ? cuaTree(win, answer.data) : null;
      // This read replaced the window's snapshot: the ids of a11y_tree now stand on the new one.
      if (read) {
        state.reads.set(win.id, { snapshotId: read.snapshotId, key: 'marks', tree: read.tree });
        this.keepBounds(win.id, read.tree.nodes.map((n) => ({ path: n.id.slice(n.id.indexOf('#') + 1), ...(n.bounds ? { bounds: n.bounds } : {}) })));
      }
      const chosen = read && win.bounds && win.bounds.width > 0 && win.bounds.height > 0 ? cuaMarkSelection(win.id, read.tree, win.bounds, command.marks!) : [];
      const pixels = read && win.bounds && chosen.length > 0 ? cuaMarkPixels(chosen, win.bounds, shot) : [];
      const drawn = chosen.length > 0 ? drawMarks(shot.data, pixels) : null;
      if (read && win.bounds && drawn) {
        picture = drawn;
        mimeType = 'image/png';
        state.marks = { windowId: win.id, snapshotId: read.snapshotId, windowBounds: win.bounds, marks: chosen, pixels };
        marks = {
          marks: chosen.map((m, i) => ({ n: m.n, id: m.id, role: m.role, name: m.name, x: pixels[i]!.x, y: pixels[i]!.y, w: pixels[i]!.w, h: pixels[i]!.h })),
          marksMs: this.now() - started,
        };
      } else marks = { marks: [], marksUnavailable: true };
    }
    return {
      mimeType, data: picture.toString('base64'), width: shot.width, height: shot.height,
      window: { id: win.id, title: win.title, app: win.app },
      ...marks,
    };
  }

  /**
   * Pointer, keyboard and wheel in the target window, delivered in the background: the person's pointer, focus
   * and keyboard are untouched. Pixels are those of the last Cua capture of the window; a pointer action with no
   * such capture takes the usual path (the screen it was aimed on). A text or a key goes to the window the agent
   * works in, or the one in front.
   */
  private async cuaInput(actor: ComputerActor, state: CuaState, display: DisplayInfo, command: ComputerCommand, access: AppAccess): Promise<unknown> {
    if (actor !== 'agent') return LEGACY;
    const pointer = command.command !== 'type' && command.command !== 'key';
    const mark = pointer && 'mark' in command ? command.mark : undefined;
    // A number of a capture the usual path drew (no window in front to read) is that path's to resolve.
    if (pointer && (mark !== undefined ? !state.marks && !!this.markSnapshot : !state.frame)) return LEGACY;
    const scan = await this.cuaScan(state);
    const wanted = state.frame?.windowId ?? state.current;
    const win = wanted ? scan.wins.find((w) => w.id === wanted) : scan.front;
    if (!win) {
      state.frame = null;
      state.current = null;
      throw new ComputerCommandError(wanted ? 'That window is gone: list the windows and name another one.' : 'No window is in front.', 404, 'window_not_found');
    }
    const entry = cuaEntry(win, scan.apps, scan.front?.id === win.id);
    this.refuseCuaTimon(entry);
    this.requireDrivable(entry.identity, access, 'The application of that window');
    await this.cuaPlace(state, win);
    const at = { pid: win.pid, window_id: win.windowId };
    // A number acts on its element (the press of its token) when a left click or double click names it, and
    // otherwise aims at the centre of its rectangle in the capture's pixels.
    let aimed: { x: number; y: number; token: string } | null = null;
    if (mark !== undefined) {
      const held = this.cuaMark(state, scan, mark);
      if (held.windowId !== win.id) throw new ComputerCommandError('The last annotated capture is of another window. Take a new screenshot with marks.', 409, 'mark_stale');
      aimed = { x: Math.round(held.pixel.x + held.pixel.w / 2), y: Math.round(held.pixel.y + held.pixel.h / 2), token: cuaToken(state.marks!.snapshotId, held.mark.row) };
    }
    let drawn: InputAction | null = null;
    // Screen points of a pixel of the capture, for the ghost pointer.
    const frame = state.frame;
    const screen = (x: number, y: number): { x: number; y: number } => {
      const b = frame?.bounds ?? win.bounds;
      if (!b || !frame || frame.width <= 0) return { x, y };
      return { x: b.x + (x * b.width) / frame.width - (display.originX ?? 0), y: b.y + (y * b.height) / frame.height - (display.originY ?? 0) };
    };
    // The agent's cursor glides to the target first, as an overlay: the person's pointer stays where it is.
    const aim = cuaAim(command);
    if (aim && state.cursor) await state.cursor.moveTo({ pid: win.pid, windowId: win.windowId, ...aim });
    switch (command.command) {
      case 'move': drawn = { kind: 'move', ...screen(aimed?.x ?? command.x ?? 0, aimed?.y ?? command.y ?? 0) }; break;
      case 'click': {
        const x = aimed?.x ?? command.x ?? 0; const y = aimed?.y ?? command.y ?? 0;
        if (aimed && command.button === 'left') await state.session.call('click', { ...at, element_token: aimed.token });
        else await state.session.call('click', { ...at, x, y, button: command.button });
        drawn = { kind: 'click', ...screen(x, y), button: command.button, count: 1 };
        break;
      }
      case 'double_click': {
        const x = aimed?.x ?? command.x ?? 0; const y = aimed?.y ?? command.y ?? 0;
        await state.session.call('double_click', aimed ? { ...at, element_token: aimed.token } : { ...at, x, y });
        drawn = { kind: 'click', ...screen(x, y), button: 'left', count: 2 };
        break;
      }
      case 'drag': {
        await state.session.call('drag', { ...at, from_x: command.fromX, from_y: command.fromY, to_x: command.toX, to_y: command.toY });
        const from = screen(command.fromX, command.fromY);
        const to = screen(command.toX, command.toY);
        drawn = { kind: 'drag', fromX: from.x, fromY: from.y, toX: to.x, toY: to.y };
        break;
      }
      case 'type': await state.session.call('type_text', { ...at, text: command.text }); break;
      case 'key': {
        const key = cuaKey(command.keys);
        if (!key) throw new ComputerCommandError('Unknown key or modifier in "keys".', 400, 'invalid_command');
        await state.session.call('press_key', { ...at, key: key.key, ...(key.modifiers.length ? { modifiers: key.modifiers } : {}) });
        break;
      }
      case 'scroll': {
        const x = aimed?.x ?? command.x ?? 0; const y = aimed?.y ?? command.y ?? 0;
        const wheel = cuaScroll(command.deltaX, command.deltaY);
        if (wheel) await state.session.call('scroll', { ...at, x, y, ...wheel });
        drawn = { kind: 'scroll', ...screen(x, y), deltaX: command.deltaX, deltaY: command.deltaY };
        break;
      }
      default: throw new ComputerCommandError('Unknown computer command.', 404, 'unknown_command');
    }
    // Drawn once the action went through, as the free pointer is: a refused action leaves no trace.
    // Not at all while Cua draws the agent's own cursor: two pointers would show for one agent.
    if (drawn && !state.cursor?.visible) {
      this.drawVirtual(drawn);
      if (drawn.kind === 'click') this.pointer({ t: 'click', x: drawn.x, y: drawn.y, n: drawn.count, virtual: true });
    }
    return {};
  }
}
