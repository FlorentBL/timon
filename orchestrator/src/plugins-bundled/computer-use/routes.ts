import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { hostname } from 'node:os';
import { posix } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isAutonomousMission } from '../../agent.js';
import { bus, type BusEvent } from '../../bus.js';
import { requestPermission } from '../../permissions.js';
import { loadConfig, storedComputerUseAllApps, storedComputerUseApps, storedComputerUseExcludedApps, storedComputerUseMachine, storedComputerUseMode, type ComputerUseApp, type ComputerUseMode } from '../../agent-config.js';
import { apiError } from '../../api-error.js';
import { dbApi } from '../../db.js';
import { scopedDb } from '../../users/scoped-db.js';
import { isPersonAuth, requireAuth, viewerFromRequest } from '../../users/identity.js';
import { offerAfterRefusal, proposeComputerUse, refusalOfferMessage, registerComputerUseProposalKind } from './proposals.js';
import { conversationGrants, forgetGrantsWhenMissionsEnd, withConversationGrants } from './conversation-grants.js';
import { callNativeComputer, computerErrorBody, isDesktopMissing, NativeComputerError, timonPageMessage, type ComputerActor } from '../../native-computer-provider.js';
import { getDevice } from '../../users/devices.js';
import { dispatchToHost, getHost, listHosts } from './hosts.js';
import { registerComputerHostRoutes } from './hosts-routes.js';
import { appOfResult, readThumbnail, saveThumbnail, withoutThumbData } from './thumbs.js';
import { config } from '../../config/load.js';
import { computerActionDecision } from './action-rules.js';

// Logical points of the screenshot's frame: bounded so a bad value never reaches the desktop's input driver.
const coord = z.number().finite().min(-100_000).max(100_000);
const empty = z.object({}).strict();
// The number of a mark of the last annotated capture: the desktop clicks its centre, or acts on its element.
const mark = z.number().int().min(1).max(200);
const aim = { x: coord.optional(), y: coord.optional(), mark: mark.optional() };
// A point, or a mark instead: never both, never neither.
const aimedOnce = (args: { x?: number; y?: number; mark?: number }): boolean =>
  args.mark === undefined ? args.x !== undefined && args.y !== undefined : args.x === undefined && args.y === undefined;
const AIM_MESSAGE = { message: 'give x and y, or mark' };

