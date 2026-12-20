/**
 * The computer-native service: availability, stop/resume, coordinate conversion and dispatch.
 *
 * Every effect on the machine goes through an injected dependency (executor, capture, display),
 * so the whole decision logic runs under test with simulated ones. This file imports no Electron.
 */
import { isDeepStrictEqual } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import {
  COMPUTER_DEFAULT_MAX_WIDTH, ComputerCommandError, FRONT_WINDOW, type AllAppsScope, type RefusedApp, type AllowedApp, type ComputerActor, type ComputerUseMode, type ComputerCommand, type ComputerRequest, type PermissionKind, type ComputerUnavailableReason,
} from './computer-use-protocol.js';
import { clipToDisplay, imageToPoints, pointsToImage, screenshotSize, type DisplayInfo, type Frame, type ImageSize, type Region } from './computer-use-geometry.js';
import { A11Y_DEFAULT_MAX_DEPTH, A11Y_MAX_DEPTH, A11Y_MAX_NODES, A11Y_PROBE_MAX_NODES, A11yError, buildTree, elementId, parseElementId, probeVerdict, type A11yBackend, type A11yBounds, type A11yTargetApproval, type A11yTree } from './computer-use-a11y.js';
import { MarkStaleError, resolveMark, selectMarks, type MarkSnapshot, type ScreenMark } from './computer-use-marks.js';
import type { PointerEvent } from './computer-use-pointer.js';
import { selectA11yBackend } from './computer-use-a11y-select.js';
import { CuaError } from './computer-use-cua.js';
import { drawMarks, type DrawnMark } from './computer-use-marks-draw.js';
import { cuaEngineProblem, cuaProblemSentence, summariseCuaSetup, type CuaEngineProblem, type CuaSetupState, type CuaSetupSummary } from './computer-use-cua-setup.js';
import { AgentCursor, AgentDisplay, DEFAULT_CURSOR_SETTINGS, type AgentCursorSettings } from './computer-use-cua-cursor.js';
import {
  appMode, describeApp, findWindow, focusWindow, isAppExcluded, listWindowEntries, listWindows, readAccessibilityTitle, readForegroundWindow, readWindowAt, windowApp, windowBounds,
  type AppIdentity, type ScreenPoint, type WindowBounds, type WindowEntry,
} from './computer-use-windows.js';
import { isOwnProcess, isTimonApp, isTimonPage } from './computer-use-timon-page.js';
import type { MinimizedWindows } from './computer-use-timon-windows.js';
import { AppOpenError, openApp, resolveApp } from './computer-use-apps.js';
import { appxCommand, appxFamiliesOf, findByExe, listedWindowsApps, parseAppx, windowsExeOf, type AppxApp } from './computer-use-apps-win32.js';
import {
  MAC_TRUST_SCRIPT, macCommand, runInput, type Exec, type InputAction, type InputPlatform, type PointerMotion, type SystemCommand,
} from './computer-use-input.js';
import {
  CUA_SCREEN_LOCKED, cuaCapture, cuaCommandError, cuaEntry, cuaFindApp, cuaKey, cuaLaunchArgs, cuaLaunchedWindows, cuaMarkPixels, cuaPackagedAumid, cuaScroll,
  frontCuaWindow, parseCuaApps, parseCuaWindows,
  type CuaAppEntry, type CuaAppInfo, type CuaPort, type CuaSessionPort, type CuaWindow,
} from './computer-use-cua-engine.js';
import {
  CHANGE_THUMBNAIL, WAIT_FOR_ELEMENT_POLL_MS, WAIT_FOR_POLL_MS, appMatches, firstElementMatching, pollForStability, pollUntil, textMatches, type PollClock,
} from './computer-use-wait-for.js';
import { ALL, ComputerLease, ComputerLocks, SCREEN, appLock, windowLock } from './computer-use-locks.js';

/** What an agent may act in: its listed applications and, when on, "All applications" with its exclusions. */
interface AppAccess { apps: readonly AllowedApp[]; everything: AllAppsScope | null }

type ActionTarget = {
  engine: 'native' | 'driver';
  app: AppIdentity;
  window?: { id: string; pid?: number; title: string };
  a11yApproval?: A11yTargetApproval;
  detail?: unknown;
};
type PreparedAction = {
  agent: string | undefined;
  digest: string;
  expiresAt: number;
  target: ActionTarget;
  observations: readonly (object | null | undefined)[];
};
const ACTION_APPROVAL_MS = 45_000;
const MAX_PREPARED_ACTIONS = 64;

/** Unwinds the read-only pass at exactly the point where normal dispatch would act. */
class ActionPrepared {
  constructor(readonly target: ActionTarget, readonly observations: PreparedAction['observations']) {}
}

function actionTargetChanged(): ComputerCommandError {
  return new ComputerCommandError('The target of the confirmed action changed or the approval expired. Inspect the window and request a new confirmation.', 409, 'computer_action_target_changed');
}

/** The width, in pixels, of the capture the conversation's card keeps. */
const THUMBNAIL_WIDTH = 640;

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
  /** Captures the window's own surface, without taking pixels from a display capture. */
  captureIsolated?: (size: ImageSize, windowId: string, format?: 'png') => Promise<Buffer | null>;
  /** Turns a small encoded capture into a fixed-size luminance sample. */
  sampleChange?: (picture: Buffer) => Buffer | null;
  /**
   * A small JPEG of a capture, `maxWidth` pixels wide at most, or null when it cannot be made. Only the
   * daemon's thumbnail for the conversation's card uses it: the agent still gets the full capture.
   */
  thumbnail?: (picture: Buffer, maxWidth: number) => Buffer | null;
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
  /**
   * Minimises Timon's own windows for `minimize_timon`, and gives back how to put them back. Absent where this
   * app has none to minimise (tests, a run without windows): the command is then refused as unavailable.
   */
  minimizeTimon?: () => MinimizedWindows;
}

/** A capture of one window: the crop of the screen it covers. */
interface CaptureTarget { region: Region; window: { id: string; title: string; app: string }; pid?: number }

/** Answered by the Cua branch when a command is not its to run: the usual path takes it. */
const LEGACY = Symbol('legacy');
/** The live thumbnail of the card follows the actions, but a window is captured at most this often. */
const ACTION_THUMB_GAP_MS = 1_500;
/** A live thumbnail never holds an action's answer back longer than this. */
const ACTION_THUMB_TIMEOUT_MS = 2_000;
/** After Cua failed to start, the next attempt waits this long. */
const CUA_RETRY_MS = 15_000;
/** `list_apps` is read at most this often: it names the bundle behind each process. */
const CUA_APPS_TTL_MS = 30_000;
/** How long a Store application has to show a window after Cua activated it (a cold start of Paint takes a few seconds). */
const CUA_OPEN_WINDOW_MS = 10_000;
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
export function openUnsupportedMessage(platform: InputPlatform, cuaUp: boolean, problem: CuaEngineProblem | null = null): string {
  // A known cause is said as it is: "not running" sent a tester to start the daemon by hand when the binary was simply not found.
  if (!cuaUp && problem) {
    return `Opening an application needs Cua Driver, and it cannot be used. ${cuaProblemSentence(problem)} Until then, ask the user to open the application.`;
  }
  if (platform === 'darwin') return 'Opening an application is unavailable: Cua Driver does not answer. Ask the user to open it.';
  const system = platform === 'win32' ? 'Windows' : 'Linux';
  return `Opening an application is not available on ${system} yet (${cuaUp ? 'Cua Driver cannot list or launch applications there' : 'Cua Driver is not running, and nothing else opens applications there'}). Ask the user to open it.`;
}

/**
 * One agent's lane. Its commands run in the order they were sent, one at a time, so what the lane holds belongs
 * to the command it runs; other agents' lanes run beside it, kept apart only by the locks of `ComputerLocks`
 * (a window, the real screen). A person's commands have a lane of their own.
 */
interface Lane {
  key: string;
  /** The agent's name as the daemon sent it: the label of its Cua session, its cursor and its pointer. */
  agent: string | undefined;
  /** An agent's actions are drawn; a person's never are. */
  drawing: boolean;
  /** The end of the lane: the next command starts once it settles. */
  tail: Promise<unknown>;
  /** The usual path's frame: the last capture this agent took, whose pixels its coordinates are. */
  frame: Frame | null;
  /** The window of this agent's last isolated capture: its pixels map to that window and to no other. */
  capturedWindow: Pick<CaptureTarget, 'window' | 'pid'> | null;
  /** Scoped to the command the lane runs: the read-only pass of a confirmation, or the approval being carried out. */
  confirmation: 'prepare' | PreparedAction | null;
  /** The locks the running command holds, let go when it ends. */
  lease: ComputerLease;
  /** `stops` when the running command was sent (-1 if it was sent while stopped): a stop since refuses it, even after a resume. */
  sentAt: number;
}

/** The usual path's commands that use the person's real pointer, keyboard or focus: one agent at a time. */
const LEGACY_SCREEN = new Set(['click', 'double_click', 'move', 'drag', 'type', 'key', 'scroll', 'focus_window', 'open_app']);
/** A person's gestures that change the engine, the grants or the stop: nothing else runs meanwhile. */
const EXCLUSIVE = new Set(['resume', 'request_permissions', 'restart_app', 'reset_permission', 'repair_permissions', 'cua_install', 'cua_update', 'cua_grant']);

/** What `open_app` answers when nothing matches: the spellings this system's applications really have. */
export function appNotFoundMessage(platform: NodeJS.Platform, spec: string): string {
  const ways = platform === 'win32'
    ? 'the name shown in the Start menu such as Paint, its process such as mspaint.exe, or a Store package family such as Microsoft.Paint_8wekyb3d8bbwe'
    : platform === 'linux'
      ? 'the name shown in the applications menu, its command such as gnome-calculator, or its desktop id such as org.gnome.Calculator'
      : 'the name shown in the Dock, a bundle identifier such as com.apple.TextEdit, or the path of the .app';
  return `No application matches "${spec.slice(0, 80)}". Check its name with the user (${ways}).`;
}

/** What one agent has with Cua: its session, the window it works in and the last capture it can aim at. */
interface CuaState {
  /** The lane this state belongs to (one each): the running command's locks and its pointer's label. */
  lane: Lane;
  session: CuaSessionPort;
  /** The window the agent named last (focus_window, open_app, a11y_tree, a capture): where a key or a text goes. */
  current: string | null;
  /** The last Cua capture of a window: pixels aimed at are the pixels of this picture. Null after a whole-screen capture. */
  frame: { windowId: string; pid: number; width: number; height: number; bounds?: WindowBounds } | null;
  /** The window owner at the last native read, before an AX path can be used to act. */
  readOwners: Map<string, number>;
  lastTree: A11yTree | null;
  marks: { snapshot: MarkSnapshot; pid: number; pixels: readonly DrawnMark[] } | null;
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
  /** The window the action being run landed in, set only once it succeeded: the card's live thumbnail is taken of it. */
  touched: CuaWindow | null;
  /** When each window last got a live thumbnail, to keep to one every `ACTION_THUMB_GAP_MS`. */
  thumbAt: Map<string, number>;
}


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
  /** `cua` when windows and inputs go through Cua Driver; absent when the scripts, xdotool or PowerShell do. */
  engine?: 'cua';
  /** Install and grant state of Cua Driver for the setup card; absent when this build has no installer. */
  cua?: CuaSetupSummary;
  /** An agent action was refused because the screen is locked, asleep or not this user's: the banner says it is waiting. */
  screenLocked: boolean;
}

