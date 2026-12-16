/**
 * The guard on writes into another project's folder (TODO #1239, decision of
 * 28/11/2026): such a write, outside the mission's `write` extra folders,
 * waits for a person's confirmation on a conversation, and is refused at once
 * on a mission nobody watches (a Kanban task, a routine, a delegated mission).
 *
 * Except in `bypassPermissions` (decision of 30/11/2026): whoever picked "no
 * guard rail" meant it, and moving another tool's setup into Timon writes in
 * other folders on purpose. The write then goes through, attended or not, and
 * only leaves a line in the mission's thread.
 *
 * Nor in `auto` (decision of 06/12/2026): the CLI's own judge alone decides,
 * Timon adds no rule to it, this one included. The write goes through when the
 * judge lets it, and what the judge sends up is answered by
 * `permissionModeVerdict`, as any other doubtful call.
 *
 * Two doors reach it:
 *   - `POST /api/permissions/write-guard`, called by claude's `PreToolUse`
 *     hook (`bin/write-guard-hook.mjs`) before EVERY write tool and shell
 *     command, in every permission mode: the hook asks, the guard decides
 *     from the mission's effective mode (`writeGuardHookVerdict`, which also
 *     holds `acceptEdits` to the mission's project);
 *   - the permission gate of a session driver (ACP, pi), for the calls its
 *     agent chooses to ask about.
 * A backend that asks nothing mid-turn (codex, copilot, grok: `sandbox`) is
 * not interceptable here: its own sandbox and the fence keep it in its
 * folders, and the trace still records what got through.
 */
import { homedir } from 'node:os';
import { isAutonomousMission, missionToolRules, missionWriteScope } from './agent.js';
import { bus } from './bus.js';
import { isFormCardTool } from './ask-mcp.js';
import { agentRuleMatch, findApproval, type AgentToolRules } from './approval-rules.js';
import { PRE_APPROVED_MCP_TOOLS, configuredPreApprovedMcpTools } from './backends/mcp-preapproved.js';
import {
  editsOnlyUnattendedRefusalMessage, fileEditTargets, judgedUnattendedRefusalMessage, outsideProjectPaths,
  outsideProjectRefusalMessage, outsideProjectWrites, refusedByPersonMessage, toolCallProjectWrites,
  unattendedRefusalMessage, unreadWriteRefusalMessage, UNREAD_WRITE_PATH, type ProjectWrite, type SessionCall,
  type WriteScope,
} from './cross-project-writes.js';
import { dbApi } from './db.js';
import { missionPermissionState } from './mission-permission-mode.js';
import { requestPermission } from './permissions.js';
import { settingStr } from './settings.js';
import { RESTRICTED } from './users/privileged-overrides.js';

export type WriteGuardVerdict =
  /** Not a write into another project: the backend decides as it always does. */
  | { decision: 'none' }
  /** A person allowed this very call. */
  | { decision: 'allow' }
  | { decision: 'deny'; message: string };

export type WriteGuardInput = {
  missionId: string;
  agent: string;
  toolName: string;
  input: unknown;
  toolUseId: string;
  signal?: AbortSignal;
  /** Cf. `RequestInput.retireAtOnce`: a session driver never re-asks the same call. */
  retireAtOnce?: boolean;
  /** What a session driver says of the call (ACP kind and named files): `toolName` is then its title. */
  call?: SessionCall | null;
  /** Read from the running process by default; given by tests. */
  scope?: WriteScope | null;
};

/** The writes of a call that need a person: in another project, outside the extra folders. */
export function foreignWritesOf(scope: WriteScope | null, toolName: string, input: unknown, call?: SessionCall | null): ProjectWrite[] {
  if (!scope) return [];
  return toolCallProjectWrites(scope, toolName, input, call).filter((w) => w.via === 'foreign');
}

type GuardEvent = 'cross_project_write_refused' | 'cross_project_write_unguarded';

/** Leaves the guard's answer in the mission's thread: the person learns of it with no card. */
function journal(input: WriteGuardInput, writes: readonly ProjectWrite[], type: GuardEvent): void {
  const payload = {
    tool_name: input.toolName,
    tool_use_id: input.toolUseId,
    writes: writes.map((w) => ({ project: w.project, path: w.path })),
  };
  try {
    const row = dbApi.insertEvent(input.missionId, type, payload);
    bus.publish({ kind: 'event', missionId: input.missionId, type, timestamp: row.timestamp, payload });
  } catch (err) {
    console.warn(`[cross-project] ${type} of ${input.missionId.slice(0, 8)} not journaled: ${(err as Error).message}`);
  }
}