/** The closed list of commands, each with the only arguments it accepts. */
export const SCHEMAS = {
  status: empty,
  // `windowId`: an id from list_windows, or "front" for the window in front; only its rectangle is captured.
  // `marks`: numbers the elements an agent can act on, on the picture and in the answer (`maxMarks`, 80 by default).
  screenshot: z.object({
    maxWidth: z.number().int().min(64).max(4096).optional(), windowId: z.string().regex(/^[A-Za-z0-9:_.-]{1,64}$/).optional(),
    marks: z.boolean().optional(), maxMarks: z.number().int().min(1).max(200).optional(),
  }).strict().refine((args) => args.maxMarks === undefined || args.marks === true, { message: 'maxMarks goes with marks: true' }),
  cursor_position: empty,
  move: z.object(aim).strict().refine(aimedOnce, AIM_MESSAGE),
  click: z.object({ ...aim, button: z.enum(['left', 'right', 'middle']).optional() }).strict().refine(aimedOnce, AIM_MESSAGE),
  double_click: z.object(aim).strict().refine(aimedOnce, AIM_MESSAGE),
  drag: z.object({ fromX: coord, fromY: coord, toX: coord, toY: coord }).strict(),
  type: z.object({ text: z.string().min(1).max(2000) }).strict(),
  key: z.object({ keys: z.string().min(1).max(100) }).strict(),
  scroll: z.object({ ...aim, deltaX: coord.optional(), deltaY: coord }).strict().refine(aimedOnce, AIM_MESSAGE),
  list_windows: empty,
  // An opaque id read from list_windows (a window number, `pid:index`): never a path or a title.
  focus_window: z.object({ id: z.string().regex(/^[A-Za-z0-9:_.-]{1,64}$/) }).strict(),
  // An application by name, bundle identifier or absolute path of its .app; the desktop resolves it and judges the result.
  open_app: z.object({ app: z.string().trim().min(1).max(1024).refine((app) => ![...app].some((c) => c.charCodeAt(0) < 0x20), { message: 'no control character' }) }).strict(),
  // Read a window as elements; `windowId` is an id from list_windows, absent = the window in front.
  a11y_tree: z.object({
    windowId: z.string().regex(/^[A-Za-z0-9:_.-]{1,64}$/).optional(),
    maxDepth: z.number().int().min(1).max(15).optional(),
    maxNodes: z.number().int().min(1).max(1500).optional(),
    query: z.string().max(200).optional(),
  }).strict(),
  // An element id read from a11y_tree (the window id, `#`, then the index path), or the number of a mark of
  // the last annotated capture: one of the two. `value` is for set_value only.
  a11y_action: z.object({
    id: z.string().regex(/^[A-Za-z0-9:_.-]{1,64}#\d{1,4}(\.\d{1,4}){0,14}$/).optional(),
    mark: mark.optional(),
    action: z.enum(['press', 'focus', 'set_value', 'select', 'expand', 'collapse', 'show_menu', 'scroll_into_view']),
    value: z.string().max(2000).optional(),
  }).strict()
    .refine((args) => (args.id === undefined) !== (args.mark === undefined), { message: 'give id or mark' })
    .refine((args) => (args.action === 'set_value') === (args.value !== undefined), { message: 'value is required by set_value and refused by every other action' }),
  // A person's question when adding an application: is its tree rich enough for the background mode?
  a11y_probe_app: z.object({ windowId: z.string().regex(/^[A-Za-z0-9:_.-]{1,64}$/) }).strict(),
  wait: z.object({ ms: z.number().int().min(0).max(10_000) }).strict(),
  // Waits for a change instead of a fixed delay; the desktop answers once, `met: false` when the delay ran out.
  // Each condition takes its own arguments only: a stray one is an invalid call, not something silently ignored.
  wait_for: z.object({
    condition: z.enum(['window', 'foreground', 'element', 'stable']),
    match: z.string().trim().min(1).max(200).optional(),
    gone: z.boolean().optional(),
    app: z.string().trim().min(1).max(1024).optional(),
    query: z.string().trim().min(1).max(200).optional(),
    windowId: z.string().regex(/^[A-Za-z0-9:_.-]{1,64}$/).optional(),
    quietMs: z.number().int().min(50).max(5000).optional(),
    timeoutMs: z.number().int().min(0).max(15_000).optional(),
  }).strict().refine((args) => {
    const { condition, match, gone, app, query, windowId, quietMs } = args;
    if (condition === 'window') return match !== undefined && app === undefined && query === undefined && windowId === undefined && quietMs === undefined;
    if (condition === 'foreground') return app !== undefined && match === undefined && gone === undefined && query === undefined && windowId === undefined && quietMs === undefined;
    if (condition === 'element') return query !== undefined && match === undefined && gone === undefined && app === undefined && quietMs === undefined;
    return match === undefined && gone === undefined && app === undefined && query === undefined;
  }, { message: 'window needs match (and may have gone), foreground needs app, element needs query (and may have windowId), stable may have windowId and quietMs' }),
  stop: empty,
  resume: empty,
  request_permissions: empty,
  // Which macOS list to clear: a fixed choice, the desktop adds the app's own bundle id.
  reset_permission: z.object({ kind: z.enum(['accessibility', 'screen']) }).strict(),
  // Both macOS lists at once, then the desktop asks again: nothing the caller sends reaches the system.
  repair_permissions: empty,
  // Cua Driver: the click on the card is the person's agreement; nothing the caller sends reaches the installer.
  cua_install: empty,
  cua_update: empty,
  cua_grant: empty,
  // The agent's cursor and virtual screen (Settings → Computer use): no argument reads, any other sets. The desktop
  // validates again, since it is the one writing its preference file.
  cursor_settings: z.object({
    enabled: z.boolean().optional(),
    style: z.enum(['adaptive', 'signature_arc']).optional(),
    timing: z.enum(['steady', 'relaxed', 'calm', 'fitts', 'deliberate', 'native', 'fixed']).optional(),
    glideMs: z.number().int().min(0).max(5000).optional(),
    virtualDisplay: z.boolean().optional(),
    displayWidth: z.number().int().min(640).max(7680).optional(),
    displayHeight: z.number().int().min(640).max(7680).optional(),
  }).strict(),
  restart_app: empty,
  // Timon in front of the window an agent needs: minimised only once a person approved this call on a card
  // (`confirmMinimize`), put back at the end of the agent's turn or by Stop.
  minimize_timon: empty,
  restore_timon: empty,
} as const;
export type ComputerCommand = keyof typeof SCHEMAS;

export const isComputerCommand = (value: string): value is ComputerCommand => Object.hasOwn(SCHEMAS, value);
// A person's session may read the state, list the open windows (to fill the allowed applications) and use the stop switch; nothing else.
const personCommands = new Set<ComputerCommand>(['status', 'list_windows', 'a11y_probe_app', 'stop', 'resume', 'request_permissions', 'reset_permission', 'repair_permissions', 'cua_install', 'cua_update', 'cua_grant', 'cursor_settings', 'restart_app']);
// The user's switch: an agent never stops or resumes itself.
// Setting up the machine (system prompts, restart) is the person's too.
const humanOnly = new Set<ComputerCommand>(['stop', 'resume', 'request_permissions', 'reset_permission', 'repair_permissions', 'cua_install', 'cua_update', 'cua_grant', 'cursor_settings', 'restart_app', 'a11y_probe_app']);

export const COMPUTER_COMMANDS: readonly string[] = Object.freeze(Object.keys(SCHEMAS));

const approvalId = z.string().uuid();
const guardedEnvelope = z.object({
  command: z.enum(['click', 'double_click', 'move', 'drag', 'scroll', 'type', 'key', 'a11y_action', 'focus_window', 'open_app']),
  args: z.record(z.string(), z.unknown()),
}).strict();
const confirmedEnvelope = guardedEnvelope.extend({ approval: approvalId });
const preparedAction = z.object({
  approval: approvalId,
  application: z.string().min(1).max(1024),
  window: z.string().max(4096).optional(),
  windowId: z.string().regex(/^[A-Za-z0-9:_.-]{1,64}$/).optional(),
}).strict();

/** These verbs are private to the paired host transport and the local desktop IPC. */
export function isGuardedComputerCommand(name: string): name is 'prepare_action' | 'confirmed_action' {
  return name === 'prepare_action' || name === 'confirmed_action';
}

export function parseGuardedComputerCommand(name: 'prepare_action' | 'confirmed_action', input: unknown) {
  const envelope = (name === 'prepare_action' ? guardedEnvelope : confirmedEnvelope).safeParse(input);
  if (!envelope.success) return null;
  const { command, args } = envelope.data;
  const parsed = SCHEMAS[command].safeParse(args);
  return parsed.success ? { ...envelope.data, args: parsed.data } : null;
}

/**
 * A launch waits for the application (10 s at most) then for its first window (4 s), and a `wait_for`
 * for up to 15 s plus the reads around it: longer than the 20 s default leaves for the rest. Within the
 * 30 s the computer MCP gives one call.
 */
export function commandTimeout(command: string): { timeoutMs?: number } {
  return command === 'open_app' || command === 'wait_for' ? { timeoutMs: 25_000 } : {};
}

// The caller builds the error with a literal code: the catalogue test reads the codes from the call sites.
function refuse(error: ReturnType<typeof apiError>, status: number): never {
  throw new NativeComputerError(error, status);
}

/** Who the desktop sees behind a command: the daemon's reading of the authentication, never the caller's. */
type AgentScope = { allowedApps: ComputerUseApp[]; mode: ComputerUseMode; allApps?: true; excludedApps?: string[] };

function actorOf(req: Request, command: ComputerCommand): { actor: ComputerActor; scope?: AgentScope; agent?: string; machine?: string } {
  if (isPersonAuth(req.auth)) {
    if (!personCommands.has(command)) refuse(apiError('computer_mission_token_required', 'A mission-bound token is required to control the computer.'), 403);
    return { actor: 'human' };
  }
  if (req.auth?.kind !== 'api-token' || !req.auth.missionId) {
    refuse(apiError('computer_mission_token_required', 'A mission-bound token is required to control the computer.'), 403);
  }
  if (humanOnly.has(command)) refuse(apiError('computer_command_user_only', 'Stopping, resuming and setting up computer control is reserved for the user.'), 403);
  const mission = scopedDb(viewerFromRequest(req)).getMission(req.auth.missionId);
  let enabled = false;
  let scope: AgentScope = { allowedApps: [], mode: 'foreground' };
  let machine: string | null = null;
  try {
    const config = mission ? loadConfig(mission.agent_name) : null;
    enabled = config?.computer_use === true;
    if (config) {
      scope = { allowedApps: storedComputerUseApps(config), mode: storedComputerUseMode(config) };
      // The exclusions always travel with the switch: the desktop refuses "All applications" without them.
      if (storedComputerUseAllApps(config)) Object.assign(scope, { allApps: true, excludedApps: storedComputerUseExcludedApps(config) });
      machine = storedComputerUseMachine(config);
      // What a person allowed for this conversation only, on top of the agent's list while it runs.
      // A shared computer still applies its own filter to the whole list (machines/computer-host.ts).
      if (mission) scope.allowedApps = withConversationGrants(scope.allowedApps, conversationGrants(mission.id, mission.agent_name));
    }
  } catch { /* an unreadable config grants nothing */ }
  if (!enabled) refuse(apiError('computer_use_disabled', 'Computer use is turned off for this agent.'), 403);
  // Read here, from the agent's own config, and handed to the desktop with every command: the desktop refuses what is not listed.
  // The mode travels the same way: the desktop enforces it, the caller cannot choose it.
  // The agent's name only labels the pointer the desktop draws over the screen: it grants nothing.
  return { actor: 'agent', scope, ...(mission ? { agent: mission.agent_name } : {}), ...(machine ? { machine } : {}) };
}

/** The agent and mission behind an agent's command, for the journal; null for a person or an unbound token. */
function journalContext(req: Request): { agent: string; missionId: string } | null {
  if (req.auth?.kind !== 'api-token' || !req.auth.missionId) return null;
  const mission = scopedDb(viewerFromRequest(req)).getMission(req.auth.missionId);
  return mission ? { agent: mission.agent_name, missionId: req.auth.missionId } : null;
}

/** What the journal keeps of the arguments: coordinates and keys yes, typed text and a set value never (only their length). */
export function journalArgs(command: ComputerCommand, body: unknown, machine?: string): Record<string, unknown> {
  const args = reducedArgs(command, body);
  // The computer the command was aimed at, by name: absent for the machine the agent runs on.
  return machine ? { ...args, machine } : args;
}

function reducedArgs(command: ComputerCommand, body: unknown): Record<string, unknown> {
  const parsed = SCHEMAS[command].safeParse(body ?? {});
  if (!parsed.success) return { invalid: true };
  const args = parsed.data as Record<string, unknown>;
  if (command === 'type') return { length: (args.text as string).length };
  // The value written into a field can be a password: only its length is kept.
  if (command === 'a11y_action' && typeof args.value === 'string') {
    return { ...(args.mark === undefined ? { id: args.id } : { mark: args.mark }), action: args.action, valueLength: args.value.length };
  }
  // A path can name the user's folders: the bundle's name is enough to tell which application.
  if (command === 'open_app' && typeof args.app === 'string' && args.app.includes('/')) return { app: posix.basename(args.app), path: true };
  return args;
}

/** What the card in the thread learns of an answer: the application it acted on, and the capture it carried. */
type Outcome = { app: string | null; thumb: string | null };

/** The tool call a command belongs to, as the computer MCP numbered it (`<instance>.<sequence>`); null for a caller that sends none or a malformed one. */
const CALL_KEY = /^[a-z0-9]{4,16}\.\d{1,9}$/;
function callKeyOf(req: Request): string | null {
  const value = req.headers['x-timon-computer-call'];
  return typeof value === 'string' && CALL_KEY.test(value) ? value : null;
}

function record(ctx: { agent: string; missionId: string } | null, command: ComputerCommand, body: unknown, started: number, result: string, machine?: string, outcome?: Outcome, callKey: string | null = null): void {
  if (!ctx) return;
  // A failing journal never blocks the command it describes.
  try {
    const args = journalArgs(command, body, machine);
    // The application is a name the desktop reported, never text the agent typed.
    if (outcome?.app && command !== 'type') args.app = outcome.app;
    dbApi.recordComputerJournal({ agent: ctx.agent, mission_id: ctx.missionId, command, args, result, duration_ms: Date.now() - started, thumb: outcome?.thumb ?? null, call_key: callKey });
  } catch { /* nothing to do: the journal is best effort */ }
}

/** The target machine as a person knows it: the name its host announced, else its paired device's name, else the id. */
function hostLabel(machine: string): string {
  return getHost(machine)?.name ?? getDevice(machine)?.name ?? machine;
}

/**
 * Puts the command in the host's queue and waits for its answer. The host's own refusals (codes and
 * statuses) come back as they are; the typed text is scrubbed from their message, which ends in logs.
 */
async function callHost(
  machine: string, name: string, command: string, args: Record<string, unknown>,
  ctx: { agent: string; missionId: string },
  scope: { allowedApps: ComputerUseApp[]; mode: ComputerUseMode; allApps?: true; excludedApps?: string[] },
): Promise<unknown> {
  const host = getHost(machine);
  if (!host?.online) {
    refuse(apiError('computer_host_offline', `The computer ${name} is not connected: open Timon on it and turn on sharing with this machine.`, { machine: name }), 503);
  }
  try {
    return await dispatchToHost(machine, { agent: ctx.agent, missionId: ctx.missionId, command, args, allowedApps: scope.allowedApps, mode: scope.mode, ...(scope.allApps ? { allApps: true as const, excludedApps: scope.excludedApps ?? [] } : {}) });
  } catch (error) {
    if (!(error instanceof NativeComputerError)) throw error;
    let message = error.body.error;
    // The host says (hello) that its person has the request: tell the agent to wait, not to look for a setting.
    if (error.body.code === 'computer_remote_not_allowed' && getHost(machine)?.pendingAgents.includes(ctx.agent)) {
      message = `This computer is waiting for its user to allow the agent ${ctx.agent} on ${name}: the request is on their screen. Ask them to allow it in Timon on ${name}, then try again.`;
    }
    const entered = isGuardedComputerCommand(command) ? parseGuardedComputerCommand(command, args)?.args : args;
    const fields = entered as Record<string, unknown> | undefined;
    for (const value of [fields?.text, fields?.value]) {
      if (typeof value === 'string' && value) message = message.split(value).join('[redacted]');
    }
    throw new NativeComputerError({ ...error.body, error: message }, error.status);
  }
}

/**
 * What a local agent reads when this machine has no Timon screen. It names the two settings that make a computer
 * controllable (sharing, set on the OTHER computer, and the agent's target machine) and sends the agent to the user:
 * it never suggests installing anything elsewhere, because the screen to drive is the one Timon Desktop already runs on.
 */
export function noScreenMessage(reason: string, here: string, hosts: readonly string[]): string {
  const known = hosts.length > 0
    ? `Computers that already share with this machine: ${hosts.join(', ')}.`
    : 'No other computer shares with this machine yet.';
  return `${reason} This agent runs on ${here}, which has no Timon screen. ${known} Two settings are needed to control another computer: `
    + `on that computer, turn on sharing with ${here} in the Machines settings; then set it as this agent's target machine in the agent's settings. `
    + 'Ask the user to do both, or use computer_use_propose to raise the request in the conversation. Do not try to install a daemon on another computer.';
}

/** Read through the caller's viewer, as `watchedMission` is: a token whose account no longer reads the mission raises no card. */
function assertCanConfirm(req: Pick<Request, 'auth'>, ctx: NonNullable<ReturnType<typeof journalContext>>): void {
  if (!watchedMission(req, ctx.missionId)) {
    refuse(apiError('computer_action_confirmation_required', 'This action requires confirmation from a person watching the conversation.'), 403);
  }
}

const cardText = (text: string): string => text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 256);