interface Probe { reason: ComputerUnavailableReason | null; checks: ComputerChecks }

const PROBE_TTL_MS = 3000;
/** The setup card polls; Cua's install state is read with its CLI, so not on every poll. */
const CUA_SETUP_TTL_MS = 15_000;
/** One system prompt per missing grant and per minute: an agent retrying must not stack dialogs. */
const PERMISSION_ASK_INTERVAL_MS = 60_000;
const INPUT_TIMEOUT_NOTE = 'Input command failed.';
// What takes the user's screen, mouse or keyboard: the application in front must be allowed in the foreground mode.
// `focus_window` is judged on the window it targets, in `focus`.
const FOREGROUND_GATED = new Set(['screenshot', 'cursor_position', 'click', 'double_click', 'move', 'drag', 'type', 'key', 'scroll']);
// The mouse and the keyboard: refused on a window showing Timon, where only a person approves a card or a permission.
// What Cua answers with `computer_screen_locked` while the session is locked, the screen saver runs, the display
// sleeps or another user is switched in.
const SCREEN_LOCKED_MESSAGE = 'The screen cannot be used right now: it is locked, showing the screen saver, asleep, or another user\'s session is in front. '
  + 'Stop and tell the user, who must unlock it themselves. Never try to unlock it, wake it with the keyboard or type a password; '
  + 'wait for the user to say the screen is ready before trying again.';
const TIMON_PAGE_GATED = new Set(['click', 'double_click', 'move', 'drag', 'type', 'key', 'scroll']);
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

/**
 * The daemon words the agent's message (it knows whether a person watches the conversation); this one is
 * what a direct caller of the desktop reads, with the same rule: ask, never decide or minimise alone.
 */
function timonPageRefusal(subject: string): ComputerCommandError {
  return new ComputerCommandError(
    `${subject} shows a Timon page. An agent never clicks, types or acts in Timon: approving a card or a permission there is for the user alone. `
    + 'Do not decide alone and never minimise Timon yourself: ask the user whether they keep control while you work in another window, '
    + 'or whether you may minimise Timon and take over; or work in another window.', 403, 'computer_timon_page');
}

export class ComputerUseService {
  // What follows is shared by every agent. What belongs to one command lives in its lane (`Lane`) or its
  // arguments, what belongs to one agent in its lane and its Cua state: several agents run at once.
  private stopped = false;
  /** Counts stops, so a queued command or resume can tell a stop came after it was sent. */
  private stops = 0;
  private lastAgentAt = 0;
  private activeTimer: NodeJS.Timeout | null = null;
  private probe: ({ at: number } & Probe) | null = null;
  /** The probe under way, shared by the commands that need it meanwhile. */
  private probing: Promise<Probe> | null = null;
  private screenWasMissing = false;
  /** One lane per agent, and one for the person. */
  private lanes = new Map<string, Lane>();
  /** What the lanes running at once must not share: a window, the real screen. */
  private readonly locks = new ComputerLocks();
  /** Approvals waiting to be carried out, each bound to the agent that prepared it. */
  private preparedActions = new Map<string, PreparedAction>();
  private reported = { active: false, stopped: false, screenLocked: false };
  /** The last action was refused because the screen could not be used (cleared by the next one that passes). */
  private screenLocked = false;
  private asked = new Map<string, number>();
  /** Screen bounds of the elements of the last trees read, by window then path: the frame of an a11y action. A fact of the window, whoever read it. */
  private bounds = new Map<string, Map<string, A11yBounds>>();

  /** Cua answered at the last check, for the status and the messages; each command checks again for itself. */
  private cuaUp = false;
  /** When Cua last failed to start; 0 when it has not. */
  private cuaDownAt = 0;
  /** Why Cua could not be used at its last try, so that refusals and the setup card name the cause; null once it answers. */
  private cuaProblem: CuaEngineProblem | null = null;
  private cuaStates = new Map<string, CuaState>();
  private cuaSetupCache: { at: number; state: CuaSetupState | null } | null = null;
  /** How to put back what `minimize_timon` took down: one per call still to undo, all undone together. */
  private timonMinimized: MinimizedWindows[] = [];

  private readonly a11y: A11yBackend;
  /** Every system call: the injected executor. */
  private readonly exec: Exec;

  constructor(private readonly deps: ComputerUseDeps) {
    this.exec = deps.exec;
    this.a11y = deps.a11y ?? selectA11yBackend(deps.platform, this.exec);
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
    this.activeTimer = setTimeout(() => { this.activeTimer = null; this.screenLocked = false; this.cuaEndOverlays(); this.publish(); }, this.activeMs + 50);
    this.activeTimer.unref();
  }

  /** Called by the global shortcut and the indicator's button: same effect as the `stop` command. */
  stop(): void {
    this.stopped = true;
    this.stops++;
    this.preparedActions.clear();
    // The person takes back their screen: Timon comes back as it was before an agent minimised it.
    this.restoreTimon();
    this.cuaEndOverlays();
    if (this.activeTimer) { clearTimeout(this.activeTimer); this.activeTimer = null; }
    this.screenLocked = false;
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
    this.preparedActions.clear();
    // Cua's cursor overlay and recording are cleaned once per session.
    this.cuaEndOverlays();
    for (const state of this.cuaStates.values()) void state.session.end();
    this.cuaStates.clear();
  }

  /** `lane`: whose Cua session asks for the grants (the person's when none). */
  private async probed(lane?: Lane): Promise<Probe> {
    if (this.probe && this.now() - this.probe.at < PROBE_TTL_MS) return this.probe;
    // Agents asking at once share one probe rather than each running the system checks.
    this.probing ??= this.probeSystem(lane ?? this.lane('human', undefined)).then((result) => {
      this.probe = { at: this.now(), ...result };
      return this.probe;
    }).finally(() => { this.probing = null; });
    return this.probing;
  }

  private async unavailableReason(lane: Lane): Promise<ComputerUnavailableReason | null> {
    return (await this.probed(lane)).reason;
  }

  /** Every prerequisite is checked, not only the first one missing: the setup card lists them all. */
  private async probeSystem(lane: Lane): Promise<Probe> {
    const cuaUp = await this.cuaAvailable();
    this.cuaUp = cuaUp;
    const probe = await this.probePlatform(cuaUp, lane);
    // Never a reason to refuse the other commands: the screen and the input work without the tree.
    try { probe.checks.a11y = await this.a11y.probe(); } catch { probe.checks.a11y = 'missing'; }
    return probe;
  }

