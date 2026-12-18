import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { TIMON_HOME } from './paths.js';
import { apiError, type ApiErrorBody } from './api-error.js';
import type { ComputerUseMode } from './computer-use-mode.js';

/**
 * A refusal the computer-use routes answer with. A bare string is text with no
 * code of its own (the desktop's answer) and travels as the `detail` of
 * `computer_command_failed`.
 */
export class NativeComputerError extends Error {
  readonly body: ApiErrorBody;
  constructor(cause: string | ApiErrorBody, readonly status = 400, readonly refusedApp?: RefusedApp) {
    const body = typeof cause === 'string' ? apiError('computer_command_failed', cause, { detail: cause }) : cause;
    super(body.error);
    this.body = body;
  }
}

/**
 * The application a `computer_app_not_allowed`, `computer_background_only` or `computer_virtual_input_unsupported` refusal is about, as the
 * desktop read it: what the daemon offers the person to allow from the conversation. Kept off the
 * body the agent reads. `needs`: the mode the refused command required (`any`: accessibility reads).
 */
export type RefusedApp = { name: string; bundle: string | null; exe: string | null; needs: 'foreground' | 'any' };

const appText = (value: unknown): string | null => (
  typeof value === 'string' && value.trim() && value.length <= 300 && ![...value].some((c) => c.charCodeAt(0) < 0x20) ? value.trim() : null
);

/** The desktop's `app` field, checked: a name to show is required, everything else is optional. */
export function parseRefusedApp(value: unknown): RefusedApp | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const bundle = appText(raw.bundle);
  const exe = appText(raw.exe);
  const name = appText(raw.name) ?? exe ?? bundle;
  if (!name) return undefined;
  return { name, bundle, exe, needs: raw.needs === 'foreground' ? 'foreground' : 'any' };
}

/** The body a computer route answers an unexpected failure with. */
export function computerErrorBody(error: unknown): ApiErrorBody {
  if (error instanceof NativeComputerError) return error.body;
  const message = (error as Error).message;
  return apiError('computer_command_failed', message, { detail: message });
}

/** What both "the desktop is not there" refusals start with: `isDesktopMissing` reads it back. */
const NO_DESKTOP = 'Computer use is unavailable: the Timon desktop app must be running on the host machine.';

/** True for the refusal of a command that found no desktop app at all (not one that found it not ready). */
export function isDesktopMissing(error: unknown): boolean {
  return error instanceof NativeComputerError && error.body.code === 'computer_unavailable' && error.body.error.startsWith(NO_DESKTOP);
}

export type ComputerProvider = { version: 1; origin: string; token: string; pid: number };
export type ComputerActor = 'agent' | 'human';

/**
 * This credential is local IPC, never returned through a browser-facing API.
 * A missing registration (undefined) is normal on a server. An unreadable or invalid one (null) is a failure.
 */
export function readComputerProvider(home = TIMON_HOME): ComputerProvider | null | undefined {
  try {
    const path = join(home, 'computer-native', 'provider.json');
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!stat.isFile() || stat.size > 4096) return null;
    const value = JSON.parse(readFileSync(path, 'utf8')) as ComputerProvider;
    const url = new URL(value.origin);
    if (value.version !== 1 || url.protocol !== 'http:' || url.hostname !== '127.0.0.1'
      || !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash
      || typeof value.token !== 'string' || value.token.length < 32 || value.token.length > 256
      || !Number.isInteger(value.pid) || value.pid <= 0) return null;
    return { ...value, origin: url.origin };
  } catch { return null; }
}

const MAC_PRIVACY = 'System Settings › Privacy & Security';

/**
 * What an agent should ask the user for, by reason. Text for the agent only: it names a setting
 * or a package, never a path, a window title or anything typed.
 */
const UNAVAILABLE_HINTS: Readonly<Record<string, string>> = {
  'permission-screen': `Ask the user to allow Timon under ${MAC_PRIVACY} › Screen Recording, then to restart Timon.`,
  'permission-accessibility': `Ask the user to allow Timon under ${MAC_PRIVACY} › Accessibility.`,
  'no-input-tool': 'Ask the user to install xdotool (sudo apt install xdotool, sudo dnf install xdotool or sudo pacman -S xdotool).',
  'wayland': 'Ask the user to log in to an X11 session: computer use does not work under Wayland.',
  'no-desktop': 'Ask the user to open Timon on a machine with a desktop session: the Timon desktop app must be running.',
};