async function confirmAction(req: Pick<Request, 'auth'>, res: Response, ctx: NonNullable<ReturnType<typeof journalContext>>,
  command: ComputerCommand, args: Record<string, unknown>, target: z.infer<typeof preparedAction>, machine: string): Promise<void> {
  assertCanConfirm(req, ctx);
  if (res.destroyed) refuse(apiError('computer_action_confirmation_required', 'This action requires confirmation from a person watching the conversation.'), 403);
  const waiting = new AbortController();
  const disconnected = () => waiting.abort();
  res.once('close', disconnected);
  const timeoutMs = 30_000;
  const signal = AbortSignal.any([waiting.signal, AbortSignal.timeout(timeoutMs)]);
  try {
    const decision = await requestPermission({
      mission_id: ctx.missionId, agent: ctx.agent, tool_name: `computer_${command}`,
      input: {
        machine: cardText(machine), application: cardText(target.application),
        ...(target.windowId ? { window: cardText(target.window ?? ''), windowId: target.windowId } : {}),
        ...reducedArgs(command, args),
      },
      tool_use_id: randomUUID(), signal, retireAtOnce: true,
      personOnly: { expiresAt: Date.now() + timeoutMs },
    });
    if (signal.aborted || res.destroyed || decision.behavior !== 'allow' || !watchedMission(req, ctx.missionId)) {
      refuse(apiError('computer_action_confirmation_required', 'The action was not confirmed in time or was declined.'), 403);
    }
  } finally {
    res.off('close', disconnected);
  }
}

