/** Commands of the computer-native service: validation of what the daemon sends, and the shared error type. */

import { A11Y_ACTIONS, A11Y_DEFAULT_MAX_DEPTH, A11Y_DEFAULT_MAX_NODES, A11Y_MAX_DEPTH, A11Y_MAX_NODES, A11Y_MAX_QUERY, A11Y_MAX_VALUE, parseElementId, type A11yAction } from './computer-use-a11y.js';
import { MARKS_DEFAULT_MAX, MARKS_MAX } from './computer-use-marks.js';
import { parseCursorSettingsPatch, type AgentCursorSettings } from './computer-use-cua-cursor.js';

export const COMPUTER_MAX_TEXT = 2000;
export const COMPUTER_MAX_WAIT_MS = 10_000;
/** `wait_for`: the longest wait, and the one used when the caller names none. */
export const COMPUTER_WAIT_FOR_MAX_MS = 15_000;
export const COMPUTER_WAIT_FOR_DEFAULT_MS = 10_000;
export const COMPUTER_WAIT_FOR_DEFAULT_QUIET_MS = 300;
export const COMPUTER_WAIT_FOR_MAX_QUIET_MS = 5_000;
/** The longest `open_app` argument: a name, a bundle identifier or the path of an .app. */
export const COMPUTER_MAX_APP = 1024;
/**
 * 1024 px: the cost of an image to the model grows with its pixels, and 1024 is a whole number of
 * the 512 px tiles some models bill by. Wide enough to read ordinary text; an agent asks for more when needed.
 */
export const COMPUTER_DEFAULT_MAX_WIDTH = 1024;
/** The `windowId` of a screenshot that means the window in front, whichever it is. */
export const FRONT_WINDOW = 'front';
const WINDOW_ID = /^[A-Za-z0-9:_.-]{1,64}$/;

export type ComputerActor = 'agent' | 'human';
export type ComputerUnavailableReason =
  'wayland' | 'no-input-tool' | 'permission-accessibility' | 'permission-screen' | 'no-desktop';
/** The macOS grants a person can reset: the Accessibility list and the Screen Recording list. */
export type PermissionKind = 'accessibility' | 'screen';
export type MouseButton = 'left' | 'right' | 'middle';

/**
 * The application a refusal is about, so the daemon can offer the person to allow it from the
 * conversation. `needs`: the mode the refused command required, `any` when reading through
 * accessibility would have been enough. Never sent for an excluded application nor for Timon itself.
 */
export type RefusedApp = { name?: string; bundle?: string; exe?: string; needs: 'foreground' | 'any' };

export class ComputerCommandError extends Error {
  constructor(message: string, readonly statusCode = 400, readonly code = 'invalid_command', readonly app?: RefusedApp) {
    super(message);
  }
}

/** What `wait_for` waits for; see `parseComputerCommand` for the arguments each one takes. */
export type WaitForCondition =
  | { kind: 'window'; match: string; gone: boolean }
  | { kind: 'foreground'; app: string }
  | { kind: 'element'; query: string; windowId?: string }
  | { kind: 'stable'; quietMs: number; windowId?: string };

/**
 * Where a pointer action aims: a point in the pixels of the last capture, or the number of a mark of the
 * last annotated capture (`computer-use-marks.ts`), clicked at its centre.
 */
export type Aim = { x: number; y: number; mark?: undefined } | { mark: number; x?: undefined; y?: undefined };

export type ComputerCommand =
  | { command: 'status' }
  /** `marks`: the cap on numbered elements when the capture is annotated; absent, it is not. */
  | { command: 'screenshot'; maxWidth: number; windowId?: string; marks?: number }
  | { command: 'cursor_position' }
  | ({ command: 'move' } & Aim)
  | ({ command: 'click'; button: MouseButton } & Aim)
  | ({ command: 'double_click' } & Aim)
  | { command: 'drag'; fromX: number; fromY: number; toX: number; toY: number }
  | { command: 'type'; text: string }
  | { command: 'key'; keys: string }
  | ({ command: 'scroll'; deltaX: number; deltaY: number } & Aim)
  | { command: 'list_windows' }
  | { command: 'focus_window'; id: string }
  | { command: 'open_app'; app: string }
  | { command: 'wait_for'; condition: WaitForCondition; timeoutMs: number }
  | { command: 'a11y_tree'; windowId?: string; maxDepth: number; maxNodes: number; query?: string }
  | ({ command: 'a11y_action'; action: A11yAction; value?: string } & ({ id: string; mark?: undefined } | { mark: number; id?: undefined }))
  | { command: 'a11y_probe_app'; windowId: string }
  | { command: 'wait'; ms: number }
  | { command: 'stop' }
  | { command: 'resume' }
  | { command: 'request_permissions' }
  | { command: 'reset_permission'; kind: PermissionKind }
  | { command: 'repair_permissions' }
  | { command: 'cua_install' }
  | { command: 'cua_update' }
  | { command: 'cua_grant' }
  | { command: 'cursor_settings'; patch: Partial<AgentCursorSettings> }
  | { command: 'restart_app' }
  /**
   * Minimises Timon's own windows so an agent can work in the window they hid. The daemon sends it only
   * after a signed-in person approved it on a card, for that call: the desktop cannot tell, so it never
   * relaxes the refusal of input on a Timon window either.
   */
  | { command: 'minimize_timon' }
  /** Puts back the windows `minimize_timon` minimised: the end of the agent's turn, or a person. */
  | { command: 'restore_timon' };