const A11Y_HINT = 'Ask the user to open the Computer use setup card in this agent\'s settings: the accessibility line says what is missing '
  + '(on macOS the Accessibility grant, on Linux accessibility turned on in the desktop session).';

/** The instruction for an agent whose action was refused because the machine is not ready. */
export function computerUnavailableHint(reason: string | null): string {
  return (reason && Object.hasOwn(UNAVAILABLE_HINTS, reason) ? UNAVAILABLE_HINTS[reason] : undefined)
    ?? 'Ask the user to open the Computer use setup card in this agent\'s settings.';
}

/** The three answers of the question an agent asks when Timon is in front (the maintainer's wording, 16/12/2026). */
export const TIMON_PAGE_OPTIONS = ['Keep control, work in another window', 'Minimise Timon and take over', 'Cancel'] as const;

/**
 * What an agent reads when a window showing Timon is in front of the one it needs. With a person watching, it
 * asks them (keep control, minimise Timon, cancel) and never decides or minimises alone; minimising goes through
 * `computer_minimize_timon`, whose card the person approves. With nobody watching, there is nobody to ask.
 * `machine`: a shared computer, where Timon cannot be minimised from this daemon.
 */
export function timonPageMessage(situation: { watched: boolean; machine?: string }): string {
  const where = situation.machine ? `The window in front on ${situation.machine}` : 'The window in front';
  const rule = `${where} shows a Timon page: an agent may never click, type or act in Timon, where only the user approves a card or a permission.`;
  const elsewhere = 'by its windowId (computer_a11y_tree, computer_a11y_action, a screenshot with that windowId), without bringing it to the front';
  if (!situation.watched) {
    return `${rule} Nobody is watching this conversation, so do not ask and never try to minimise Timon: work in another window ${elsewhere}, `
      + 'or give up this step and report that Timon was in front.';
  }
  const [keep, minimise, cancel] = TIMON_PAGE_OPTIONS;
  const question = 'Ask the user now with the question tool, one question with three options, for example: '
    + '"Timon is in front of the window I need. Do you keep control while I work in another window without touching yours, or may I minimise Timon and take over?" '
    + `Options: "${keep}", "${minimise}", "${cancel}". Do not decide alone, and never minimise Timon yourself.`;
  const then = situation.machine
    ? ` Timon cannot be minimised on ${situation.machine} from here: if they choose to, the person at ${situation.machine} moves it out of the way, then you try again.`
    : ` If they choose "${minimise}", call computer_minimize_timon: it shows them an approval card for 30 seconds and minimises Timon only once they approve it; then try again. Timon comes back when your turn ends.`;
  return `${rule} ${question} If they keep control, work in another window ${elsewhere}, never in Timon.${then} If they cancel, stop this step and say so.`;
}