/** How long the person has to approve minimising Timon: the call waits for them, then gives up. */
export const MINIMIZE_CARD_MS = 30_000;

/**
 * Someone is in front of the conversation to answer: a running mission that no machine launched. Read through the
 * caller's viewer, like `actorOf`: a token whose account no longer reads the mission learns nothing and raises no card.
 */
function watchedMission(req: Pick<Request, 'auth'>, missionId: string): boolean {
  const mission = scopedDb(viewerFromRequest(req)).getMission(missionId);
  return !!mission && mission.status === 'running' && !isAutonomousMission(mission);
}

/**
 * The refusal of a Timon window in front, worded for who can answer: the person watching the conversation, nobody
 * (a Kanban task, a routine, a sub-mission), or the person at a shared computer. `open_app` on Timon itself keeps
 * its own text: there, nothing is in front to move.
 */
function withTimonPageAdvice(req: Pick<Request, 'auth'>, error: unknown, ctx: { missionId: string } | null, machine?: string): unknown {
  if (!(error instanceof NativeComputerError) || error.body.code !== 'computer_timon_page' || !ctx) return error;
  if (error.body.error.startsWith('Timon itself')) return error;
  const watched = watchedMission(req, ctx.missionId);
  return new NativeComputerError(apiError('computer_timon_page', timonPageMessage({ watched, ...(machine ? { machine } : {}) })), error.status);
}