  private async probePlatform(cuaUp: boolean, lane: Lane): Promise<Probe> {
    const { platform, env } = this.deps;
    const checks: ComputerChecks = { desktop: this.deps.display() === null ? 'missing' : 'ok' };
    if (platform === 'darwin') {
      // Cua's own app holds the grants when it drives: they are the ones to ask for.
      const helped = cuaUp ? await this.cuaGrants(lane) : null;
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
      if (checks.session === 'ok' && cuaUp) checks.inputTool = 'ok';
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

  async status(): Promise<ComputerStatus> {
    const display = this.deps.display();
    const { reason, checks } = await this.probed();
    const cuaSummary = await this.cuaSetupSummary();
    return {
      platform: this.deps.platform,
      available: reason === null,
      ...(reason ? { reason } : {}),
      display: { width: display?.width ?? 0, height: display?.height ?? 0, scaleFactor: display?.scaleFactor ?? 1 },
      active: this.isActive,
      stopped: this.stopped,
      checks,
      needsRestart: this.screenWasMissing && checks.screen === 'ok',
      screenLocked: this.screenLocked,
      ...(this.cuaUp ? { engine: 'cua' as const } : {}),
      ...(cuaSummary ? { cua: cuaSummary } : {}),
    };
  }

  /**
   * The setup card's view of Cua Driver. Its install state is read at most every few seconds (the reads run its
   * CLI); the engine's last problem is the live one, so a daemon that does not start shows at once.
   */
  private async cuaSetupSummary(): Promise<CuaSetupSummary | null> {
    const port = this.deps.cuaSetup;
    if (!port) return null;
    if (!this.cuaSetupCache || this.now() - this.cuaSetupCache.at >= CUA_SETUP_TTL_MS) {
      let state: CuaSetupState | null = null;
      try { state = await port.read(); } catch { /* an unreadable driver reads as absent below */ }
      this.cuaSetupCache = { at: this.now(), state };
    }
    const state = this.cuaSetupCache.state ?? { installed: false, binary: null, version: null, versionOk: false, updateAvailable: false, latestVersion: null, telemetry: 'unknown' as const, permissions: null };
    return summariseCuaSetup(state, this.deps.platform, this.cuaProblem);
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
    if (this.deps.platform === 'darwin' && this.deps.requestPermission) {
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
   * "Repair permissions": clears both macOS entries of whatever holds the grants (Timon's own app), then asks for both. For an entry that looks
   * ticked but no longer applies, the usual case after the app that holds it changed.
   */
  private async repairPermissions(): Promise<unknown> {
    await this.resetGrants(['accessibility', 'screen']);
    await this.askAgain(['accessibility', 'screen']);
    return { repaired: true, ...(await this.status()) };
  }

  /**
   * `tccutil reset` for each kind. The bundle id is this app's (read
   * from the app itself); the service comes from the fixed kind: no argument of the caller reaches the command.
   */
  private async resetGrants(kinds: readonly PermissionKind[]): Promise<void> {
    if (this.deps.platform !== 'darwin') throw new ComputerCommandError('Resetting a permission is only available on macOS.', 501, 'unsupported');
    const bundle = this.deps.bundleId?.() ?? null;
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
    for (const reason of reasons) {
      try { await this.deps.requestPermission?.(reason, true); } catch { /* the status shows what is still missing */ }
    }
    this.probe = null;
  }

  /** The lane of an agent (by its name) or of the person, made on first use. */
  private lane(actor: ComputerActor, agent: string | undefined): Lane {
    const key = actor === 'agent' ? `agent:${agent ?? ''}` : 'human';
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = {
        key, agent: actor === 'agent' ? agent : undefined, drawing: actor === 'agent', tail: Promise.resolve(), frame: null,
        capturedWindow: null, confirmation: null, lease: new ComputerLease(this.locks), sentAt: 0,
      };
      this.lanes.set(key, lane);
    }
    return lane;
  }

  /**
   * An agent's commands run in order, one at a time; several agents run at once. What they must not share is
   * held by the command itself once it knows its target (`hold`): a window, or the real screen when it uses the
   * person's pointer, keyboard or focus. Two inputs interleaved in one window would be worse than a short wait.
   */
  handle(
    actor: ComputerActor, command: ComputerRequest, allowedApps: readonly (string | AllowedApp)[] = [], mode: ComputerUseMode = 'foreground', everything: AllAppsScope | null = null, agent?: string,
  ): Promise<unknown> {
    // A bare name takes `mode`, the agent's default.
    const apps = allowedApps.map((entry): AllowedApp => (typeof entry === 'string' ? { app: entry, mode } : entry));
    // A person's stop skips every lane: waiting behind the commands in progress and the agent commands queued
    // after them would let them run. A gesture already sent to the system stays done.
    if (actor === 'human' && command.command === 'stop') {
      this.stop();
      return Promise.resolve({ stopped: this.stopped });
    }
    const lane = this.lane(actor, agent);
    // A person's resume waits for the commands under way; a stop sent after it skipped the lanes and wins.
    const stopsBefore = this.stops;
    const sentAt = this.stopped ? -1 : this.stops;
    const run = lane.tail.then(async () => {
      if (actor === 'human' && command.command === 'resume' && this.stops !== stopsBefore) return { stopped: this.stopped };
      lane.sentAt = sentAt;
      try {
        if (command.command === 'prepare_action' || command.command === 'confirmed_action') {
          return await this.confirmedDispatch(lane, actor, command, { apps, everything });
        }
        return await this.dispatch(lane, actor, command, { apps, everything });
      } finally { lane.lease.drop(); }
    });
    lane.tail = run.catch(() => undefined);
    return run;
  }

  private async confirmedDispatch(lane: Lane, actor: ComputerActor, request: Exclude<ComputerRequest, ComputerCommand>, access: AppAccess): Promise<unknown> {
    if (actor !== 'agent') throw new ComputerCommandError('Only agent actions use confirmation.', 403, 'forbidden');
    const digest = createHash('sha256').update(JSON.stringify(request.action)).digest('hex');
    if (request.command === 'prepare_action') {
      lane.confirmation = 'prepare';
    } else {
      const prepared = this.preparedActions.get(request.approval);
      if (!prepared || prepared.agent !== lane.agent || prepared.digest !== digest) throw actionTargetChanged();
      this.preparedActions.delete(request.approval);
      if (prepared.expiresAt <= this.now()) throw actionTargetChanged();
      lane.confirmation = prepared;
    }
    try {
      return await this.dispatch(lane, actor, request.action, access);
    } catch (error) {
      if (!(error instanceof ActionPrepared) || request.command !== 'prepare_action') throw error;
      const now = this.now();
      for (const [id, prepared] of this.preparedActions) {
        if (prepared.expiresAt <= now) this.preparedActions.delete(id);
      }
      if (this.preparedActions.size >= MAX_PREPARED_ACTIONS) {
        throw new ComputerCommandError('Too many computer actions are awaiting confirmation.', 429, 'computer_host_busy');
      }
      const approval = randomUUID();
      const { target, observations } = error;
      this.preparedActions.set(approval, { agent: lane.agent, digest, expiresAt: now + ACTION_APPROVAL_MS, target, observations });
      return { approval, application: describeApp(target.app), ...(target.window ? { window: target.window.title, windowId: target.window.id } : {}) };
    } finally {
      lane.confirmation = null;
    }
  }

  private confirmTarget(lane: Lane, target: ActionTarget, observations: PreparedAction['observations'] = []): void {
    const approved = lane.confirmation;
    if (!approved) return;
    if (this.stopped || (target.window && (!target.window.id || !target.window.pid))) throw actionTargetChanged();
    if (approved === 'prepare') throw new ActionPrepared(target, observations);
    // A replacement capture or tree invalidates the approval even when its dimensions and marks match.
    if (approved.expiresAt <= this.now() || !isDeepStrictEqual(approved.target, target)
      || approved.observations.length !== observations.length
      || !observations.every((seen, i) => seen === approved.observations[i])) throw actionTargetChanged();
  }

  /** An agent's command sent before a stop, or while stopped, never runs, even if a person resumed since. */
  private refuseStopped(lane: Lane, actor: ComputerActor): void {
    if (actor !== 'agent') return;
    if (this.stopped || this.stops !== lane.sentAt) throw new ComputerCommandError('Computer use was stopped by the user.', 409, 'computer_stopped');
  }

  /** Holds what the running command must not share with another agent's, then checks no stop came meanwhile. */
  private async hold(lane: Lane, actor: ComputerActor, keys: readonly string[]): Promise<void> {
    await lane.lease.hold(keys);
    this.refuseStopped(lane, actor);
  }

  private async dispatch(lane: Lane, actor: ComputerActor, command: ComputerCommand, access: AppAccess): Promise<unknown> {
    if (command.command === 'status') return this.status();
    // A person's gesture on the engine, the grants or the stop waits for the agents' commands under way.
    if (actor === 'human' && EXCLUSIVE.has(command.command)) await lane.lease.hold([ALL]);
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
    // Putting Timon back is always safe, even after a stop: it gives the person their screen.
    if (command.command === 'restore_timon') return { restored: this.restoreTimon() };
    this.refuseStopped(lane, actor);
    if (command.command === 'minimize_timon') {
      // It changes the window in front: not while another agent's click or key on the real screen is under way.
      await this.hold(lane, actor, [SCREEN]);
      return this.minimizeTimon();
    }
    const reason = await this.unavailableReason(lane);
    if (reason) {
      if (lane.confirmation !== 'prepare' && (reason === 'permission-screen' || reason === 'permission-accessibility')) await this.askPermission(reason);
      throw new ComputerCommandError(`Computer use is unavailable: ${reason}.`, 503, 'computer_unavailable');
    }
    const display = this.deps.display();
    if (!display) throw new ComputerCommandError('Computer use is unavailable: no-desktop.', 503, 'computer_unavailable');
    if (actor === 'agent' && lane.confirmation !== 'prepare') this.touch();
    const platform = this.deps.platform as InputPlatform;
    // Cua first: every guard above has already run, and the application of the target window is judged
    // again inside, on the window the action really lands in.
    const cuaUp = await this.cuaAvailable();
    this.cuaUp = cuaUp;
    if (cuaUp && CUA_ROUTED.has(command.command)) {
      const done = await this.cuaCommand(lane, actor, display, command, access);
      if (done !== LEGACY) return done;
    }
    // The usual path drives the person's real pointer, keyboard and focus: one agent at a time, the check of
    // the application in front included, so that another agent cannot bring a window forward in between.
    if (LEGACY_SCREEN.has(command.command)) await this.hold(lane, actor, [SCREEN]);
    // Everything is refused except an explicit list: what takes the screen, mouse or keyboard needs the
    // application in front allowed in the foreground mode, each application carrying its own mode.
    if (actor === 'agent' && FOREGROUND_GATED.has(command.command)) {
      const front = await readForegroundWindow(platform, this.exec);
      // Before the allowed applications: a browser on the list must not open Timon to the agent's clicks.
      if (TIMON_PAGE_GATED.has(command.command)) this.refuseTimonPage(front, 'The window in front');
      await this.requireForeground(front.app, access, 'The foreground application');
    }
    if (command.command === 'a11y_probe_app' && actor !== 'human') {
      throw new ComputerCommandError('Only a person can probe an application.', 403, 'forbidden');
    }
    switch (command.command) {
      case 'list_windows': return this.windows(platform);
      case 'focus_window': return this.focus(lane, actor, platform, command.id, access);
      case 'open_app': return this.openApplication(lane, actor, platform, command.app, access);
      case 'wait_for': return this.waitFor(lane, actor, platform, display, command, access);
      case 'a11y_tree': return this.a11yTree(lane, actor, platform, display, command, access);
      case 'a11y_action': return this.a11yAction(lane, actor, platform, command, access, display);
      case 'a11y_probe_app': return this.probeApp(lane, display, command.windowId);
      case 'screenshot': return this.screenshot(lane, actor, platform, display, command, access);
      case 'cursor_position': {
        const point = this.deps.cursor();
        return pointsToImage(display, this.currentFrame(lane, display), point.x, point.y);
      }
      case 'wait':
        await (this.deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(command.ms);
        return {};
      default: return this.input(lane, actor, platform, display, command, access);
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

  /**
   * Minimises Timon's windows. The daemon sends it only once a signed-in person approved it on a card, for this
   * call; the guard on Timon's pages is not touched: whatever window shows Timon afterwards is refused as before.
   * `minimized: 0` when nothing could be (Timon open in a browser, a window already down).
   */
  private minimizeTimon(): { minimized: number } {
    const minimize = this.deps.minimizeTimon;
    if (!minimize) throw new ComputerCommandError('Minimising Timon is not available here: ask the user to move Timon out of the way.', 501, 'computer_timon_minimize_unavailable');
    const done = minimize();
    if (done.count > 0) this.timonMinimized.push(done);
    return { minimized: done.count };
  }

  /** Puts back what `minimize_timon` took down; the number of minimisings undone. */
  private restoreTimon(): number {
    const undo = this.timonMinimized;
    this.timonMinimized = [];
    for (const done of undo) {
      try { done.restore(); } catch { /* a window closing meanwhile */ }
    }
    return undo.length;
  }

  /** The application must be allowed in any mode (reading and acting through accessibility). */
  private requireAllowed(app: Parameters<typeof describeApp>[0], access: AppAccess, subject: string, needs: RefusedApp['needs'] = 'any'): ComputerUseMode {
    const mode = appMode(app, access.apps, 'foreground', access.everything);
    if (!mode) throw this.notAllowed(app, access, subject, needs);
    return mode;
  }

  /**
   * The application must be allowed in the foreground mode: a background one is told to use accessibility.
   * One in the free-pointer mode is driven through its own window by Cua Driver; a path that would use the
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

  /**
   * The usual path never serves an application in the free-pointer mode: only Cua Driver works in a window
   * without the real pointer. Refused, with the Foreground mode proposed, and never run with the real pointer.
   */
  private requireVirtualInput(app: AppIdentity | null): never {
    const name = app?.name || app?.exe || app?.bundle || 'This application';
    const why = this.cuaProblem ? ` ${cuaProblemSentence(this.cuaProblem)}` : '';
    throw new ComputerCommandError(
      `${name} is set to "Foreground, free pointer", but Cua Driver ${this.cuaProblem ? 'cannot be used' : 'is not running'}, and nothing else can send events to one application.${why} `
      + 'Nothing was done, and the real pointer was not used instead. '
      + 'Ask the user to set this application to Foreground in the agent\'s allowed applications, then try again.',
      422, 'computer_virtual_input_unsupported', this.refusedApp(app, 'foreground'));
  }

  /** The rectangle of the display a window covers, or `window_not_visible`. */
  private async windowRegion(platform: InputPlatform, display: DisplayInfo, entry: WindowEntry, isolated = false): Promise<Region> {
    let bounds;
    try { bounds = await windowBounds(platform, this.exec, entry, display.scaleFactor, isolated); }
    catch { throw new ComputerCommandError('Reading the window\'s position failed.', 502, 'windows_failed'); }
    const region = bounds ? clipToDisplay(display, bounds) : null;
    if (!region) {
      throw new ComputerCommandError('That window is minimised or not on the main screen. Bring it forward with focus_window.', 409, 'window_not_visible');
    }
    // The isolated image starts at the window's origin. A clipped frame would aim input at a different point.
    if (isolated && bounds && (region.width < bounds.width || region.height < bounds.height)) {
      throw new ComputerCommandError('Move the entire window onto the main screen before capturing it.', 409, 'window_not_visible');
    }
    return region;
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

  private async matchA11yElement(windowId: string, query: string): Promise<{ elementId: string } | null> {
    let raw;
    try { raw = await this.a11y.tree({ windowId, maxDepth: A11Y_DEFAULT_MAX_DEPTH, maxNodes: A11Y_MAX_NODES, query }); }
    catch (error) {
      if (error instanceof A11yError && (error.kind === 'stale' || error.kind === 'too_large')) return null;
      throw this.a11yFailure(error, 'Reading the accessibility tree failed.');
    }
    const node = firstElementMatching(raw.nodes, query);
    return node ? { elementId: elementId(windowId, node.path) } : null;
  }

  private async a11yTree(
    lane: Lane, actor: ComputerActor, platform: InputPlatform, display: DisplayInfo, command: Extract<ComputerCommand, { command: 'a11y_tree' }>, access: AppAccess,
    window?: WindowEntry, frame = this.currentFrame(lane, display),
  ): Promise<A11yTree> {
    await this.requireA11y();
    let info;
    try { info = window ?? await findWindow(platform, this.exec, command.windowId ?? null); }
    catch (error) { throw windowsFailure(error); }
    if (!info) throw new ComputerCommandError(command.windowId ? 'No open window has this id.' : 'No window is in front.', 404, 'window_not_found');
    if (actor === 'agent') this.requireAllowed(info.identity, access, 'The application of that window');
    const query = command.query?.trim().toLowerCase();
    let raw;
    try { raw = await this.a11y.tree({ windowId: info.id, maxDepth: command.maxDepth, maxNodes: command.maxNodes, ...(query ? { query } : {}) }); }
    catch (error) { throw this.a11yFailure(error, 'Reading the accessibility tree failed.'); }
    this.keepBounds(info.id, raw.nodes);
    return buildTree({ id: info.id, title: info.title, app: info.app }, raw, { maxDepth: command.maxDepth, maxNodes: command.maxNodes, ...(query ? { query } : {}) }, display, frame);
  }

  private async a11yAction(
    lane: Lane, actor: ComputerActor, platform: InputPlatform, command: Extract<ComputerCommand, { command: 'a11y_action' }>, access: AppAccess,
    display?: DisplayInfo, window?: WindowEntry, marks?: CuaState['marks'],
  ): Promise<unknown> {
    await this.requireA11y();
    // A mark names the element it numbered: the same checks follow as for its id.
    const id = command.mark !== undefined ? this.staleMark() : command.id;
    const target = parseElementId(id);
    if (!target) throw new ComputerCommandError('"id" must be an element id returned by a11y_tree.');
    // Another agent may act in another window meanwhile, not in this one; focusing an element takes the person's focus.
    await this.hold(lane, actor, command.action === 'focus' ? [windowLock(target.windowId), SCREEN] : [windowLock(target.windowId)]);
    let entry;
    try { entry = window ?? await findWindow(platform, this.exec, target.windowId); }
    catch { throw new ComputerCommandError('Reading the windows failed.', 502, 'windows_failed'); }
    if (!entry) throw this.a11yFailure(new A11yError('stale', 'No such window.'), '');
    const app = entry.identity;
    let title = entry.title;
    // Pressing a button through accessibility approves a card as surely as a click does. On macOS the
    // list's title comes from the window server; the window's AXTitle is judged as well.
    if (actor === 'agent') {
      this.refuseTimonPage(entry, 'That window');
      const axTitle = await readAccessibilityTitle(platform, this.exec, entry.id);
      if (axTitle) {
        this.refuseTimonPage({ title: axTitle }, 'That window');
        title = axTitle;
      }
    }
    // An application driven in the background never gets the user's focus, mouse or keyboard.
    const mode = actor === 'agent' ? this.requireAllowed(app, access, 'The application of that element') : 'foreground';
    if (mode === 'background' && command.action === 'focus') {
      throw new ComputerCommandError('This application is allowed in the background only: use a11y_tree and a11y_action. Focusing an element would take the user\'s focus.', 403, 'computer_background_only', this.refusedApp(app, 'foreground'));
    }
    if (window && command.action === 'focus') {
      throw new ComputerCommandError('Focusing an element would take the user\'s focus while the driver works in the background.', 422, 'a11y_action_unsupported');
    }
    const background = mode === 'background' || window !== undefined;
    let a11yApproval: A11yTargetApproval | undefined;
    if (lane.confirmation === 'prepare') {
      if (!entry.pid) throw actionTargetChanged();
      try {
        const identity = await this.a11y.prepareTarget({ ...target, pid: entry.pid });
        a11yApproval = { pid: entry.pid, identity };
      } catch { throw actionTargetChanged(); }
    } else if (lane.confirmation) {
      a11yApproval = lane.confirmation.target.a11yApproval;
      if (!a11yApproval) throw actionTargetChanged();
    }
    this.confirmTarget(lane, { engine: window ? 'driver' : 'native', app, window: { id: entry.id, pid: entry.pid, title },
      a11yApproval, detail: { id, background } }, [marks, this.bounds.get(entry.id)]);
    if (display) this.frameElement(lane, display, target.windowId, target.path);
    try {
      await this.a11y.act({ ...target, action: command.action, ...(command.value === undefined ? {} : { value: command.value }),
        ...(background ? { background: true } : {}), ...(a11yApproval ? { approval: a11yApproval } : {}),
        ...(a11yApproval && command.action === 'set_value' ? { noKeyboard: true } : {}) });
    } catch (error) {
      if (a11yApproval && error instanceof A11yError && (error.kind === 'target_changed' || error.kind === 'stale')) throw actionTargetChanged();
      if (!a11yApproval && background && command.action === 'set_value' && error instanceof A11yError && error.kind === 'failed') {
        throw new ComputerCommandError('This field refused the value through accessibility, and an application allowed in the background only may not be typed into with the keyboard. Try another element, or ask the user to allow this application in the foreground mode.', 502, 'a11y_failed');
      }
      // Some toolkits refuse to write a field's text through accessibility (Chromium under Linux did,
      // CI run 46006353531): focus the element through accessibility, then select its content and type
      // the value with the keyboard. The keyboard goes to the application in front, so the allowed
      // applications are checked again on it, as for any typed text. An approval of
      // an accessibility action applies only to the named element and cannot authorize that fallback.
      if (lane.confirmation || command.action !== 'set_value' || !(error instanceof A11yError) || error.kind !== 'failed' || !display) {
        throw this.a11yFailure(error, 'The accessibility action failed.');
      }
      // From here the person's focus and keyboard are used: no other agent's until the text is typed.
      await this.hold(lane, actor, [SCREEN]);
      try { await this.a11y.act({ windowId: target.windowId, path: target.path, action: 'focus' }); }
      catch (focusError) { throw this.a11yFailure(focusError, 'The accessibility action failed.'); }
      await (this.deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))))(150);
      // With a free pointer the keys must go to the element's own window, never to the application in front.
      if (mode === 'virtual') this.requireVirtualInput(app);
      if (actor === 'agent') {
        const front = await readForegroundWindow(platform, this.exec);
        this.refuseTimonPage(front, 'The window in front');
        await this.requireForeground(front.app, access, 'The foreground application');
      }
      await this.input(lane, actor, platform, display, { command: 'key', keys: platform === 'darwin' ? 'cmd+a' : 'ctrl+a' }, access);
      if ((command.value ?? '') !== '') await this.input(lane, actor, platform, display, { command: 'type', text: command.value ?? '' }, access);
      else await this.input(lane, actor, platform, display, { command: 'key', keys: 'Backspace' }, access);
      return { ok: true, via: 'keyboard' };
    }
    return { ok: true };
  }

  private async focus(lane: Lane, actor: ComputerActor, platform: InputPlatform, id: string, access: AppAccess): Promise<unknown> {
    let entry;
    try { entry = await findWindow(platform, this.exec, id); }
    catch { throw new ComputerCommandError('Reading the windows failed.', 502, 'windows_failed'); }
    if (!entry) throw new ComputerCommandError('No open window has this id.', 404, 'window_not_found');
    const app = entry.identity;
    if (actor === 'agent' && this.requireAllowed(app, access, 'The application of that window', 'foreground') === 'virtual') this.requireVirtualInput(app);
    // An agent only brings forward the windows of the applications it may drive in the foreground.
    if (actor === 'agent') await this.requireForeground(app, access, 'The application of that window');
    if (lane.confirmation) this.refuseTimonPage(entry, 'That window');
    this.confirmTarget(lane, { engine: 'native', app, window: { id, pid: entry.pid, title: entry.title } });
    let focused = false;
    try { focused = await focusWindow(platform, this.exec, id); }
    catch { throw new ComputerCommandError('Bringing the window forward failed.', 502, 'windows_failed'); }
    return { focused };
  }

  /**
   * Launches an application, or brings it forward when it runs. Judged as `focus_window` is, on the
   * application the argument RESOLVES to (its bundle id, name and executable), before anything starts:
   * it must be allowed in the foreground mode and not excluded, and Timon itself is never opened.
   */
  private async openApplication(lane: Lane, actor: ComputerActor, platform: InputPlatform, spec: string, access: AppAccess): Promise<unknown> {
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
        if (this.requireAllowed(app.identity, access, 'That application', 'foreground') === 'virtual') this.requireVirtualInput(app.identity);
        await this.requireForeground(app.identity, access, 'That application');
      }
      this.confirmTarget(lane, { engine: 'native', app: app.identity, detail: app });
      return await openApp(platform, this.exec, spec, app, sleep);
    } catch (error) {
      if (!(error instanceof AppOpenError)) throw error instanceof ComputerCommandError || error instanceof ActionPrepared ? error : new ComputerCommandError('Opening the application failed.', 502, 'app_launch_failed');
      if (error.kind === 'unsupported') throw new ComputerCommandError(openUnsupportedMessage(platform, this.cuaUp, this.cuaProblem), 501, 'open_app_unsupported');
      if (error.kind === 'not_found') {
        throw new ComputerCommandError(appNotFoundMessage(platform, spec), 404, 'app_not_found');
      }
      if (error.kind === 'ambiguous') throw new ComputerCommandError(error.message, 404, 'app_not_found');
      throw new ComputerCommandError(error.message, 502, 'app_launch_failed');
    }
  }

  /**
   * `wait_for`: hands back control as soon as a window, the foreground application, an element or a still
   * screen is seen, instead of a fixed pause. A deadline that passes is `met: false`, never an error.
   * Judged like the reads it replaces: a window or the foreground can be waited on for any application,
   * an element needs its window's application allowed (in any mode, as `a11y_tree`), and a still screen
   * is a capture, so the application in front (or the window's) must be allowed in the foreground mode, as
   * for `screenshot`. This class polls, through the same reads.
   */
  private async waitFor(
    lane: Lane, actor: ComputerActor, platform: InputPlatform, display: DisplayInfo, command: Extract<ComputerCommand, { command: 'wait_for' }>, access: AppAccess,
  ): Promise<unknown> {
    const { condition, timeoutMs } = command;
    const clock: PollClock = { now: () => this.now(), sleep: this.deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))) };
    // The user's stop ends a wait that polls from here. A wait holds no lock: it only reads.
    const interrupted = (): void => this.refuseStopped(lane, actor);
    const answer = (met: boolean, waitedMs: number, extra: Record<string, unknown> = {}) => ({ met, waitedMs, condition: condition.kind, ...extra });
    switch (condition.kind) {
      case 'window': {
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
        const { found, waitedMs } = await pollUntil(clock, timeoutMs, WAIT_FOR_ELEMENT_POLL_MS, async () => {
          const windowId = await target();
          if (!windowId) return null;
          return this.matchA11yElement(windowId, query);
        }, interrupted);
        return answer(found !== null, waitedMs, found ?? {});
      }
      case 'stable': {
        const wanted = condition.windowId ?? (actor === 'agent' ? FRONT_WINDOW : undefined);
        const target = wanted ? await this.captureWindow(actor, platform, display, wanted, access) : null;
        const { found, waitedMs } = await pollForStability(clock, timeoutMs, condition.quietMs, async () => {
          const current = actor === 'agent' && target
            ? await this.captureWindow(actor, platform, display, target.window.id, access) : target;
          if (current?.pid !== target?.pid) throw new ComputerCommandError('The target window changed during the wait.', 409, 'window_not_found');
          return this.changeSample(await this.capture(actor, CHANGE_THUMBNAIL, current));
        }, interrupted);
        return answer(found !== null, waitedMs, found ? { quietMs: condition.quietMs } : {});
      }
    }
  }