const NAMES = new Set(['status', 'screenshot', 'cursor_position', 'move', 'click', 'double_click', 'drag',
  'type', 'key', 'scroll', 'list_windows', 'focus_window', 'open_app', 'wait_for', 'a11y_tree', 'a11y_action', 'a11y_probe_app', 'wait', 'stop', 'resume', 'request_permissions', 'reset_permission', 'repair_permissions', 'cua_install', 'cua_update', 'cua_grant', 'cursor_settings', 'restart_app',
  'minimize_timon', 'restore_timon']);

export type ComputerRequest = ComputerCommand
  | { command: 'prepare_action'; action: ComputerCommand }
  | { command: 'confirmed_action'; action: ComputerCommand; approval: string };

// Separate IPC verbs keep an older desktop from treating an approved action as unguarded input.
const CONFIRMABLE = new Set(['move', 'click', 'double_click', 'drag', 'scroll', 'type', 'key', 'a11y_action', 'focus_window', 'open_app']);
export function parseComputerRequest(name: unknown, rawArgs: unknown): ComputerRequest {
  if (name !== 'prepare_action' && name !== 'confirmed_action') return parseComputerCommand(name, rawArgs);
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) throw new ComputerCommandError('Invalid confirmation arguments.');
  const { command, args, approval } = rawArgs as Record<string, unknown>;
  if (typeof command !== 'string' || !CONFIRMABLE.has(command)) throw new ComputerCommandError('This command cannot be confirmed.');
  const action = parseComputerCommand(command, args);
  if (name === 'prepare_action') return { command: name, action };
  if (typeof approval !== 'string' || !/^[a-f0-9-]{36}$/.test(approval)) throw new ComputerCommandError('Invalid action approval.');
  return { command: name, action, approval };
}

function coordinate(args: Record<string, unknown>, name: string): number {
  const value = args[name];
  // Bounded: a coordinate far outside any screen is a bug upstream, never an intent.
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -100_000 || value > 100_000) {
    throw new ComputerCommandError(`"${name}" must be a finite number.`);
  }
  return value;
}

/** A mark's number: a positive integer of the last annotated capture. */
function markNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MARKS_MAX) {
    throw new ComputerCommandError(`"mark" must be the number of a mark of the last annotated capture (1 to ${MARKS_MAX}).`);
  }
  return value;
}

/** `x` and `y`, or `mark` instead: never both. */
function aim(args: Record<string, unknown>): Aim {
  if (args.mark === undefined) return { x: coordinate(args, 'x'), y: coordinate(args, 'y') };
  if (args.x !== undefined || args.y !== undefined) throw new ComputerCommandError('Give either "mark" or "x" and "y", not both.');
  return { mark: markNumber(args.mark) };
}

function optionalDelta(args: Record<string, unknown>, name: string): number {
  if (args[name] === undefined) return 0;
  const value = coordinate(args, name);
  return Math.max(-10_000, Math.min(10_000, value));
}

/**
 * How an application is driven: `foreground` (the screen, the real pointer and keyboard), `virtual`
 * ("Foreground, free pointer": its own window's capture, events posted to its process, the person keeps
 * their pointer and keyboard) or `background` (accessibility only).
 */
export type ComputerUseMode = 'foreground' | 'virtual' | 'background';

export const COMPUTER_USE_MODES: readonly ComputerUseMode[] = ['foreground', 'virtual', 'background'];

export function isComputerUseMode(value: unknown): value is ComputerUseMode {
  return value === 'foreground' || value === 'virtual' || value === 'background';
}

/** How much a mode lets an agent take from the person: background < virtual < foreground. */
export function computerUseModeRank(mode: ComputerUseMode): number {
  return mode === 'background' ? 0 : mode === 'virtual' ? 1 : 2;
}