/** The desktop answers with a code (`computer_stopped`) or with prose; both end as a coded refusal. */
function desktopRefusal(body: { error?: unknown; code?: unknown; app?: unknown }, status: number, secrets: readonly string[]): NativeComputerError {
  const message = typeof body.error === 'string' ? body.error : undefined;
  const code = typeof body.code === 'string' ? body.code : '';
  if (code === 'computer_stopped') {
    return new NativeComputerError(apiError('computer_stopped', 'Computer use was stopped by the user. They must resume it first.'), 409);
  }
  if (code === 'computer_screen_locked') {
    // Never a hint to unlock: the person does it, and an agent typing a password would be the worst outcome.
    return new NativeComputerError(apiError('computer_screen_locked', 'The screen is locked, asleep or taken by another user\'s session, so this action was refused. '
      + 'Stop now and tell the user: they must unlock it themselves. Never try to unlock it, wake it with the keyboard or type a password; wait until the user says it is ready.'), 409);
  }
  if (code === 'computer_capture_isolation_unavailable') {
    return new NativeComputerError(apiError('computer_capture_isolation_unavailable', 'An isolated capture of that window is unavailable.'), 503);
  }
  if (code === 'computer_capture_target_changed') {
    return new NativeComputerError(apiError('computer_capture_target_changed', 'The captured window is no longer under that point. Bring it to the front and take a new screenshot.'), 409);
  }
  if (code === 'computer_action_target_changed') {
    return new NativeComputerError(apiError('computer_action_target_changed', 'The target of the confirmed action changed or the approval expired. Inspect the window and request a new confirmation.'), 409);
  }
  if (code === 'computer_unavailable') {
    // The reason is the only thing read from the desktop's text: a closed list, never echoed as is.
    const reason = (message ? /unavailable: ([a-z-]+)/.exec(message)?.[1] : undefined) ?? null;
    return new NativeComputerError(apiError('computer_unavailable', `Computer use is unavailable on this machine. ${computerUnavailableHint(reason)}`), 503);
  }
  if (code === 'computer_app_not_allowed') {
    // The desktop's text names the foreground application so the agent understands what to ask for.
    const found = message ?? 'The foreground application is not in the agent\'s allowed list.';
    return new NativeComputerError(apiError('computer_app_not_allowed', `${found} Ask the user to add the application to the allowed applications in this agent's settings, or to bring an allowed one to the front.`, { detail: found }), 403, parseRefusedApp(body.app));
  }
  if (code === 'computer_app_excluded') {
    // "All applications" is on, but the user excluded this one: asking to add it to the list changes nothing.
    const found = message ?? 'The foreground application is excluded for this agent.';
    return new NativeComputerError(apiError('computer_app_excluded', `${found} Do not work around it: bring another application to the front, or ask the user to do this step themselves.`, { detail: found }), 403);
  }
  if (code === 'computer_timon_page' && message?.startsWith('Timon itself')) {
    // open_app on Timon: no window is in front to blame, the application asked for is the refusal.
    return new NativeComputerError(apiError('computer_timon_page', 'Timon itself cannot be opened by an agent: only the user acts in Timon, where cards and permissions are approved. '
      + 'Do not work around it: ask the user to do this step themselves.'), 403);
  }
  if (code === 'computer_timon_page') {
    // Approving a card or a permission is the user's alone, and an injected click would carry their session.
    // The route words it again for a mission nobody watches, or a shared computer (`timonPageMessage`).
    return new NativeComputerError(apiError('computer_timon_page', timonPageMessage({ watched: true })), 403);
  }
  if (code === 'computer_timon_minimize_unavailable') {
    return new NativeComputerError(apiError('computer_timon_minimize_unavailable', 'Timon cannot be minimised on this computer: ask the user to move it out of the way themselves, then try again.'), 501);
  }
  if (code === 'computer_background_only') {
    return new NativeComputerError(apiError('computer_background_only', 'This agent works in the background: use a11y_tree and a11y_action. Screenshots, the mouse, the keyboard and focusing a window are refused, so the user keeps their screen.'), 403, parseRefusedApp(body.app));
  }
  if (code === 'computer_virtual_input_unsupported') {
    // The application is set to "Foreground, free pointer" and cannot take events that way here: nothing was done,
    // and the real pointer was not used instead. The person may switch it to Foreground (a card offers it).
    const found = message ?? 'This application cannot be driven with a free pointer on this computer.';
    return new NativeComputerError(apiError('computer_virtual_input_unsupported', `${found} Do not work around it with another tool: wait for the user's answer.`, { detail: found }), 422, parseRefusedApp(body.app));
  }
  if (code === 'computer_virtual_only') {
    return new NativeComputerError(apiError('computer_virtual_only', 'This application is allowed with a free pointer only: the user keeps the real pointer and keyboard. '
      + 'Name its window with focus_window (it is not brought forward), or take a screenshot with its windowId, then act there.'), 403);
  }
  if (code === 'a11y_element_stale') {
    return new NativeComputerError(apiError('a11y_element_stale', 'That element no longer exists: the window changed. Call computer_a11y_tree again and use the new ids.'), 409);
  }
  if (code === 'mark_stale') {
    // A number only holds until the next capture, and while its window stays put: the fix is a new annotated capture.
    return new NativeComputerError(apiError('computer_mark_stale', 'That mark number no longer holds: it only lasts until the next capture, and while its window stays where it was. '
      + 'Take a new screenshot with marks: true and use its numbers, or click by coordinates.'), 409);
  }
  if (code === 'a11y_action_unsupported') {
    // The desktop's text lists the actions the element does accept: the agent picks one of them.
    const found = message ?? 'That element cannot do this.';
    return new NativeComputerError(apiError('a11y_action_unsupported', found, { detail: found }), 422);
  }
  if (code === 'a11y_tree_too_large') {
    return new NativeComputerError(apiError('a11y_tree_too_large', 'This window\'s accessibility tree is too large to read in time. Call computer_a11y_tree again with a query '
      + '(part of the element\'s name, or its role such as "button"), with the windowId of a smaller window, or with a lower maxDepth.'), 504);
  }
  if (code === 'a11y_unavailable') {
    return new NativeComputerError(apiError('a11y_unavailable', `The accessibility tree is not available on this machine. ${A11Y_HINT} Work from screenshots meanwhile.`), 503);
  }
  if (code === 'app_not_found') {
    // The desktop's text quotes what the agent asked for: nothing it did not send.
    const found = message ?? 'No application matches this name.';
    return new NativeComputerError(apiError('computer_app_not_found', found, { detail: found }), 404);
  }
  if (code === 'app_launch_failed') {
    const found = message ?? 'The application could not be started.';
    return new NativeComputerError(apiError('computer_app_launch_failed', `${found} Do not try the shell, Spotlight or the Finder instead: ask the user to open it.`, { detail: found }), 502);
  }
  if (code === 'open_app_unsupported') {
    // The desktop knows its system and whether Cua Driver answers: its text is the exact reason.
    const found = message ?? 'Opening an application is not available on this system. Ask the user to open it.';
    return new NativeComputerError(apiError('computer_open_app_unsupported', found, { detail: found }), 501);
  }
  if (code === 'window_not_found') {
    return new NativeComputerError(apiError('computer_window_not_found', 'That window no longer exists. Call list_windows again.'), 404);
  }
  let detail = message ?? `HTTP ${status}`;
  // What the agent typed never travels back in an error text, which ends in logs.
  for (const secret of secrets) if (secret) detail = detail.split(secret).join('[redacted]');
  return new NativeComputerError(apiError('computer_command_failed', `Computer command failed: ${detail}`, { detail }), 502);
}