  /** For a person adding an application: is its accessibility tree rich enough to be driven in the background? */
  private async probeApp(lane: Lane, display: DisplayInfo, windowId: string): Promise<unknown> {
    await this.requireA11y();
    let raw;
    try { raw = await this.a11y.tree({ windowId, maxDepth: A11Y_DEFAULT_MAX_DEPTH, maxNodes: A11Y_PROBE_MAX_NODES }); }
    catch (error) { throw this.a11yFailure(error, 'Reading the accessibility tree failed.'); }
    const tree = buildTree({ id: windowId, title: '', app: '' }, raw, { maxDepth: A11Y_DEFAULT_MAX_DEPTH, maxNodes: A11Y_PROBE_MAX_NODES }, display, this.currentFrame(lane, display));
    return probeVerdict(tree.nodes);
  }

  /**
   * The first refused action is what shows the person the system prompt: without it, a grant
   * that was never asked for stays missing and nothing tells them where to give it.
   */
  private async askPermission(reason: 'permission-screen' | 'permission-accessibility'): Promise<void> {
    const request = this.deps.requestPermission;
    if (!request) return;
    const last = this.asked.get(reason);
    if (last !== undefined && this.now() - last < PERMISSION_ASK_INTERVAL_MS) return;
    this.asked.set(reason, this.now());
    // The grant changes outside the app: probe again at the next command rather than in 3 s.
    this.probe = null;
    try { await request(reason); } catch { /* A failed prompt leaves the refusal as it is. */ }
  }