/**
 * A fresh decision of a signed-in person, for this call only: a card in the conversation that expires with the
 * call (30 s), offers no remembered approval and that no agent, device or daemon token can answer. Never asked in
 * a conversation nobody watches.
 */
async function confirmMinimize(req: Pick<Request, 'auth'>, res: Response, ctx: { agent: string; missionId: string }): Promise<void> {
  if (!watchedMission(req, ctx.missionId)) {
    refuse(apiError('computer_timon_minimize_unattended', 'Nobody is watching this conversation, so Timon is not minimised and nobody can be asked. '
      + 'Work in another window by its windowId without bringing it to the front, or give up this step and report that Timon was in front.'), 403);
  }
  const waiting = new AbortController();
  const disconnected = () => waiting.abort();
  res.once('close', disconnected);
  const signal = AbortSignal.any([waiting.signal, AbortSignal.timeout(MINIMIZE_CARD_MS)]);
  try {
    const decision = await requestPermission({
      mission_id: ctx.missionId, agent: ctx.agent, tool_name: 'computer_minimize_timon', input: {},
      tool_use_id: randomUUID(), signal, retireAtOnce: true, personOnly: { expiresAt: Date.now() + MINIMIZE_CARD_MS },
    });
    if (signal.aborted || decision.behavior !== 'allow' || !watchedMission(req, ctx.missionId)) {
      refuse(apiError('computer_timon_minimize_declined', 'The user did not approve minimising Timon in time, or declined it: Timon stays where it is. '
        + 'Do not ask again in a loop: work in another window by its windowId, or stop this step and say so.'), 403);
    }
  } finally {
    res.off('close', disconnected);
  }
}