/** The stricter of two modes: what two lists naming the same application both allow. */
export function stricterComputerUseMode(a: ComputerUseMode, b: ComputerUseMode): ComputerUseMode {
  return computerUseModeRank(a) <= computerUseModeRank(b) ? a : b;
}

/** An allowed application with the mode it is driven in. */
export interface AllowedApp { app: string; mode: ComputerUseMode }

/**
 * The applications an agent may act in, as the daemon sends them with each agent command: `{ app, mode }`
 * objects. A bare string is accepted and takes `fallback` (the agent's default mode).
 */
export function parseAllowedApps(value: unknown, fallback: ComputerUseMode = 'foreground'): AllowedApp[] {
  if (value === undefined || value === null) return [];
  const bad = () => new ComputerCommandError('"allowedApps" must be an array of at most 100 short names or { app, mode } objects.');
  if (!Array.isArray(value) || value.length > 100) throw bad();
  return value.map((entry): AllowedApp => {
    if (typeof entry === 'string' && entry.length <= 200) return { app: entry, mode: fallback };
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const { app, mode } = entry as { app?: unknown; mode?: unknown };
      if (typeof app === 'string' && app.length <= 200 && isComputerUseMode(mode)) return { app, mode };
    }
    throw bad();
  });
}

export const COMPUTER_EXCLUDED_APPS_MAX = 200;

/** "All applications": every application but `excluded`, the unlisted ones in `mode`. */
export interface AllAppsScope { mode: ComputerUseMode; excluded: string[] }

/**
 * "All applications" as the daemon sends it with an agent command: `allApps: true` with the list of
 * excluded names. Absent or false is off. On without a list is refused: the exclusions are what makes
 * the switch safe, so the desktop never assumes there are none.
 */
export function parseAllAppsScope(allApps: unknown, excludedApps: unknown, mode: ComputerUseMode): AllAppsScope | null {
  if (allApps === undefined || allApps === null || allApps === false) return null;
  if (allApps !== true) throw new ComputerCommandError('"allApps" must be a boolean.');
  const bad = () => new ComputerCommandError(`"excludedApps" must be an array of at most ${COMPUTER_EXCLUDED_APPS_MAX} short names when "allApps" is on.`);
  if (!Array.isArray(excludedApps) || excludedApps.length > COMPUTER_EXCLUDED_APPS_MAX) throw bad();
  if (excludedApps.some((entry) => typeof entry !== 'string' || entry.length > 200)) throw bad();
  return { mode, excluded: excludedApps as string[] };
}

/** The agent's default mode as the daemon sends it with each agent command; absent means the foreground. */
export function parseComputerMode(value: unknown): ComputerUseMode {
  if (value === undefined || value === null) return 'foreground';
  if (isComputerUseMode(value)) return value;
  throw new ComputerCommandError('"mode" must be "foreground", "virtual" or "background".');
}

export function parseComputerActor(value: unknown): ComputerActor {
  if (value === 'agent' || value === 'human') return value;
  throw new ComputerCommandError('"actor" must be "agent" or "human".');
}