/** Refuses the call of an unattended mission, and leaves the refusal in its thread. */
function refuseUnattended(input: WriteGuardInput, writes: readonly ProjectWrite[]): WriteGuardVerdict {
  journal(input, writes, 'cross_project_write_refused');
  console.log(
    `[cross-project] unattended mission ${input.missionId.slice(0, 8)} (${input.agent}) refused a write into `
    + `${[...new Set(writes.map((w) => w.project))].join(', ')}`,
  );
  return { decision: 'deny', message: unattendedRefusalMessage(writes) };
}

/**
 * The mode the mission really runs in, as the composer shows it (the authority
 * only shapes `choices`). A mode it cannot read is null, which every caller
 * reads as a guarded one: no gate loosens on an error.
 */
function missionMode(missionId: string): string | null {
  try {
    return missionPermissionState(missionId, RESTRICTED)?.mode ?? null;
  } catch (err) {
    console.warn(`[cross-project] permission mode of ${missionId.slice(0, 8)} unreadable: ${(err as Error).message}`);
    return null;
  }
}

/**
 * What to answer for one tool call. Never throws on a call it cannot read: a
 * call it does not understand is not a write it knows of (`none`).
 *
 * In `auto` the guard has no opinion at all (decision of 06/12/2026): the
 * CLI's own judge is the only one to decide, and Timon adds no rule of its own
 * to it. What the judge sends up still reaches `permissionModeVerdict`. No
 * line in the thread either: the bypass notice says "no guard rail", which is
 * not true of a judged mission, and the trace (`noteToolCalls`) still lists
 * the mission on the project it wrote into.
 */
export async function crossProjectWriteGuard(input: WriteGuardInput): Promise<WriteGuardVerdict> {
  const mission = dbApi.getMission(input.missionId);
  const mode = mission ? missionMode(input.missionId) : null;
  if (mode === 'auto') return { decision: 'none' };
  const scope = input.scope === undefined ? missionWriteScope(input.missionId) : input.scope;
  const writes = foreignWritesOf(scope, input.toolName, input.input, input.call);
  if (!writes.length) return { decision: 'none' };
  if (mode === 'bypassPermissions') {
    journal(input, writes, 'cross_project_write_unguarded');
    return { decision: 'none' };
  }
  if (!mission || isAutonomousMission(mission)) return refuseUnattended(input, writes);
  const decision = await requestPermission({
    mission_id: input.missionId,
    agent: input.agent,
    tool_name: input.toolName,
    input: input.input,
    tool_use_id: input.toolUseId,
    crossProject: writes,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.retireAtOnce ? { retireAtOnce: true } : {}),
  });
  if (decision.behavior === 'allow') return { decision: 'allow' };
  return { decision: 'deny', message: decision.message || refusedByPersonMessage(writes) };
}

/* ── The mission's permission mode, on a permission request ─────────────── */

export type ModeVerdict =
  /** The mode settles it: no card. */
  | { decision: 'allow'; mode: string }
  | { decision: 'deny'; message: string }
  /** The mode does not settle it: the card, as before. */
  | { decision: 'ask' };

export type ModeVerdictInput = {
  missionId: string;
  toolName: string;
  input: unknown;
  toolUseId: string;
  /** Cf. `WriteGuardInput.call`. */
  call?: SessionCall | null;
  /** The card would honour Timon's remembered approvals (`RequestInput.timonScopes`). */
  timonScopes?: boolean;
  /** Read from the running process by default; given by tests. */
  scope?: WriteScope | null;
};

/**
 * Modes in which the CLI runs some calls without asking anybody: `auto` (its
 * own judge decides) and `acceptEdits` (file edits in the project). Of what
 * they send up, the daemon itself only approves a file edit inside the
 * mission's ground (decisions of 05/12/2026).
 */
const UNPROMPTED_MODES: ReadonlySet<string> = new Set(['auto', 'acceptEdits']);

type ModeEvent = 'permission_mode_allowed' | 'permission_mode_refused';

/** Leaves the mode's answer in the mission's thread: no card said it. */
function journalMode(input: ModeVerdictInput, type: ModeEvent, mode: string, paths?: readonly string[], rule?: string): void {
  const payload = {
    mode, tool_name: input.toolName, tool_use_id: input.toolUseId, ...(paths ? { paths } : {}), ...(rule ? { rule } : {}),
  };
  try {
    const row = dbApi.insertEvent(input.missionId, type, payload);
    bus.publish({ kind: 'event', missionId: input.missionId, type, timestamp: row.timestamp, payload });
  } catch (err) {
    console.warn(`[permissions] ${type} of ${input.missionId.slice(0, 8)} not journaled: ${(err as Error).message}`);
  }
}