/** The conversations that minimised Timon on this machine, put back when their turn ends. */
const minimizedBy = new Map<string, string>();
let restoreCall: typeof callNativeComputer = callNativeComputer;
let restoring = false;

/**
 * At the end of the turn that minimised it (or of its conversation), Timon comes back as it was. Stop puts it
 * back on the desktop's side. A failure leaves it to the person, who restores it from the taskbar or the Dock.
 */
function restoreTimonWhenTurnsEnd(call: typeof callNativeComputer): void {
  restoreCall = call;
  if (restoring) return;
  restoring = true;
  bus.on('event', (ev: BusEvent) => {
    if (ev.kind !== 'turn_complete' && ev.kind !== 'mission_complete') return;
    const agent = minimizedBy.get(ev.missionId);
    if (agent === undefined) return;
    minimizedBy.delete(ev.missionId);
    void restoreCall('restore_timon', {}, 'agent', { agent }).catch(() => { /* the person restores it from the taskbar or the Dock */ });
  });
}

/** What the agent reads after Timon was minimised, or after nothing could be. */
function minimizedNote(result: unknown): Record<string, unknown> {
  const count = result && typeof result === 'object' && typeof (result as { minimized?: unknown }).minimized === 'number' ? (result as { minimized: number }).minimized : 0;
  return count > 0
    ? { minimized: count, note: 'Timon is minimised: try your action again. It comes back when your turn ends or when the user presses Stop. A window showing Timon stays refused to you.' }
    : { minimized: 0, note: 'Nothing was minimised: Timon may be open in a browser, or already out of the way. If a Timon window is still in front, ask the user to move it themselves.' };
}