  /** The frame this agent's coordinates are pixels of: its own last capture, never another agent's. */
  private currentFrame(lane: Lane, display: DisplayInfo): Frame {
    return lane.frame ?? screenshotSize(display, COMPUTER_DEFAULT_MAX_WIDTH);
  }

  /**
   * The rectangle of the display a window capture maps to, and the window it is.
   */
  private async captureWindow(
    actor: ComputerActor, platform: InputPlatform, display: DisplayInfo, windowId: string, access: AppAccess,
  ): Promise<CaptureTarget> {
    const front = windowId === FRONT_WINDOW;
    let entry;
    try { entry = await findWindow(platform, this.exec, front ? null : windowId); }
    catch { throw new ComputerCommandError('Listing the windows failed.', 502, 'windows_failed'); }
    if (!entry) throw new ComputerCommandError(front ? 'No window is in front.' : 'No open window has this id.', 404, 'window_not_found');
    if (actor === 'agent') {
      this.refuseTimonPage(entry, 'That window');
      await this.requireForeground(entry.identity, access, 'The application of that window');
      if (entry.pid === undefined) throw new ComputerCommandError('The window owner could not be verified.', 503, 'computer_capture_isolation_unavailable');
    }
    const region = await this.windowRegion(platform, display, entry, actor === 'agent');
    return { region, window: { id: entry.id, title: entry.title, app: entry.app }, pid: entry.pid };
  }

  /** Numbered captures require a driver-backed window frame, so the usual path returns `marksUnavailable`. */
  private async screenshot(
    lane: Lane, actor: ComputerActor, platform: InputPlatform, display: DisplayInfo, command: Extract<ComputerCommand, { command: 'screenshot' }>, access: AppAccess,
  ): Promise<unknown> {
    const wanted = command.windowId ?? (actor === 'agent' ? FRONT_WINDOW : undefined);
    const target = wanted ? await this.captureWindow(actor, platform, display, wanted, access) : null;
    const size = screenshotSize(display, command.maxWidth, target?.region);
    const png = await this.capture(actor, size, target);
    if (!png || png.length === 0) throw new ComputerCommandError('Computer use is unavailable: permission-screen.', 503, 'computer_unavailable');
    if (actor === 'agent' && target) {
      const after = await this.captureWindow(actor, platform, display, target.window.id, access);
      if (after.pid !== target.pid || after.region.x !== target.region.x || after.region.y !== target.region.y
        || after.region.width !== target.region.width || after.region.height !== target.region.height) {
        throw new ComputerCommandError('The target window changed during capture. Take a new screenshot.', 409, 'window_not_found');
      }
    }
    // Later coordinates are expressed in this image, and in the rectangle it shows.
    const frame: Frame = target ? { ...size, region: target.region } : size;
    lane.frame = frame;
    lane.capturedWindow = actor === 'agent' ? target : null;
    // The capture is JPEG unless the encoder fell back to PNG: the bytes say which.
    const mimeType = png[0] === 0xff && png[1] === 0xd8 ? 'image/jpeg' : 'image/png';
    const marks: Record<string, unknown> = command.marks === undefined ? {} : { marks: [], marksUnavailable: true };
    return { mimeType, data: png.toString('base64'), ...this.thumbnailField(png, size.width), width: size.width, height: size.height, ...(target ? { window: target.window } : {}), ...marks };
  }

  /**
   * `thumbData`: the capture reduced for the card of the conversation (the daemon keeps it, then drops the
   * field before the agent reads the answer). Nothing when the capture is already that small or no encoder is there.
   */
  private thumbnailField(picture: Buffer, width: number): { thumbData?: string } {
    if (!this.deps.thumbnail || width <= THUMBNAIL_WIDTH) return {};
    try {
      const small = this.deps.thumbnail(picture, THUMBNAIL_WIDTH);
      return small && small.length > 0 ? { thumbData: small.toString('base64') } : {};
    } catch {
      return {};
    }
  }

  /**
   * Without a driver-backed window frame no number is current.
   */
  private staleMark(): never {
    throw new ComputerCommandError(
      'No annotated capture is current: a number only holds until the next capture. Take a screenshot with marks, then use its numbers.', 409, 'mark_stale');
  }

  private async capture(actor: ComputerActor, size: ImageSize, target: CaptureTarget | null): Promise<Buffer | null> {
    if (actor === 'human') return this.deps.capture(size, target?.region);
    const picture = target ? await this.deps.captureIsolated?.(size, target.window.id) : null;
    if (!picture?.length) throw new ComputerCommandError('An isolated capture of that window is unavailable.', 503, 'computer_capture_isolation_unavailable');
    return picture;
  }

  private changeSample(picture: Buffer | null): Buffer {
    if (!picture?.length) throw new ComputerCommandError('Computer use is unavailable: permission-screen.', 503, 'computer_unavailable');
    const sample = this.deps.sampleChange?.(picture);
    if (!sample || sample.length !== CHANGE_THUMBNAIL.width * CHANGE_THUMBNAIL.height) {
      throw new ComputerCommandError('Reading a change thumbnail failed.', 502, 'computer_change_thumbnail_failed');
    }
    return sample;
  }

  /** Draws an action of the lane's agent, under its own name; a person's actions are not drawn. */
  private pointer(lane: Lane, event: PointerEvent): void {
    if (!lane.drawing) return;
    // Cosmetic: a failing drawing never fails the action it shows.
    try { this.deps.onPointer?.(event, lane.agent); } catch { /* nothing to draw on */ }
  }

  private keepBounds(windowId: string, nodes: ReadonlyArray<{ path: string; bounds?: A11yBounds }>): void {
    const map = new Map<string, A11yBounds>();
    for (const node of nodes) if (node.bounds) map.set(node.path, node.bounds);
    this.bounds.delete(windowId);
    this.bounds.set(windowId, map);
    while (this.bounds.size > BOUNDS_WINDOWS) this.bounds.delete(this.bounds.keys().next().value!);
  }