/**
 * What the mission's permission mode answers to a tool use its backend asks
 * about, before any card (decisions of 05/12/2026: the mode means the same on
 * every backend).
 *
 *   - `bypassPermissions`: allowed, with a line in the thread. No card on any
 *     backend: whoever picked "no guard rail" meant it. Only the agent's own
 *     `disallowed_tools` still refuses, and on an ACP call the session gate
 *     reads it before this (`agentRulesVerdict`); claude's CLI holds it itself.
 *   - `auto` and `acceptEdits`: a file edit whose files all lie in the
 *     mission's ground (`fileEditTargets`, `outsideProjectPaths`) is allowed.
 *     An edit that names no file Timon can read is not taken for one inside.
 *     In `auto`, claude's judge sends up an edit in the project's checkout
 *     reached through a task worktree's link (`docs/`), which lies outside
 *     the worktree it knows: Auto approves anything in the project anyway, its
 *     judge is there for the dangerous gestures (decision of 05/12/2026).
 *   - Anything else in `auto` is what its judge found doubtful (a push, a
 *     deploy, data sent out): a person's card on a conversation, refused at
 *     once, with what to do instead, on a mission nobody watches. In
 *     `acceptEdits`, a shell command included, the card or the same refusal.
 *   - `plan` / `default`, or a mode it cannot read: the card, as before.
 *
 * An unattended call an "Always allow" rule covers goes on to the card's path
 * (`requestPermission`), which applies the rule: the person already answered.
 * A form card (`question`, `kanban_plan`) is a person's answer, never a
 * permission: the mode never answers it. Neither does it answer for a
 * conversion mission, which the callers keep out (TODO #469).
 */
export function permissionModeVerdict(input: ModeVerdictInput): ModeVerdict {
  if (isFormCardTool(input.toolName)) return { decision: 'ask' };
  const mission = dbApi.getMission(input.missionId);
  if (!mission) return { decision: 'ask' };
  const mode = missionMode(input.missionId);
  if (mode === 'bypassPermissions') {
    journalMode(input, 'permission_mode_allowed', mode);
    return { decision: 'allow', mode };
  }
  if (!mode || !UNPROMPTED_MODES.has(mode)) return { decision: 'ask' };
  const scope = input.scope === undefined ? missionWriteScope(input.missionId) : input.scope;
  const outside = scope ? editOutside(scope, input) : null;
  if (outside && !outside.length) {
    journalMode(input, 'permission_mode_allowed', mode);
    return { decision: 'allow', mode };
  }
  if (!isAutonomousMission(mission)) return { decision: 'ask' };
  if (input.timonScopes && rememberedApproval(input)) return { decision: 'ask' };
  journalMode(input, 'permission_mode_refused', mode, outside ?? undefined);
  console.log(
    `[permissions] unattended mission ${input.missionId.slice(0, 8)} (${mission.agent_name}) refused \`${input.toolName}\` in ${mode}`,
  );
  return { decision: 'deny', message: refusalInMode(mode, outside) };
}

/**
 * The files of a file edit that lie outside the mission's ground, null when
 * the call is not a file edit. One that names no file Timon can read counts
 * as outside (`UNREAD_WRITE_PATH`), never as inside (recipe of 05/12/2026, an
 * Antigravity edit titled `File ../other/x.txt`).
 */
function editOutside(scope: WriteScope, input: ModeVerdictInput): string[] | null {
  const edit = fileEditTargets(input.toolName, input.input, scope.cwd ?? homedir(), input.call);
  if (!edit) return null;
  if (edit.unread) return [UNREAD_WRITE_PATH];
  return outsideProjectPaths(scope, edit.targets);
}

/** Whether a person's remembered "Always allow" covers the call: the card's path then applies it. */
function rememberedApproval(input: ModeVerdictInput): boolean {
  try {
    const acp = input.call ? { acp: { kind: input.call.kind, paths: input.call.paths } } : {};
    return findApproval(input.missionId, { tool_name: input.toolName, input: input.input, ...acp }) !== null;
  } catch (err) {
    console.warn(`[permissions] approval rules of ${input.missionId.slice(0, 8)} unreadable: ${(err as Error).message}`);
    return false;
  }
}