export function parseComputerCommand(name: unknown, rawArgs: unknown): ComputerCommand {
  if (typeof name !== 'string' || !NAMES.has(name)) throw new ComputerCommandError('Unknown computer command.', 404, 'unknown_command');
  if (rawArgs !== undefined && (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs))) {
    throw new ComputerCommandError('"args" must be an object.');
  }
  const args = (rawArgs ?? {}) as Record<string, unknown>;
  switch (name) {
    case 'screenshot': {
      let maxWidth = COMPUTER_DEFAULT_MAX_WIDTH;
      if (args.maxWidth !== undefined) {
        maxWidth = coordinate(args, 'maxWidth');
        if (!Number.isInteger(maxWidth) || maxWidth < 64 || maxWidth > 8192) throw new ComputerCommandError('"maxWidth" must be an integer between 64 and 8192.');
      }
      if (args.marks !== undefined && typeof args.marks !== 'boolean') throw new ComputerCommandError('"marks" must be a boolean.');
      let marks: { marks?: number } = {};
      if (args.marks === true) {
        const cap = args.maxMarks === undefined ? MARKS_DEFAULT_MAX : args.maxMarks;
        if (typeof cap !== 'number' || !Number.isInteger(cap) || cap < 1 || cap > MARKS_MAX) throw new ComputerCommandError(`"maxMarks" must be an integer between 1 and ${MARKS_MAX}.`);
        marks = { marks: cap };
      } else if (args.maxMarks !== undefined) throw new ComputerCommandError('"maxMarks" goes with "marks": true.');
      if (args.windowId === undefined) return { command: 'screenshot', maxWidth, ...marks };
      // A window id from list_windows, or "front" for the window in front: only that rectangle is captured.
      if (typeof args.windowId !== 'string' || !WINDOW_ID.test(args.windowId)) throw new ComputerCommandError(`"windowId" must be a window id returned by list_windows, or "${FRONT_WINDOW}".`);
      return { command: 'screenshot', maxWidth, windowId: args.windowId, ...marks };
    }
    case 'move': return { command: 'move', ...aim(args) };
    case 'click': {
      const button = args.button ?? 'left';
      if (button !== 'left' && button !== 'right' && button !== 'middle') throw new ComputerCommandError('"button" must be left, right or middle.');
      return { command: 'click', ...aim(args), button };
    }
    case 'double_click': return { command: 'double_click', ...aim(args) };
    case 'drag':
      return { command: 'drag', fromX: coordinate(args, 'fromX'), fromY: coordinate(args, 'fromY'), toX: coordinate(args, 'toX'), toY: coordinate(args, 'toY') };
    case 'type': {
      if (typeof args.text !== 'string' || args.text.length === 0 || args.text.length > COMPUTER_MAX_TEXT) {
        throw new ComputerCommandError(`"text" must be a string of 1 to ${COMPUTER_MAX_TEXT} characters.`);
      }
      return { command: 'type', text: args.text };
    }
    case 'key': {
      if (typeof args.keys !== 'string' || args.keys.length === 0 || args.keys.length > 100) throw new ComputerCommandError('"keys" must be a short string such as "cmd+c".');
      return { command: 'key', keys: args.keys };
    }
    case 'scroll':
      return { command: 'scroll', ...aim(args), deltaX: optionalDelta(args, 'deltaX'), deltaY: optionalDelta(args, 'deltaY') };
    case 'focus_window': {
      // An opaque id from list_windows (a window number, `pid:index`).
      if (typeof args.id !== 'string' || !/^[A-Za-z0-9:_.-]{1,64}$/.test(args.id)) throw new ComputerCommandError('"id" must be a window id returned by list_windows.');
      return { command: 'focus_window', id: args.id };
    }
    case 'open_app': {
      const app = typeof args.app === 'string' ? args.app.trim() : '';
      // A name, a bundle id or an absolute path: never a relative one, which the desktop's own folder would resolve.
      if (!app || app.length > COMPUTER_MAX_APP || [...app].some((c) => c.charCodeAt(0) < 0x20) || (app.includes('/') && !app.startsWith('/') && !app.startsWith('~/'))) {
        throw new ComputerCommandError(`"app" must be an application name, a bundle identifier or the absolute path of an .app, of 1 to ${COMPUTER_MAX_APP} characters.`);
      }
      return { command: 'open_app', app };
    }
    case 'wait_for': {
      const timeoutMs = args.timeoutMs === undefined ? COMPUTER_WAIT_FOR_DEFAULT_MS : coordinate(args, 'timeoutMs');
      if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > COMPUTER_WAIT_FOR_MAX_MS) throw new ComputerCommandError(`"timeoutMs" must be an integer between 0 and ${COMPUTER_WAIT_FOR_MAX_MS}.`);
      const text = (name: string, max: number): string => {
        const value = typeof args[name] === 'string' ? args[name].trim() : '';
        if (!value || value.length > max || [...value].some((c) => c.charCodeAt(0) < 0x20)) throw new ComputerCommandError(`"${name}" must be a text of 1 to ${max} characters.`);
        return value;
      };
      const windowId = (): { windowId?: string } => {
        if (args.windowId === undefined) return {};
        if (typeof args.windowId !== 'string' || !WINDOW_ID.test(args.windowId)) throw new ComputerCommandError('"windowId" must be a window id returned by list_windows.');
        return { windowId: args.windowId };
      };
      switch (args.condition) {
        case 'window': {
          if (args.gone !== undefined && typeof args.gone !== 'boolean') throw new ComputerCommandError('"gone" must be a boolean.');
          return { command: 'wait_for', timeoutMs, condition: { kind: 'window', match: text('match', 200), gone: args.gone === true } };
        }
        case 'foreground': return { command: 'wait_for', timeoutMs, condition: { kind: 'foreground', app: text('app', COMPUTER_MAX_APP) } };
        case 'element': return { command: 'wait_for', timeoutMs, condition: { kind: 'element', query: text('query', A11Y_MAX_QUERY), ...windowId() } };
        case 'stable': {
          const quietMs = args.quietMs === undefined ? COMPUTER_WAIT_FOR_DEFAULT_QUIET_MS : coordinate(args, 'quietMs');
          if (!Number.isInteger(quietMs) || quietMs < 50 || quietMs > COMPUTER_WAIT_FOR_MAX_QUIET_MS) throw new ComputerCommandError(`"quietMs" must be an integer between 50 and ${COMPUTER_WAIT_FOR_MAX_QUIET_MS}.`);
          return { command: 'wait_for', timeoutMs, condition: { kind: 'stable', quietMs, ...windowId() } };
        }
        default: throw new ComputerCommandError('"condition" must be window, foreground, element or stable.');
      }
    }
    case 'a11y_tree': {
      const bounded = (name: string, fallback: number, max: number): number => {
        if (args[name] === undefined) return fallback;
        const value = args[name];
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) throw new ComputerCommandError(`"${name}" must be an integer between 1 and ${max}.`);
        return value;
      };
      const out: Extract<ComputerCommand, { command: 'a11y_tree' }> = {
        command: 'a11y_tree', maxDepth: bounded('maxDepth', A11Y_DEFAULT_MAX_DEPTH, A11Y_MAX_DEPTH), maxNodes: bounded('maxNodes', A11Y_DEFAULT_MAX_NODES, A11Y_MAX_NODES),
      };
      if (args.windowId !== undefined) {
        if (typeof args.windowId !== 'string' || !/^[A-Za-z0-9:_.-]{1,64}$/.test(args.windowId)) throw new ComputerCommandError('"windowId" must be a window id returned by list_windows.');
        out.windowId = args.windowId;
      }
      if (args.query !== undefined) {
        if (typeof args.query !== 'string' || args.query.length > A11Y_MAX_QUERY) throw new ComputerCommandError(`"query" must be a string of at most ${A11Y_MAX_QUERY} characters.`);
        if (args.query.trim()) out.query = args.query;
      }
      return out;
    }
    case 'a11y_probe_app': {
      if (typeof args.windowId !== 'string' || !/^[A-Za-z0-9:_.-]{1,64}$/.test(args.windowId)) throw new ComputerCommandError('"windowId" must be a window id returned by list_windows.');
      return { command: 'a11y_probe_app', windowId: args.windowId };
    }
    case 'a11y_action': {
      // An element id of a11y_tree, or the number of a mark of the last annotated capture: one of the two.
      let target: { id: string } | { mark: number };
      if (args.mark !== undefined) {
        if (args.id !== undefined) throw new ComputerCommandError('Give either "id" or "mark", not both.');
        target = { mark: markNumber(args.mark) };
      } else {
        if (typeof args.id !== 'string' || !parseElementId(args.id)) throw new ComputerCommandError('"id" must be an element id returned by a11y_tree.');
        target = { id: args.id };
      }
      if (typeof args.action !== 'string' || !(A11Y_ACTIONS as readonly string[]).includes(args.action)) throw new ComputerCommandError(`"action" must be one of ${A11Y_ACTIONS.join(', ')}.`);
      const action = args.action as A11yAction;
      if (action !== 'set_value') {
        if (args.value !== undefined) throw new ComputerCommandError('"value" is only for set_value.');
        return { command: 'a11y_action', ...target, action };
      }
      if (typeof args.value !== 'string' || args.value.length > A11Y_MAX_VALUE) throw new ComputerCommandError(`set_value needs a "value" string of at most ${A11Y_MAX_VALUE} characters.`);
      return { command: 'a11y_action', ...target, action, value: args.value };
    }
    case 'reset_permission': {
      // A fixed choice: the kind picks the privacy service, nothing the caller sends reaches a command line.
      if (args.kind !== 'accessibility' && args.kind !== 'screen') throw new ComputerCommandError('"kind" must be "accessibility" or "screen".');
      return { command: 'reset_permission', kind: args.kind };
    }
    case 'cursor_settings': {
      // Empty arguments read the settings; any other key is a change, validated here before it reaches a file.
      const parsed = parseCursorSettingsPatch(args);
      if ('error' in parsed) throw new ComputerCommandError(parsed.error);
      return { command: 'cursor_settings', patch: parsed.patch };
    }
    case 'wait': {
      const ms = coordinate(args, 'ms');
      if (ms < 0 || ms > COMPUTER_MAX_WAIT_MS) throw new ComputerCommandError(`"ms" must be between 0 and ${COMPUTER_MAX_WAIT_MS}.`);
      return { command: 'wait', ms };
    }
    default: return { command: name } as ComputerCommand;
  }
}