  /** The frame of the element an action touches, when its last tree gave its bounds. */
  private frameElement(lane: Lane, display: DisplayInfo, windowId: string, path: string): void {
    const bounds = this.bounds.get(windowId)?.get(path);
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width <= 0 || bounds.height <= 0) return;
    this.pointer(lane, { t: 'frame', x: bounds.x - (display.originX ?? 0), y: bounds.y - (display.originY ?? 0), w: bounds.width, h: bounds.height });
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
   * The agent's own pointer where a background action lands: it appears there at once (no glide, as the real
   * pointer does not move), drawn apart from the person's cursor.
   */
  private drawVirtual(lane: Lane, action: InputAction): void {
    const at = (x: number, y: number): void => {
      this.pointer(lane, { t: 'move', fromX: x, fromY: y, x, y, ms: 0, virtual: true });
    };
    switch (action.kind) {
      case 'move': case 'click': case 'scroll': at(action.x, action.y); break;
      case 'drag': at(action.fromX, action.fromY); at(action.toX, action.toY); break;
      default: break;
    }
  }

  private drawAction(lane: Lane, action: InputAction, motion: PointerMotion | undefined): void {
    const glide = (x: number, y: number): void => {
      this.pointer(lane, { t: 'move', fromX: motion?.fromX ?? x, fromY: motion?.fromY ?? y, x, y, ms: motion?.durationMs ?? 0 });
    };
    switch (action.kind) {
      case 'move': case 'click': glide(action.x, action.y); break;
      case 'scroll': this.pointer(lane, { t: 'move', fromX: action.x, fromY: action.y, x: action.x, y: action.y, ms: 0 }); break;
      case 'drag':
        this.pointer(lane, { t: 'move', fromX: action.fromX, fromY: action.fromY, x: action.fromX, y: action.fromY, ms: 0 });
        this.pointer(lane, { t: 'move', fromX: action.fromX, fromY: action.fromY, x: action.toX, y: action.toY, ms: DRAG_GLIDE_MS });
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
  private async refuseTimonUnder(lane: Lane, platform: InputPlatform, display: DisplayInfo, action: InputAction): Promise<void> {
    for (const point of actionPoints(action)) {
      const screen: ScreenPoint = { x: (display.originX ?? 0) + point.x, y: (display.originY ?? 0) + point.y };
      const under = await readWindowAt(platform, this.exec, screen, display.scaleFactor);
      if (under) this.refuseTimonPage(under, 'The window under that point');
      const target = lane.capturedWindow;
      if (target && (under?.id !== target.window.id || under.pid !== target.pid)) {
        throw new ComputerCommandError('The captured window is no longer under that point. Bring it to the front and take a new screenshot.', 409, 'computer_capture_target_changed');
      }
    }
  }

  private async confirmNativeInput(lane: Lane, platform: InputPlatform, display: DisplayInfo, action: InputAction, access: AppAccess): Promise<void> {
    const points = actionPoints(action);
    if (points.length === 0) {
      const front = await readForegroundWindow(platform, this.exec, true);
      this.refuseTimonPage(front, 'The window in front');
      if (!front.app || !front.id || !front.pid) throw actionTargetChanged();
      await this.requireForeground(front.app, access, 'The foreground application');
      this.confirmTarget(lane, { engine: 'native', app: front.app, window: { id: front.id, pid: front.pid, title: front.title } });
      return;
    }

    const readAt = (point: ScreenPoint) => readWindowAt(platform, this.exec,
      { x: (display.originX ?? 0) + point.x, y: (display.originY ?? 0) + point.y }, display.scaleFactor);
    const under = await readAt(points[0]!);
    if (!under?.id || !under.pid) throw actionTargetChanged();
    const entry = await findWindow(platform, this.exec, under.id);
    if (!entry || entry.pid !== under.pid) throw actionTargetChanged();
    await this.requireForeground(entry.identity, access, 'The application under that point');
    const bounds = await windowBounds(platform, this.exec, entry, display.scaleFactor).catch(() => null);
    for (const point of points) {
      const hit = await readAt(point);
      if (hit?.id !== under.id || hit.pid !== under.pid) throw actionTargetChanged();
      this.refuseTimonPage(hit, 'The window under that point');
    }
    this.confirmTarget(lane, { engine: 'native', app: entry.identity, window: { id: entry.id, pid: entry.pid, title: under.title || entry.title },
      detail: { points, bounds, display } }, [lane.frame, lane.capturedWindow]);
  }

  private async input(lane: Lane, actor: ComputerActor, platform: InputPlatform, display: DisplayInfo, command: ComputerCommand, access: AppAccess): Promise<unknown> {
    const frame = this.currentFrame(lane, display);
    const point = (x: number, y: number) => imageToPoints(display, frame, x, y);
    // A number of an annotated capture is Cua's to resolve: here none is current.
    const aimed = async (aim: { x?: number; y?: number; mark?: number }) => (aim.mark !== undefined
      ? this.staleMark()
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
    if (actor === 'agent') await this.refuseTimonUnder(lane, platform, display, action);
    if (lane.confirmation) await this.confirmNativeInput(lane, platform, display, action, access);
    const motion = lane.confirmation ? undefined : this.motion(display);
    // The ghost pointer glides alongside the real one, from the same place and for the same time.
    this.drawAction(lane, action, motion);
    try {
      await runInput(this.exec, this.deps.platform as InputPlatform, action, display, motion);
    } catch (error) {
      // A key name refused keeps its own answer, as when the command was built before the run.
      if (error instanceof ComputerCommandError) throw error;
      // Never echo the error: for `type` it could carry the text.
      throw new ComputerCommandError(INPUT_TIMEOUT_NOTE, 502, 'input_failed');
    }
    if (action.kind === 'click') this.pointer(lane, { t: 'click', x: action.x, y: action.y, n: action.count });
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
    try { await cua.ready(); this.cuaDownAt = 0; this.cuaProblem = null; return true; }
    catch (error) { this.cuaDown(error); return false; }
  }

  /** Cua could not be used: wait before the next try, and keep why for the refusals and the setup card. */
  private cuaDown(error: unknown): void {
    this.cuaDownAt = this.now() || 1;
    this.cuaProblem = cuaEngineProblem(error);
  }

  /** The lane's own Cua state: each agent has its session, its cursor, its window and its captures. */
  private cuaState(lane: Lane): CuaState {
    let state = this.cuaStates.get(lane.key);
    if (!state) {
      state = {
        lane,
        // The agent's name labels the session, hence the badge under its cursor.
        session: this.deps.cua!.session(lane.agent ?? 'timon', lane.agent), current: null, frame: null, readOwners: new Map(), lastTree: null, marks: null, apps: null,
        cursor: null, display: null, placed: new Set(), begun: false, settings: DEFAULT_CURSOR_SETTINGS, touched: null, thumbAt: new Map(),
      };
      this.cuaStates.set(lane.key, state);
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

  /**
   * The answer of an action that changed a window, with a small capture of that window beside it (`thumbData`):
   * the daemon keeps it for the card of the conversation and drops it before the agent reads the answer, so the
   * model's context does not grow. Nothing for an answer that is not an action's, and never an error: the
   * action succeeded, the picture is a courtesy.
   */
  private async cuaWithThumb(state: CuaState, answer: unknown): Promise<unknown> {
    const win = state.touched;
    state.touched = null;
    if (!win || answer === LEGACY || !answer || typeof answer !== 'object' || !this.deps.thumbnail) return answer;
    const at = this.now();
    const last = state.thumbAt.get(win.id);
    if (last !== undefined && at - last < ACTION_THUMB_GAP_MS) return answer;
    // Marked before the capture: a window that fails to answer is not asked again at once.
    state.thumbAt.set(win.id, at);
    try {
      if (this.deps.platform === 'win32') {
        if (!win.bounds || win.bounds.width <= 0 || win.bounds.height <= 0) return answer;
        const size = screenshotSize({ ...win.bounds, scaleFactor: 1 }, THUMBNAIL_WIDTH);
        const small = await this.deps.captureIsolated?.(size, win.id);
        const jpeg = small && this.deps.thumbnail(small, size.width);
        return jpeg?.length ? { ...answer, thumbData: jpeg.toString('base64') } : answer;
      }
      const shot = await state.session.call('get_window_state', { pid: win.pid, window_id: win.windowId, include_accessibility_tree: false, max_dimension: THUMBNAIL_WIDTH }, ACTION_THUMB_TIMEOUT_MS);
      // A locked screen hides the window: no picture of it, and no error either.
      if (shot.data?.degraded_reason === CUA_SCREEN_LOCKED) return answer;
      const picture = cuaCapture(shot);
      if (!picture) return answer;
      const small = this.deps.thumbnail(picture.data, Math.min(picture.width, THUMBNAIL_WIDTH));
      return small && small.length > 0 ? { ...answer, thumbData: small.toString('base64') } : answer;
    } catch {
      return answer;
    }
  }

  /** Cua's own grants (its app holds them on macOS); null when it does not answer. */
  private async cuaGrants(lane: Lane): Promise<{ accessibility: boolean; screen: boolean } | null> {
    try {
      const answer = await this.cuaState(lane).session.call('check_permissions');
      return { accessibility: answer.data?.accessibility === true, screen: answer.data?.screen_recording === true };
    } catch { return null; }
  }

  /** A Cua failure as the answer an agent reads; the screen being locked shows the banner. */
  private cuaFail(error: unknown, fallback: string): ComputerCommandError {
    const out = cuaCommandError(error, fallback, SCREEN_LOCKED_MESSAGE);
    if (out.code === 'computer_screen_locked') { this.screenLocked = true; this.publish(); }
    if (error instanceof CuaError && (error.code === 'daemon_lost' || error.code === 'timeout')) this.cuaDown(error);
    return out;
  }

  /** `degraded_reason: screen_locked` is an answer, not a refusal: the lock hid every window from accessibility. */
  private cuaLocked(data: Record<string, unknown> | null): void {
    if (data?.degraded_reason !== CUA_SCREEN_LOCKED) return;
    throw new ComputerCommandError(SCREEN_LOCKED_MESSAGE, 409, 'computer_screen_locked');
  }

  private async cuaCommand(lane: Lane, actor: ComputerActor, display: DisplayInfo, command: ComputerCommand, access: AppAccess): Promise<unknown> {
    const state = this.cuaState(lane);
    state.touched = null;
    try {
      if (!lane.confirmation) await this.cuaBegin(state);
      switch (command.command) {
        case 'list_windows': return await this.cuaListWindows(state);
        case 'focus_window': return await this.cuaFocus(actor, state, command.id, access);
        case 'open_app': return await this.cuaWithThumb(state, await this.cuaOpen(actor, state, command.app, access));
        case 'wait_for': return await this.cuaWaitFor(actor, state, command, access);
        case 'a11y_tree': return await this.cuaReadTree(actor, state, display, command, access);
        case 'a11y_action': return await this.cuaWithThumb(state, await this.cuaAct(actor, state, display, command, access));
        case 'screenshot': return await this.cuaScreenshot(actor, state, display, command, access);
        default: return await this.cuaWithThumb(state, await this.cuaInput(actor, state, display, command, access));
      }
    } catch (error) {
      if (error instanceof ActionPrepared) throw error;
      // The driver went away before anything was sent: the usual path answers instead.
      if (error instanceof CuaError && (error.code === 'absent' || error.code === 'version')) { this.cuaDown(error); this.cuaUp = false; return LEGACY; }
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
    const listed = (await state.session.call('list_windows')).data;
    this.cuaLocked(listed);
    const wins = parseCuaWindows(listed);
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
    const win = named ? scan.wins.find((w) => w.id === id || this.nativeWindowId(w) === id) : scan.front;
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
    // With a free pointer nothing comes forward: the window is the one the agent works in. Otherwise the
    // person's focus moves, which no other agent may do at the same moment.
    await this.hold(state.lane, actor, mode === 'virtual' ? [windowLock(win.id)] : [windowLock(win.id), SCREEN]);
    this.confirmTarget(state.lane, { engine: 'driver', app: entry.identity, window: { id: win.id, pid: win.pid, title: win.title }, detail: mode });
    state.current = win.id;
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
    let found = cuaFindApp(listed, spec);
    let exe: string | null = null;
    if (this.deps.platform === 'win32') ({ found, exe } = await this.windowsApp(listed, spec, found));
    if (!found) throw new ComputerCommandError(appNotFoundMessage(this.deps.platform, spec), 404, 'app_not_found');
    // Its process joins its names: an application allowed as `mspaint.exe` (what its window says) opens as `Paint`.
    const identity: AppIdentity = {
      name: found.name, ...(found.bundle ? { bundle: found.bundle } : {}), ...(exe && exe.toLowerCase() !== found.name.toLowerCase() ? { exe } : {}),
    };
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
    // Two agents launching one application at once would each take the window the other started.
    await this.hold(state.lane, actor, [appLock(found.bundle ?? found.name)]);
    this.confirmTarget(state.lane, { engine: 'driver', app: identity, detail: found });
    const packaged = cuaPackagedAumid(found, this.deps.platform) !== null;
    const launched = (await state.session.call('launch_app', cuaLaunchArgs(found, this.deps.platform))).data;
    const pid = typeof launched?.pid === 'number' && launched.pid > 0 ? launched.pid : found.pid;
    let windows = cuaLaunchedWindows(launched, pid, found.name);
    if (packaged && !windows.length) windows = await this.cuaAwaitWindow(actor, state, found.name, pid);
    const windowId = windows[0]?.id;
    if (windowId) state.current = windowId;
    if (windows[0]) state.touched = windows[0];
    return {
      // Cua names a packaged launch by its activation id: the name the list gave is the one the agent knows.
      name: !packaged && typeof launched?.name === 'string' ? launched.name : found.name, bundleId: found.bundle ?? '', launched: !found.running,
      ...(pid ? { pid } : {}), ...(windowId ? { windowId } : {}), ...(mode === 'virtual' ? { virtual: true } : {}),
    };
  }

  /**
   * Windows: the process an application's launch starts, and the application a process name designates when
   * no name or package matched (`mspaint.exe` for Paint). Several applications behind one process name are
   * refused rather than picked. An unreadable manifest names no process: the application is judged on its
   * other names only.
   */
  private async windowsApp(listed: Record<string, unknown> | null, spec: string, found: CuaAppEntry | null): Promise<{ found: CuaAppEntry | null; exe: string | null }> {
    if (found) {
      const families = appxFamiliesOf([found]);
      return { found, exe: windowsExeOf(found, families.length ? await this.readAppx(families) : []) };
    }
    const apps = listedWindowsApps(listed);
    const appx = appxFamiliesOf(apps).length ? await this.readAppx([]) : [];
    const hits = findByExe(apps, spec, appx);
    if (hits.length > 1) {
      const names = hits.map((hit) => hit.app.name || hit.app.bundle || '').filter(Boolean).slice(0, 5).join(', ');
      throw new ComputerCommandError(`"${spec.slice(0, 80)}" is the process of several applications (${names}). Open one of them by its name.`, 404, 'app_not_found');
    }
    return hits[0] ? { found: hits[0].app, exe: hits[0].exe } : { found: null, exe: null };
  }

  /** The applications of these Store packages (every installed one when empty), from their manifests. */
  private async readAppx(families: readonly string[]): Promise<AppxApp[]> {
    try { return parseAppx((await this.exec(appxCommand(families))).stdout); } catch { return []; }
  }

  /**
   * A Store application's windows, once its activation answered without one. Windows may start it a moment after the
   * activation returns, so a short wait for a window of its process stands between the call and the answer. No window
   * in time, or no process at all: it did not start, and the agent is told so rather than "launched".
   */
  private async cuaAwaitWindow(actor: ComputerActor, state: CuaState, name: string, pid: number | undefined): Promise<CuaWindow[]> {
    const failed = (): ComputerCommandError => new ComputerCommandError(`${name} could not be started: no window of it appeared.`, 502, 'app_launch_failed');
    if (!pid) throw failed();
    const clock: PollClock = { now: () => this.now(), sleep: this.deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))) };
    const { found } = await pollUntil(clock, CUA_OPEN_WINDOW_MS, WAIT_FOR_POLL_MS, async () => {
      const wins = parseCuaWindows((await state.session.call('list_windows')).data).filter((w) => w.pid === pid && w.onScreen);
      return wins.length ? wins : null;
    }, () => this.refuseStopped(state.lane, actor));
    if (!found) throw failed();
    return found;
  }

  /** The screen-size-independent part of `wait_for`: a window, the application in front, or an element, through Cua's reads. */
  private async cuaWaitFor(actor: ComputerActor, state: CuaState, command: Extract<ComputerCommand, { command: 'wait_for' }>, access: AppAccess): Promise<unknown> {
    const { condition, timeoutMs } = command;
    const clock: PollClock = { now: () => this.now(), sleep: this.deps.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))) };
    // Only reads: a wait holds no lock, so another agent acts in the window it watches.
    const interrupted = (): void => this.refuseStopped(state.lane, actor);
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
        await this.requireA11y();
        const query = condition.query.toLowerCase();
        let pinned: CuaWindow | null = null;
        const { found, waitedMs } = await pollUntil(clock, timeoutMs, WAIT_FOR_ELEMENT_POLL_MS, async () => {
          if (!pinned) {
            const scan = await this.cuaScan(state);
            const wanted = condition.windowId && condition.windowId !== FRONT_WINDOW ? condition.windowId : null;
            const win = wanted ? scan.wins.find((w) => w.id === wanted || this.nativeWindowId(w) === wanted) : scan.front;
            if (!win) return null;
            if (actor === 'agent') this.requireAllowed(cuaEntry(win, scan.apps, false).identity, access, 'The application of that window');
            pinned = win;
          }
          const entry = await this.cuaNativeWindow(pinned);
          const match = await this.matchA11yElement(entry.id, query);
          if (match) state.readOwners.set(entry.id, pinned.pid);
          return match;
        }, interrupted);
        return answer(found, waitedMs);
      }
      case 'stable': {
        if (actor === 'human') return LEGACY;
        const scan = await this.cuaScan(state);
        const win = this.cuaPick(scan, condition.windowId ?? FRONT_WINDOW);
        const { found, waitedMs } = await pollForStability(clock, timeoutMs, condition.quietMs, async () => {
          const current = await this.cuaScan(state);
          const target = current.wins.find((w) => w.id === win.id && w.pid === win.pid);
          if (!target) throw new ComputerCommandError('The target window changed during the wait.', 409, 'window_not_found');
          const entry = cuaEntry(target, current.apps, current.front?.id === target.id);
          this.refuseCuaTimon(entry);
          this.requireDrivable(entry.identity, access, 'The application of that window');
          if (this.deps.platform === 'win32') {
            return this.changeSample(await this.deps.captureIsolated?.(CHANGE_THUMBNAIL, target.id) ?? null);
          }
          const shot = await state.session.call('get_window_state', {
            pid: target.pid, window_id: target.windowId, include_accessibility_tree: false, max_dimension: CHANGE_THUMBNAIL.width,
          }, ACTION_THUMB_TIMEOUT_MS);
          this.cuaLocked(shot.data);
          return this.changeSample(cuaCapture(shot)?.data ?? null);
        }, interrupted);
        return answer(found ? { quietMs: condition.quietMs } : null, waitedMs);
      }
    }
  }

  private nativeWindowId(win: CuaWindow): string {
    return this.deps.platform === 'darwin' ? `${win.pid}:${win.id}` : win.id;
  }

  private async cuaNativeWindow(win: CuaWindow): Promise<WindowEntry> {
    const entry = await findWindow(this.deps.platform as InputPlatform, this.exec, this.nativeWindowId(win));
    if (entry?.pid !== win.pid) throw new ComputerCommandError('The selected window is no longer available to the system accessibility reader.', 404, 'window_not_found');
    return entry;
  }

  // The driver can return pixels alone. Use the OS accessibility readers for trees, since they
  // check password protection before requesting values.
  private async cuaReadTree(actor: ComputerActor, state: CuaState, display: DisplayInfo, command: Extract<ComputerCommand, { command: 'a11y_tree' }>, access: AppAccess): Promise<unknown> {
    const scan = await this.cuaScan(state);
    const win = this.cuaPick(scan, command.windowId);
    const identity = cuaEntry(win, scan.apps, scan.front?.id === win.id).identity;
    if (actor === 'agent') this.requireAllowed(identity, access, 'The application of that window');
    await this.requireA11y();
    // Agents take turns in one window: a tree read while another agent acts there would describe neither state.
    await this.hold(state.lane, actor, [windowLock(win.id)]);
    await this.cuaPlace(state, win);
    const entry = await this.cuaNativeWindow(win);
    const platform = this.deps.platform as InputPlatform;
    const bounds = await windowBounds(platform, this.exec, entry, display.scaleFactor, true).catch(() => null);
    const size = state.frame?.windowId === win.id ? state.frame : bounds;
    const frame = bounds && size ? {
      width: size.width, height: size.height,
      region: { ...bounds, x: bounds.x - (display.originX ?? 0), y: bounds.y - (display.originY ?? 0) },
    } : undefined;
    if (state.marks?.snapshot.windowId === win.id) state.marks = null;
    const tree = await this.a11yTree(state.lane, actor, platform, display, command, access, { ...entry, identity }, frame);
    state.current = win.id;
    state.readOwners.set(entry.id, win.pid);
    const unchanged = isDeepStrictEqual(state.lastTree, tree);
    state.lastTree = tree;
    return unchanged ? { ...tree, unchanged: true } : tree;
  }

  /** Refuse a mark when the window moved, changed owner or no longer has the annotated frame. */
  private cuaMark(state: CuaState, scan: { wins: CuaWindow[] }, n: number): { windowId: string; mark: ScreenMark; pixel: DrawnMark } {
    const held = state.marks;
    if (!held) return this.staleMark();
    const win = scan.wins.find((w) => w.id === held.snapshot.windowId && w.pid === held.pid);
    try {
      const mark = resolveMark(held.snapshot, n, win ? win.bounds : null);
      return { windowId: held.snapshot.windowId, mark, pixel: held.pixels.find((pixel) => pixel.n === mark.n)! };
    } catch (error) {
      if (error instanceof MarkStaleError) throw new ComputerCommandError(error.message, 409, 'mark_stale');
      throw error;
    }
  }

  private async cuaAct(
    actor: ComputerActor, state: CuaState, display: DisplayInfo, command: Extract<ComputerCommand, { command: 'a11y_action' }>, access: AppAccess,
  ): Promise<unknown> {
    const scan = await this.cuaScan(state);
    const id = command.mark === undefined ? command.id : this.cuaMark(state, scan, command.mark).mark.id;
    const target = parseElementId(id);
    if (!target) throw new ComputerCommandError('"id" must be an element id returned by a11y_tree.');
    const win = scan.wins.find((w) => this.nativeWindowId(w) === target.windowId && w.pid === state.readOwners.get(target.windowId));
    if (!win) throw this.a11yFailure(new A11yError('stale', 'No such window.'), '');
    const entry = cuaEntry(win, scan.apps, scan.front?.id === win.id);
    if (actor === 'agent') {
      this.refuseCuaTimon(entry);
      this.requireAllowed(entry.identity, access, 'The application of that element');
    }
    // Agents take turns in one window: the driver's id and the native one name it apart, both are held.
    await this.hold(state.lane, actor, [windowLock(win.id)]);
    const native = await this.cuaNativeWindow(win);
    const answer = await this.a11yAction(state.lane, actor, this.deps.platform as InputPlatform, { ...command, id, mark: undefined }, access, display,
      { ...native, identity: entry.identity }, command.mark === undefined ? undefined : state.marks);
    state.touched = win;
    return answer;
  }

  /**
   * Cua's picture of the selected window, whose pixels are the ones later clicks aim at.
   */
  private async cuaScreenshot(actor: ComputerActor, state: CuaState, display: DisplayInfo, command: Extract<ComputerCommand, { command: 'screenshot' }>, access: AppAccess): Promise<unknown> {
    // Numbers are the window's own: a capture with marks and no window names the one in front.
    const marked = command.marks !== undefined;
    if (actor === 'human' && command.windowId === undefined && !marked) { state.frame = null; state.marks = null; return LEGACY; }
    const scan = await this.cuaScan(state);
    if (command.windowId === undefined && !scan.front) { state.frame = null; state.marks = null; return LEGACY; }
    const win = this.cuaPick(scan, command.windowId);
    const entry = cuaEntry(win, scan.apps, scan.front?.id === win.id);
    if (actor === 'agent') {
      this.refuseCuaTimon(entry);
      this.requireDrivable(entry.identity, access, 'The application of that window');
    }
    await this.hold(state.lane, actor, [windowLock(win.id)]);
    await this.cuaPlace(state, win);
    const started = this.now();
    state.marks = null;
    const answer = await state.session.call('get_window_state', {
      pid: win.pid, window_id: win.windowId, include_accessibility_tree: false, max_dimension: command.maxWidth,
    }, 30_000);
    this.cuaLocked(answer.data);
    const shot = cuaCapture(answer);
    if (!shot) throw new ComputerCommandError('Computer use is unavailable: permission-screen.', 503, 'computer_unavailable');
    state.frame = { windowId: win.id, pid: win.pid, width: shot.width, height: shot.height, ...(win.bounds ? { bounds: win.bounds } : {}) };
    state.current = win.id;
    // Older Windows driver daemons can fall back to a desktop crop without marking it as such.
    // Keep the driver's frame for its input coordinates, but use Electron's window source for pixels.
    let picture = this.deps.platform === 'win32'
      ? await this.deps.captureIsolated?.({ width: shot.width, height: shot.height }, win.id, marked ? 'png' : undefined) : shot.data;
    if (!picture?.length) throw new ComputerCommandError('An isolated capture of that window is unavailable.', 503, 'computer_capture_isolation_unavailable');
    let mimeType = this.deps.platform === 'win32' ? (picture[0] === 0xff && picture[1] === 0xd8 ? 'image/jpeg' : 'image/png') : shot.mimeType;
    let marks: Record<string, unknown> = {};
    if (marked) {
      marks = { marks: [], marksUnavailable: true };
      const read = await this.cuaReadMarks(win, display, command.marks!);
      if (read) {
        const pixels = cuaMarkPixels(read.marks, read.bounds, shot);
        const drawn = pixels.length ? drawMarks(picture, pixels) : null;
        if (drawn) {
          picture = drawn;
          mimeType = 'image/png';
          state.readOwners.set(read.nativeId, win.pid);
          state.marks = { snapshot: { windowId: win.id, windowBounds: win.bounds ?? null, frame: { width: shot.width, height: shot.height }, marks: read.marks }, pid: win.pid, pixels };
          marks = {
            marks: read.marks.map(({ id, role, name }, i) => ({ id, role, name, ...pixels[i]! })),
            marksMs: this.now() - started,
          };
        }
      }
    }
    return {
      mimeType, data: picture.toString('base64'), ...this.thumbnailField(picture, shot.width), width: shot.width, height: shot.height,
      window: { id: win.id, title: win.title, app: win.app },
      ...marks,
    };
  }

  private async cuaReadMarks(win: CuaWindow, display: DisplayInfo, max: number): Promise<{ nativeId: string; bounds: WindowBounds; marks: ScreenMark[] } | null> {
    try {
      await this.requireA11y();
      const entry = await this.cuaNativeWindow(win);
      const bounds = await windowBounds(this.deps.platform as InputPlatform, this.exec, entry, display.scaleFactor, true);
      if (!bounds) return null;
      const raw = await this.a11y.tree({ windowId: entry.id, maxDepth: A11Y_DEFAULT_MAX_DEPTH, maxNodes: A11Y_MAX_NODES });
      this.keepBounds(entry.id, raw.nodes);
      return { nativeId: entry.id, bounds, marks: selectMarks(raw.nodes, { windowId: entry.id, area: bounds, max }) };
    } catch {
      // The isolated image is still usable when the native accessibility helper cannot annotate it.
      return null;
    }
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
    if (pointer && mark === undefined && !state.frame) return LEGACY;
    const scan = await this.cuaScan(state);
    const wanted = state.frame?.windowId ?? state.current;
    const win = wanted ? scan.wins.find((w) => w.id === wanted) : scan.front;
    if (!win) {
      state.frame = null;
      state.current = null;
      throw new ComputerCommandError(wanted ? 'That window is gone: list the windows and name another one.' : 'No window is in front.', 404, 'window_not_found');
    }
    if (state.lane.confirmation && state.frame && state.frame.pid !== win.pid) throw actionTargetChanged();
    const entry = cuaEntry(win, scan.apps, scan.front?.id === win.id);
    this.refuseCuaTimon(entry);
    const mode = this.requireDrivable(entry.identity, access, 'The application of that window');
    // Agents take turns in one window. Under X11 an application in the Foreground mode takes real events, which
    // land wherever the person's pointer and focus are: one agent at a time there, whatever the window.
    await this.hold(state.lane, actor, this.deps.platform === 'linux' && mode === 'foreground' ? [windowLock(win.id), SCREEN] : [windowLock(win.id)]);
    if (!state.lane.confirmation) await this.cuaPlace(state, win);
    const at = { pid: win.pid, window_id: win.windowId };
    let aimed: { x: number; y: number } | null = null;
    if (mark !== undefined) {
      const held = this.cuaMark(state, scan, mark);
      if (held.windowId !== win.id) throw new ComputerCommandError('The last annotated capture is of another window. Take a new screenshot with marks.', 409, 'mark_stale');
      aimed = { x: Math.round(held.pixel.x + held.pixel.w / 2), y: Math.round(held.pixel.y + held.pixel.h / 2) };
    }
    this.confirmTarget(state.lane, { engine: 'driver', app: entry.identity, window: { id: win.id, pid: win.pid, title: win.title },
      detail: { bounds: pointer ? win.bounds : undefined, aimed } }, [state.frame, mark === undefined ? null : state.marks]);
    let drawn: InputAction | null = null;
    const frame = state.frame;
    // The window may have moved since the capture, including onto a virtual display.
    const bounds = win.bounds ?? frame?.bounds;
    const absolute = (x: number, y: number): ScreenPoint | null => {
      if (!bounds || !frame || frame.width <= 0 || frame.height <= 0 || bounds.width <= 0 || bounds.height <= 0) return null;
      return { x: bounds.x + (x * bounds.width) / frame.width, y: bounds.y + (y * bounds.height) / frame.height };
    };
    // Only Timon's ghost pointer is relative to the display origin.
    const screen = (x: number, y: number): { x: number; y: number } => {
      const point = absolute(x, y);
      return point ? { x: point.x - (display.originX ?? 0), y: point.y - (display.originY ?? 0) } : { x, y };
    };
    // The agent's cursor glides to the target first, as an overlay: the person's pointer stays where it is.
    // A click or a double click glides the cursor by itself before it lands (measured on Cua Driver 0.73.7),
    // so an explicit move first would play the animation twice.
    const aim = command.command === 'click' || command.command === 'double_click' ? null : aimed ?? cuaAim(command);
    if (aim && state.cursor && (command.command === 'move' || !state.lane.confirmation)) {
      // Cua 0.73.7 on Windows draws directly at screen coordinates even with a window target.
      // macOS and Linux map the capture pixels themselves. The gestures below always use pixels.
      const point = this.deps.platform === 'win32' ? absolute(aim.x, aim.y) : aim;
      if (point) await state.cursor.moveTo({ pid: win.pid, windowId: win.windowId, ...point });
    }
    switch (command.command) {
      case 'move': drawn = { kind: 'move', ...screen(aimed?.x ?? command.x ?? 0, aimed?.y ?? command.y ?? 0) }; break;
      case 'click': {
        const x = aimed?.x ?? command.x ?? 0; const y = aimed?.y ?? command.y ?? 0;
        await state.session.call('click', { ...at, x, y, button: command.button });
        drawn = { kind: 'click', ...screen(x, y), button: command.button, count: 1 };
        break;
      }
      case 'double_click': {
        const x = aimed?.x ?? command.x ?? 0; const y = aimed?.y ?? command.y ?? 0;
        await state.session.call('double_click', { ...at, x, y });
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
      this.drawVirtual(state.lane, drawn);
      if (drawn.kind === 'click') this.pointer(state.lane, { t: 'click', x: drawn.x, y: drawn.y, n: drawn.count, virtual: true });
    }
    // A move changes nothing on the screen: only the other gestures leave a picture worth keeping.
    if (command.command !== 'move') state.touched = win;
    return {};
  }
}