/** What the desktop needs to judge an agent's command: its applications, its default mode and, when on, "All applications". */
function agentScope(options: Parameters<typeof callNativeComputer>[3]): Record<string, unknown> {
  const scope: Record<string, unknown> = { allowedApps: options?.allowedApps ?? [], mode: options?.mode ?? 'foreground' };
  if (options?.allApps === true) Object.assign(scope, { allApps: true, excludedApps: options.excludedApps ?? [] });
  return scope;
}

/**
 * Sends one command to the desktop's computer-use server. `actor` is the
 * daemon's, derived from the authentication, never the caller's.
 */
export async function callNativeComputer(
  command: string,
  args: Record<string, unknown>,
  actor: ComputerActor,
  options: {
    home?: string;
    timeoutMs?: number;
    allowedApps?: readonly { app: string; mode: ComputerUseMode }[];
    mode?: ComputerUseMode;
    /** Every application but `excludedApps`, the unlisted ones in `mode`. Sent only when on: a desktop that predates it then reads the list alone. */
    allApps?: boolean;
    excludedApps?: readonly string[];
    /** The agent behind the command, shown beside the pointer the desktop draws; never a permission. */
    agent?: string;
  } = {},
): Promise<unknown> {
  const provider = readComputerProvider(options.home);
  // The UI polls even on headless machines. Omit checks so setup still reports the desktop as missing.
  if (provider === undefined && actor === 'human' && command === 'status') {
    return { available: false, active: false, stopped: false };
  }
  if (!provider) throw new NativeComputerError(apiError('computer_unavailable', `${NO_DESKTOP} Ask the user to open it.`), 503);
  const entered = (command === 'prepare_action' || command === 'confirmed_action') && args.args && typeof args.args === 'object'
    ? args.args as Record<string, unknown> : args;
  const typed = [entered.text, entered.value].filter((value): value is string => typeof value === 'string');
  let response: Response;
  try {
    response = await fetch(`${provider.origin}/command`, {
      method: 'POST', headers: { authorization: `Bearer ${provider.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ command, args, actor, ...(actor === 'agent' ? { ...agentScope(options), ...(options.agent ? { agent: options.agent } : {}) } : {}) }), signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      redirect: 'error',
    });
  } catch {
    throw new NativeComputerError(apiError('computer_unavailable', `${NO_DESKTOP} Ask the user to reopen it.`), 503);
  }
  let body: { ok?: unknown; result?: unknown; error?: unknown; code?: unknown; app?: unknown };
  try { body = await response.json() as typeof body; } catch { body = {}; }
  if (!response.ok || body.ok === false) throw desktopRefusal(body, response.status, typed);
  return body.result;
}