/** `call` is injected in HTTP tests; production never accepts a caller-selected endpoint. */
export function registerComputerRoutes(app: Router, deps: { call?: typeof callNativeComputer } = {}): void {
  const call = deps.call ?? callNativeComputer;
  registerComputerUseProposalKind();
  forgetGrantsWhenMissionsEnd();
  restoreTimonWhenTurnsEnd(call);
  registerComputerHostRoutes(app);
  // Before `/:command`, which would read "proposals" as an unknown command.
  app.post('/api/computer/proposals', (req: Request, res: Response) => {
    if (!requireAuth(req, res)) return;
    res.setHeader('Cache-Control', 'no-store');
    const out = proposeComputerUse(req, req.body);
    res.status(out.status).json(out.body);
  });
  // Read by people only (session or device): an agent's or a mission's token never reads its own journal.
  app.get('/api/computer/journal', (req: Request, res: Response) => {
    if (!requireAuth(req, res)) return;
    res.setHeader('Cache-Control', 'no-store');
    if (!isPersonAuth(req.auth)) {
      res.status(403).json(apiError('computer_journal_people_only', 'The computer-use journal is reserved to people.'));
      return;
    }
    const missionId = typeof req.query.mission === 'string' ? req.query.mission : '';
    if (missionId) {
      // A conversation's own journal, for its card in the thread: only for someone who can see that conversation.
      if (!scopedDb(viewerFromRequest(req)).getMission(missionId)) {
        res.status(404).json(apiError('computer_journal_not_found', 'No such conversation.'));
        return;
      }
      res.json({ ok: true, entries: dbApi.listComputerJournalOfMission(missionId) });
      return;
    }
    const agent = typeof req.query.agent === 'string' ? req.query.agent : '';
    if (!agent || agent.length > 200) {
      res.status(400).json(apiError('computer_args_invalid', 'An agent name is required.'));
      return;
    }
    const limit = Number(req.query.limit ?? 50);
    res.json({ ok: true, entries: dbApi.listComputerJournal(agent, Number.isFinite(limit) ? limit : 50) });
  });
  // The capture behind a card's thumbnail, for people who can see its conversation.
  app.get('/api/computer/thumb/:mission/:name', (req: Request, res: Response) => {
    if (!requireAuth(req, res)) return;
    if (!isPersonAuth(req.auth)) {
      res.status(403).json(apiError('computer_journal_people_only', 'The computer-use journal is reserved to people.'));
      return;
    }
    const missionId = String(req.params.mission);
    const picture = scopedDb(viewerFromRequest(req)).getMission(missionId) ? readThumbnail(missionId, String(req.params.name)) : null;
    if (!picture) {
      res.status(404).json(apiError('computer_journal_not_found', 'No such capture.'));
      return;
    }
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type(picture.mimeType).send(picture.bytes);
  });
  app.post('/api/computer/:command', async (req: Request, res: Response) => {
    if (!requireAuth(req, res)) return;
    res.setHeader('Cache-Control', 'no-store');
    const started = Date.now();
    let ctx: ReturnType<typeof journalContext> = null;
    let known: ComputerCommand | null = null;
    let result = 'ok';
    let machineName: string | undefined;
    let outcome: Outcome | undefined;
    // Only an answer the desktop gave is kept: a refusal throws before, so an excluded or refused window leaves no capture.
    // Any capture an answer carries is kept, whichever command returned it.
    const answered = (raw: unknown): unknown => {
      const answer = withoutThumbData(raw);
      if (ctx) outcome = { app: appOfResult(known ?? '', answer), thumb: saveThumbnail(ctx.missionId, raw) };
      // The card finds its capture by this name, in the text beside the picture the agent reads.
      // An action's live thumbnail (no capture beside it) is for the journal only: the agent's answer stays as it was.
      const captured = !!raw && typeof raw === 'object' && typeof (raw as { data?: unknown }).data === 'string';
      return captured && outcome?.thumb && answer && typeof answer === 'object' ? { ...answer, thumb: outcome.thumb } : answer;
    };
    try {
      const command = String(req.params.command);
      if (!isComputerCommand(command)) refuse(apiError('computer_command_unknown', 'Unknown computer command.'), 400);
      known = command;
      ctx = journalContext(req);
      let { actor, scope, agent, machine } = actorOf(req, command);
      // `actor` and every other key a caller adds are refused: the schema is strict, the body is only the arguments.
      const parsed = SCHEMAS[command].safeParse(req.body ?? {});
      if (!parsed.success) refuse(apiError('computer_args_invalid', 'Invalid arguments for this computer command.'), 400);
      const args = parsed.data as Record<string, unknown>;
      if (command === 'minimize_timon') {
        // Only for an agent's mission (`actorOf` refuses anyone else), and on this machine: the person who approves
        // is in front of this Timon, not of a shared computer's.
        if (!ctx) refuse(apiError('computer_mission_token_required', 'A mission-bound token is required to control the computer.'), 403);
        if (machine) {
          const name = hostLabel(machine);
          refuse(apiError('computer_timon_minimize_remote', `Timon cannot be minimised on ${name} from here: ask the person at ${name} to move it out of the way, then try again.`, { machine: name }), 409);
        }
        // The action rules apply here too; any decision but deny still ends on the person's own card.
        if (computerActionDecision(command, args, config().computerUse.actionRules) === 'deny') {
          refuse(apiError('computer_action_denied', 'The computer-use rules refused this action.'), 403);
        }
        await confirmMinimize(req, res, ctx);
        // Computer use, or the rules, may have changed while the card was open.
        actorOf(req, command);
        if (computerActionDecision(command, args, config().computerUse.actionRules) === 'deny') {
          refuse(apiError('computer_action_denied', 'The computer-use rules refused this action.'), 403);
        }
        const done = await call('minimize_timon', {}, 'agent', { ...(scope ?? {}), ...(agent ? { agent } : {}) });
        const answer = minimizedNote(done);
        if (answer.minimized !== 0) minimizedBy.set(ctx.missionId, agent ?? ctx.agent);
        res.json({ ok: true, result: answer });
        return;
      }
      if (machine && ctx) machineName = hostLabel(machine);
      const dispatch = (verb: string, body: Record<string, unknown>) => machine && ctx
        ? callHost(machine, machineName ?? hostLabel(machine), verb, body, ctx, scope ?? { allowedApps: [], mode: 'foreground' })
        : call(verb, body, actor, { ...(scope ? { ...scope, ...(agent ? { agent } : {}) } : {}), ...commandTimeout(command) });
      try {
        const decision = actor === 'agent' ? computerActionDecision(command, args, config().computerUse.actionRules) : 'allow';
        if (decision === 'deny') refuse(apiError('computer_action_denied', 'The computer-use rules refused this action.'), 403);
        if (decision === 'confirm') {
          if (!ctx) refuse(apiError('computer_action_confirmation_required', 'This action requires confirmation from a person watching the conversation.'), 403);
          assertCanConfirm(req, ctx);
          const target = preparedAction.safeParse(await dispatch('prepare_action', { command, args }));
          if (!target.success || (command !== 'open_app' && !target.data.windowId)) {
            refuse(apiError('computer_action_target_changed', 'The host could not identify a target for this action.'), 409);
          }
          await confirmAction(req, res, ctx, command, args, target.data, machineName ?? hostname());
          // Permission to act may have changed while the card was open.
          const current = actorOf(req, command);
          if (current.machine !== machine || computerActionDecision(command, args, config().computerUse.actionRules) === 'deny') {
            refuse(apiError('computer_action_denied', 'The computer-use rules refused this action.'), 403);
          }
          ({ actor, scope, agent, machine } = current);
          res.json({ ok: true, result: answered(await dispatch('confirmed_action', { command, args, approval: target.data.approval })) });
          return;
        }
        if (command === 'wait') {
          await new Promise((resolve) => setTimeout(resolve, args.ms as number));
          res.json({ ok: true, result: { waited: args.ms } });
          return;
        }
        res.json({ ok: true, result: answered(await dispatch(command, args)) });
      } catch (error) {
        // An agent with no desktop to reach is told where it runs, which computers already share, and the two settings that aim it at one.
        if (actor === 'agent' && isDesktopMissing(error)) {
          const known = listHosts({ userId: req.auth?.user?.id ?? null, isSuperadmin: req.auth?.isSuperadmin === true }).map((host) => `${host.name} (${host.online ? 'online' : 'offline'})`);
          throw new NativeComputerError(apiError('computer_unavailable', noScreenMessage((error as NativeComputerError).body.error, hostname(), known)), 503);
        }
        // An application the person could allow: the card goes in the conversation, the agent is told to wait for it.
        if (!machine && actor === 'agent' && ctx && error instanceof NativeComputerError && error.refusedApp
          && (error.body.code === 'computer_app_not_allowed' || error.body.code === 'computer_background_only' || error.body.code === 'computer_virtual_input_unsupported')) {
          let offer: ReturnType<typeof offerAfterRefusal> = null;
          try { offer = offerAfterRefusal(ctx.missionId, error.refusedApp); } catch { /* the refusal itself still reaches the agent */ }
          if (offer) throw new NativeComputerError({ ...error.body, error: `${error.body.error} ${refusalOfferMessage(offer)}` }, error.status);
        }
        throw error;
      }
    } catch (caught) {
      const error = withTimonPageAdvice(req, caught, ctx, machineName);
      result = computerErrorBody(error).code;
      res.status(error instanceof NativeComputerError ? error.status : 400).json(computerErrorBody(error));
    } finally {
      if (known) record(ctx, known, req.body, started, result, machineName, outcome, callKeyOf(req));
    }
  });
}