/** What an unattended mission reads when its mode leaves the call to a person nobody is. */
function refusalInMode(mode: string, outside: readonly string[] | null): string {
  if (outside) return outside[0] === UNREAD_WRITE_PATH ? unreadWriteRefusalMessage() : outsideProjectRefusalMessage(outside);
  return mode === 'acceptEdits' ? editsOnlyUnattendedRefusalMessage() : judgedUnattendedRefusalMessage();
}

/* ── The agent's own rules, on an ACP call ───────────────────────────────── */

export type AgentRulesInput = ModeVerdictInput & {
  agent: string;
  /** Resolved from the agent's config and the mission by default; given by tests. */
  rules?: AgentToolRules;
};

export type AgentRulesVerdict =
  | { decision: 'none' }
  | { decision: 'allow'; mode: string; rule: string }
  | { decision: 'deny'; message: string };

/**
 * Modes in which a grant spares the card, as claude's `--allowedTools` does.
 * Not `plan`: there the agent proposes and changes nothing, which claude holds
 * to whatever was granted. Not a mode Timon cannot read: no gate loosens on
 * an error.
 */
const GRANTING_MODES: ReadonlySet<string> = new Set(['default', 'acceptEdits', 'auto']);

/** What an agent reads when its own rules refuse the call. */
export function agentRuleRefusalMessage(rule: string): string {
  return `This agent's disallowed_tools refuse this call (rule \`${rule}\`). Do not retry it another way: `
    + 'do without it, or ask the person to change the agent\'s rules.';
}

/**
 * What the agent's `allowed_tools` and `disallowed_tools` answer to a call its
 * ACP agent asks about (Antigravity, Hermes, opencode when it asks): such an
 * agent never sees them, so Timon applies them, with claude's meaning
 * (`agentRuleMatch`).
 *
 *   - A refusal holds in every mode the agent asks in, `bypassPermissions`
 *     included, before any card, and leaves a line in the thread. In bypass
 *     it is the only thing that refuses, as claude's `--disallowedTools`
 *     does (decision of 06/12/2026): agy runs there in `accept-edits` and
 *     asks about every command. The list every agent is denied
 *     (`agentForbiddenCommand`) is not read here: bypass blocks no command
 *     of its own (decision of 05/12/2026).
 *   - A grant spares the card in `default`, `acceptEdits` and `auto`,
 *     attended or not; the caller applies it after the guard on another
 *     project's folders, which a grant never opens (`journalAgentGrant`).
 *     In bypass the mode allows anyway.
 *
 * A call that is not an ACP one (pi applies the rules in its own bridge), a
 * form card, or rules that cannot be read: no opinion, the mode and the card
 * decide as before.
 */
export function agentRulesVerdict(input: AgentRulesInput): AgentRulesVerdict {
  if (!input.call || isFormCardTool(input.toolName)) return { decision: 'none' };
  const mission = dbApi.getMission(input.missionId);
  if (!mission) return { decision: 'none' };
  const mode = missionMode(input.missionId);
  let rules: AgentToolRules;
  try {
    rules = input.rules ?? missionToolRules(input.missionId, input.agent);
  } catch (err) {
    console.warn(`[permissions] tool rules of ${input.agent} unreadable: ${(err as Error).message}`);
    return { decision: 'none' };
  }
  const match = agentRuleMatch(rules, {
    tool_name: input.toolName, input: input.input, acp: { kind: input.call.kind, paths: input.call.paths },
  });
  if (!match) return { decision: 'none' };
  if (match.decision === 'deny') {
    journalMode(input, 'permission_mode_refused', mode ?? 'unknown', undefined, match.rule);
    console.log(
      `[permissions] mission ${input.missionId.slice(0, 8)} (${input.agent}) refused \`${input.toolName}\` by its rule ${match.rule}`,
    );
    return { decision: 'deny', message: agentRuleRefusalMessage(match.rule) };
  }
  return mode && GRANTING_MODES.has(mode) ? { decision: 'allow', mode, rule: match.rule } : { decision: 'none' };
}

/** The rule a call the product pre-approves is journaled under. */
export const PRE_APPROVED_RULE = 'pre-approved';

/**
 * Whether an ACP agent's call is one of the MCP tools every agent may call
 * without a card (`PRE_APPROVED_MCP_TOOLS`, plus the person's
 * `TIMON_PREAPPROVED_MCP_TOOLS`). claude reads the list as `--allowedTools`
 * and pi's bridge as its own grants; an ACP agent never sees it, so without
 * this its read of `kanban_get` became a card, refused on a mission nobody
 * watches (09/12/2026). The call is matched by the names an ACP agent titles
 * an MCP tool with, never for a shell, edit, delete or move kind
 * (`agentRuleMatch`), and only in the modes a grant spares the card in: not
 * `plan`, where claude holds even its grants back. The agent's own
 * `disallowed_tools` are read before this and still refuse.
 */
export function preApprovedToolVerdict(input: ModeVerdictInput): { decision: 'allow'; mode: string; rule: string } | { decision: 'none' } {
  if (!input.call || isFormCardTool(input.toolName)) return { decision: 'none' };
  const mode = missionMode(input.missionId);
  if (!mode || !GRANTING_MODES.has(mode)) return { decision: 'none' };
  const allowed = [...PRE_APPROVED_MCP_TOOLS, ...configuredPreApprovedMcpTools(settingStr('TIMON_PREAPPROVED_MCP_TOOLS'))];
  const match = agentRuleMatch({ allowed, disallowed: [] }, {
    tool_name: input.toolName, input: input.input, acp: { kind: input.call.kind, paths: input.call.paths },
  });
  return match?.decision === 'allow' ? { decision: 'allow', mode, rule: PRE_APPROVED_RULE } : { decision: 'none' };
}

/** Leaves the grant's answer in the thread, once the caller applies it. */
export function journalAgentGrant(input: ModeVerdictInput, verdict: { mode: string; rule: string }): void {
  journalMode(input, 'permission_mode_allowed', verdict.mode, undefined, verdict.rule);
}

/* ── Claude's write-guard hook ───────────────────────────────────────────── */

/** The person's refusal of a write outside the project, as the agent reads it. */
function refusedOutsideByPersonMessage(paths: readonly string[]): string {
  return `The person refused this write outside this mission's project: ${paths.slice(0, 3).join(', ')}`
    + `${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}. Do not retry it another way; ask them how to go on.`;
}

/**
 * What claude's `PreToolUse` hook is answered (`POST /api/permissions/write-guard`).
 *
 * First the guard on another project's folder (`crossProjectWriteGuard`).
 * Then, in `acceptEdits`, a write outside the mission's project
 * (`outsideProjectWrites`) is a person's card on a conversation, refused at
 * once on a mission nobody watches. The hook must carry it itself: a shell
 * command claude runs without asking Timon would otherwise go through, and
 * with no fence (Windows, isolation off) nothing else stops
 * `echo ok >> ~/file` (recipe of 05/12/2026). The card offers the remembered
 * approvals, as the `timon_ask` bridge does, so "Always allow" spares the
 * next one.
 *
 * The hook runs before claude's own judge and only ever holds a call back: it
 * allows nothing but what a person allowed (the card, or their remembered
 * approval). `auto` (its judge alone decides, decision of 06/12/2026),
 * `bypassPermissions`, `plan`, `default`, a mode it cannot read and a call
 * that stays in the project: no opinion (`none`), claude decides.
 */
export async function writeGuardHookVerdict(input: WriteGuardInput): Promise<WriteGuardVerdict> {
  const scope = input.scope === undefined ? missionWriteScope(input.missionId) : input.scope;
  const foreign = await crossProjectWriteGuard({ ...input, scope });
  if (foreign.decision !== 'none' || !scope || isFormCardTool(input.toolName)) return foreign;
  const mission = dbApi.getMission(input.missionId);
  if (!mission) return { decision: 'none' };
  const mode = missionMode(input.missionId);
  if (mode !== 'acceptEdits') return { decision: 'none' };
  const outside = outsideProjectWrites(scope, input.toolName, input.input);
  if (!outside.length) return { decision: 'none' };
  if (isAutonomousMission(mission)) {
    journalMode(input, 'permission_mode_refused', mode, outside);
    console.log(
      `[permissions] unattended mission ${input.missionId.slice(0, 8)} (${input.agent}) refused a write outside its project`,
    );
    return { decision: 'deny', message: outsideProjectRefusalMessage(outside) };
  }
  const decision = await requestPermission({
    mission_id: input.missionId,
    agent: input.agent,
    tool_name: input.toolName,
    input: input.input,
    tool_use_id: input.toolUseId,
    timonScopes: true,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.retireAtOnce ? { retireAtOnce: true } : {}),
  });
  if (decision.behavior === 'allow') return { decision: 'allow' };
  return { decision: 'deny', message: decision.message || refusedOutsideByPersonMessage(outside) };
}
