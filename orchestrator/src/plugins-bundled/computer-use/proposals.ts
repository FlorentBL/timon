/**
 * `computer_use_propose`: an agent asks, a person grants.
 *
 * Widening what an agent may control (`computer_use`, `computer_use_apps`) is
 * a person's decision, never an agent's (`agentWideningRefusal`). "All
 * applications" is not even proposed: a person sets it in the editor. The agent
 * only PROPOSES: the proposal becomes a card in its mission's conversation,
 * the shared layout-proposal mechanism (`settings/layout-proposals.ts`, the one
 * `widgets_propose` and trigger approvals use). Applying it is a decision of a
 * person at the screen (the resolve route accepts a session or a paired device,
 * nothing else), and the daemon writes the target agent's config inside the
 * transaction that claims the card: a proposal applies once, and not after it
 * expired. The outcome reaches the mission as a message.
 *
 * Amendment (30/11/2026, the maintainer's rule after testers' complaints): a
 * mission that runs in `bypassPermissions` already holds a free shell, which
 * can drive the screen on its own. Asking there adds a click and no safety, so
 * when its account holds `agents:manage` (what a click on Allow needs) the
 * proposal is applied at once, with a line in the mission's conversation
 * instead of a card. Every other mode keeps the card. Writing the same fields
 * through the agent config routes gets the same answer there
 * (`bypassScreenGrantFor`, users/privileged-overrides.ts).
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Request } from 'express';
import { z } from 'zod';
import {
  canonicalAgentName, COMPUTER_USE_APP_MAX_LENGTH, computerUseModeRank, loadConfig, storedComputerUseApps, storedComputerUseMachine, storedComputerUseMode,
  type ComputerUseApp, type ComputerUseMode,
} from '../../agent-config.js';
import { isAutonomousMission, killRunningForAgent, patchAgentConfig, relaunchBeforeNextMessage } from '../../agent.js';
import { agentDir } from '../../paths.js';
import { computerMachineOwnerRefusal, machineDisplayName, resolveOwnMachine } from './hosts.js';
import { apiError } from '../../api-error.js';
import { splitCardMessage } from '../../chat-post.js';
import { recordComputerUseGranted } from '../../computer-use-granted.js';
import { db, dbApi, type LayoutProposalRow, type LayoutProposalStatus, type MissionRow, type UserRow } from '../../db.js';
import { BRAND } from '../../brand.js';
import type { RefusedApp } from '../../native-computer-provider.js';
import { conversationGrants, grantForConversation, withConversationGrants } from './conversation-grants.js';
import { deliverLate } from '../../late-delivery.js';
import { missionPermissionState } from '../../mission-permission-mode.js';
import { overrideAuthority } from '../../users/privileged-overrides.js';
import { isPersonAuth, requestHasPermission, viewerFromRequest } from '../../users/identity.js';
import { scopedDb } from '../../users/scoped-db.js';
import { auditRequest } from '../../users/audit-actor.js';
import {
  createLayoutProposal, layoutProposalView, PROPOSAL_PENDING_REPLY, registerProposalKind,
} from '../settings/layout-proposals.js';

export const COMPUTER_USE_PROPOSAL_KIND = 'computer-use';
/** A card nobody answered for this long is no longer applied: the agent asks again. */
export const COMPUTER_USE_PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;
export const COMPUTER_USE_PROPOSAL_APPS_MAX = 20;
/** The line a proposal applied without asking leaves in the mission's conversation. */
export { COMPUTER_USE_GRANTED_EVENT } from '../../computer-use-granted.js';

const AppName = z.string().trim().min(1).max(COMPUTER_USE_APP_MAX_LENGTH);
const Mode = z.enum(['foreground', 'virtual', 'background']);
/** A bare name keeps the agent's default mode; an object carries its own. */
const AppEntry = z.union([AppName, z.object({ app: AppName, mode: Mode }).strict()]);

/** What the agent sends. Strict: nothing else rides along. */
const ProposalBody = z.object({
  agent: z.string().min(1).max(200),
  addApps: z.array(AppEntry).max(COMPUTER_USE_PROPOSAL_APPS_MAX).optional(),
  removeApps: z.array(AppName).max(COMPUTER_USE_PROPOSAL_APPS_MAX).optional(),
  enable: z.boolean().optional(),
  /** The computer to drive: a machine's current name or its device id; null or "" for the agent's own machine. */
  machine: z.string().trim().max(200).nullable().optional(),
  note: z.string().max(300).optional(),
}).strict();

/** What is stored and shown: the request, the state it was made against, and when it stops being valid. */
const StoredProposal = z.object({
  agent: z.string(),
  // Cards drawn before the modes existed hold bare names: they take the agent's default at apply time.
  addApps: z.array(AppEntry).max(COMPUTER_USE_PROPOSAL_APPS_MAX),
  removeApps: z.array(AppName).max(COMPUTER_USE_PROPOSAL_APPS_MAX),
  enable: z.boolean().optional(),
  /** The target settled when the card was drawn: `id` null = the agent's own machine. The card shows its name. */
  machine: z.object({ id: z.string().nullable(), name: z.string().nullable() }).optional(),
  before: z.object({
    enabled: z.boolean(), apps: z.array(AppEntry), defaultMode: Mode.optional(),
    machine: z.object({ id: z.string().nullable(), name: z.string().nullable() }).optional(),
  }),
  expiresAt: z.number(),
  /**
   * Raised by Timon itself after a refused action (`offerAfterRefusal`), not by the agent: the
   * application as the desktop read it. Such a card offers two scopes, this conversation or always.
   */
  auto: z.object({ app: z.string(), bundle: z.string().nullable(), exe: z.string().nullable() }).optional(),
  /** Written when allowed from such a card: the scope the person picked, so the card says it afterwards. */
  scope: z.enum(['conversation', 'always']).optional(),
});
export type ComputerUseProposal = z.infer<typeof StoredProposal>;

/** The scopes a card raised after a refusal offers; a card the agent asked for applies `always` only. */
export const COMPUTER_USE_SCOPES = ['conversation', 'always'] as const;
export type ComputerUseScope = (typeof COMPUTER_USE_SCOPES)[number];

type Problem = { code: string; message: string };

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const nameOf = (entry: string | ComputerUseApp): string => (typeof entry === 'string' ? entry : entry.app);

/** A bare name takes the agent's default mode. */
export function withMode(entry: string | ComputerUseApp, fallback: ComputerUseMode): ComputerUseApp {
  return typeof entry === 'string' ? { app: entry.trim(), mode: fallback } : { app: entry.app.trim(), mode: entry.mode };
}

/**
 * The list once the changes are made: additions at the end, no duplicate (case apart), removals by name.
 * Adding an application already listed sets its mode to the one asked.
 */
export function nextAllowedApps(
  current: readonly (string | ComputerUseApp)[],
  add: readonly (string | ComputerUseApp)[],
  remove: readonly string[],
  fallback: ComputerUseMode = 'foreground',
): ComputerUseApp[] {
  const kept = current.map((entry) => withMode(entry, fallback)).filter((entry) => !remove.some((gone) => same(gone, entry.app)));
  for (const wanted of add.map((entry) => withMode(entry, fallback))) {
    const at = kept.findIndex((have) => same(have.app, nameOf(wanted)));
    if (at >= 0) kept[at] = { app: kept[at]!.app, mode: wanted.mode };
    else kept.push(wanted);
  }
  return kept;
}

type AgentState = { enabled: boolean; apps: ComputerUseApp[]; defaultMode: ComputerUseMode; machine: { id: string | null; name: string | null } };

function currentState(agent: string): AgentState | null {
  try {
    // `loadConfig` answers defaults for a folder that is not an agent: the agent's folder says whether it exists.
    if (!existsSync(agentDir(agent))) return null;
    const config = loadConfig(agent);
    const machine = storedComputerUseMachine(config);
    return {
      enabled: config.computer_use === true, apps: storedComputerUseApps(config), defaultMode: storedComputerUseMode(config),
      machine: { id: machine, name: machine ? machineDisplayName(machine) : null },
    };
  } catch {
    return null;
  }
}

function problem(code: string, message: string): { problems: Problem[] } {
  return { problems: [{ code, message }] };
}

/** Valid today, whoever asks: the payload parses, the proposal has not expired, the agent still exists. */
function stillValid(payload: unknown, now: number): { problems: Problem[] } | { proposal: ComputerUseProposal } {
  const parsed = StoredProposal.safeParse(payload);
  if (!parsed.success) return problem('invalid_payload', 'the proposal is malformed');
  const proposal = parsed.data;
  if (now > proposal.expiresAt) {
    return problem('expired', 'this proposal expired: ask the agent to propose it again');
  }
  if (!currentState(proposal.agent)) return problem('agent_gone', `the agent ${proposal.agent} no longer exists`);
  return { proposal };
}

const proposalReply = (status: LayoutProposalStatus, detail: string | null): string => {
  if (status === 'applied') {
    return `The user allowed it: ${detail ?? 'the change is in place'}. The agent's next turn runs with it; do not propose it again. `
      + 'If an action was refused for this application, carry on with your task now: try it again.';
  }
  if (status === 'dismissed') return 'The user refused your computer-use proposal. Do not propose it again unless they ask for it.';
  return PROPOSAL_PENDING_REPLY;
};

/**
 * Inside the claim: only a person (the resolve route already refuses anyone
 * else, this is the second lock), holding `agents:manage`, writes the target
 * agent's config through the usual update path, then its running missions are
 * killed so the next turn spawns with it.
 */
function applyProposal(row: LayoutProposalRow, payload: unknown, req: Request, choice: string | null) {
  if (!isPersonAuth(req.auth)) return problem('forbidden', 'only a person can allow computer use');
  if (!requestHasPermission(req, 'agents:manage')) return problem('forbidden', 'allowing computer use needs the agents:manage permission');
  const valid = stillValid(payload, Date.now());
  if ('problems' in valid) return valid;
  const { proposal } = valid;
  if (choice !== null && !(COMPUTER_USE_SCOPES as readonly string[]).includes(choice)) return problem('invalid_choice', 'unknown scope');
  if (choice === 'conversation') {
    // Only a card Timon raised after a refusal offers it: an agent's own request changes its list.
    if (!proposal.auto) return problem('invalid_choice', 'this request can only be allowed for good');
    return applyForConversation(row, proposal, req);
  }
  if (proposal.auto) return applyAlways(row, proposal, req);
  // The target must still be one of the allowing person's own devices, checked when they click, not when the card was drawn.
  if (proposal.machine?.id) {
    const owned = computerMachineOwnerRefusal(req.auth, proposal.machine.id);
    if (owned) return problem('computer_machine_not_yours', owned.message);
  }
  // Applied to the config of now, not to the one the card was drawn from.
  const current = currentState(proposal.agent)!;
  const apps = nextAllowedApps(current.apps, proposal.addApps, proposal.removeApps, current.defaultMode);
  const enabled = proposal.enable ?? current.enabled;
  patchAgentConfig(proposal.agent, {
    computer_use: enabled, computer_use_apps: apps,
    ...(proposal.machine ? { computer_use_machine: proposal.machine.id } : {}),
  });
  killRunningForAgent(proposal.agent);
  const listing = apps.length ? apps.map((entry) => `${entry.app} (${entry.mode})`).join(', ') : 'none';
  const target = proposal.machine ? `, computer driven: ${proposal.machine.name ?? 'its own machine'}` : '';
  return {
    detail: `${proposal.agent}: computer use ${enabled ? 'on' : 'off'}, allowed applications: ${listing}${target}`,
    after: () => auditRequest(req, 'computer.proposal.applied', row.id),
  };
}

/** Inside the claim: the card keeps the scope it was allowed with. */
function recordScope(row: LayoutProposalRow, proposal: ComputerUseProposal, scope: ComputerUseScope): void {
  db.prepare('UPDATE layout_proposals SET payload = ? WHERE id = ?').run(JSON.stringify({ ...proposal, scope }), row.id);
}

/**
 * "For this conversation": the application joins this mission's grants, never the agent's
 * configuration. It holds while the conversation runs; the journal keeps a line saying so.
 */
function applyForConversation(row: LayoutProposalRow, proposal: ComputerUseProposal, req: Request) {
  const mission = dbApi.getMission(row.mission_id);
  if (!mission || mission.status !== 'running' || mission.agent_name !== proposal.agent) {
    return problem('conversation_over', 'this conversation is over: the agent has to ask again in a new one');
  }
  const wanted = withMode(proposal.addApps[0]!, 'foreground');
  const aliases = [proposal.auto!.bundle, proposal.auto!.exe].filter((name): name is string => !!name && !same(name, wanted.app));
  grantForConversation({ mission_id: mission.id, agent: proposal.agent, app: wanted.app, aliases, mode: wanted.mode, granted_by: req.auth?.user?.id ?? null });
  recordScope(row, proposal, 'conversation');
  return {
    detail: `${proposal.agent} may control ${wanted.app} (${wanted.mode}) for this conversation only, until it ends`,
    after: () => {
      try {
        dbApi.recordComputerJournal({ agent: proposal.agent, mission_id: mission.id, command: 'app_allowed_conversation', args: { app: wanted.app, mode: wanted.mode }, result: 'ok', duration_ms: 0 });
      } catch { /* the journal is best effort */ }
      auditRequest(req, 'computer.proposal.applied_conversation', row.id);
    },
  };
}

/**
 * "Always", on a card raised after a refusal: the application joins the agent's list. Its other
 * names are taken out of the list first, so an alias listed in the background does not outlive a
 * foreground grant. Computer use is already on: the conversations keep running, each reads the list
 * at its next action.
 */
function applyAlways(row: LayoutProposalRow, proposal: ComputerUseProposal, req: Request) {
  const current = currentState(proposal.agent)!;
  const wanted = withMode(proposal.addApps[0]!, current.defaultMode);
  const aliases = [proposal.auto!.bundle, proposal.auto!.exe].filter((name): name is string => !!name && !same(name, wanted.app));
  const apps = nextAllowedApps(current.apps, [wanted], aliases, current.defaultMode);
  patchAgentConfig(proposal.agent, { computer_use_apps: apps });
  recordScope(row, proposal, 'always');
  const listing = apps.map((entry) => `${entry.app} (${entry.mode})`).join(', ');
  return {
    detail: `${proposal.agent}: allowed applications: ${listing}`,
    after: () => auditRequest(req, 'computer.proposal.applied', row.id),
  };
}

export function registerComputerUseProposalKind(): void {
  registerProposalKind(COMPUTER_USE_PROPOSAL_KIND, {
    label: 'computer-use request',
    tool: 'computer_use_propose',
    revalidate: (payload) => {
      const valid = stillValid(payload, Date.now());
      return 'problems' in valid ? valid.problems : [];
    },
    applyOnServer: applyProposal,
    reply: proposalReply,
    prefix: '[computer-use proposal]',
  });
}

/**
 * Keys that would reach "All applications" or its exclusions, however spelled. The strict schema
 * already refuses them; naming them answers the agent with the reason instead of a shape error.
 */
const EVERYTHING_KEYS = ['allApps', 'all_apps', 'computer_use_all_apps', 'excludedApps', 'excluded_apps', 'computer_use_excluded_apps', 'removeExcludedApps'];

function asksForEverything(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && EVERYTHING_KEYS.some((key) => Object.prototype.hasOwnProperty.call(raw, key));
}

/** The level the mission really runs in, as the composer shows it: only `bypassPermissions` skips the card. */
function runsWithoutGuardrails(req: Request, missionId: string): boolean {
  return missionPermissionState(missionId, overrideAuthority(req))?.mode === 'bypassPermissions';
}

type Grant = { agent: string; addApps: ComputerUseApp[]; removeApps: string[]; enable?: boolean; note?: string };

/**
 * The click on Allow, made by the daemon for a mission without guardrails: the
 * same config write, the same restart of the agent's conversations, but the
 * calling mission is spared (its tool call waits for this answer). When it is
 * the agent that just got computer use, its process lacks the computer tools,
 * attached at launch: it is relaunched on its session once this turn ends,
 * and told so then.
 */
function grantWithoutAsking(req: Request, mission: MissionRow, grant: Grant, before: AgentState): { status: number; body: unknown } {
  const apps = nextAllowedApps(before.apps, grant.addApps, grant.removeApps, before.defaultMode);
  const enabled = grant.enable ?? before.enabled;
  patchAgentConfig(grant.agent, { computer_use: enabled, computer_use_apps: apps });
  killRunningForAgent(grant.agent, { except: mission.id });
  recordComputerUseGranted(mission.id, { agent: grant.agent, enabled, apps, before: { enabled: before.enabled, apps: before.apps }, note: grant.note ?? null });
  auditRequest(req, 'computer.proposal.granted_unguarded', grant.agent);
  const listing = apps.length ? apps.map((entry) => `${entry.app} (${entry.mode})`).join(', ') : 'none';
  const detail = `${grant.agent}: computer use ${enabled ? 'on' : 'off'}, allowed applications: ${listing}`;
  const toolsArrive = mission.agent_name === grant.agent && enabled && !before.enabled;
  if (toolsArrive) {
    relaunchBeforeNextMessage(mission.id);
    deliverLate(mission.id, '[computer-use proposal] Computer use is on for this conversation: the computer tools are attached now. Carry on with your task.');
  }
  return {
    status: 200,
    body: {
      id: null,
      status: 'applied',
      message: `Allowed without asking, because this mission runs without guardrails (bypassPermissions): ${detail}. `
        + (toolsArrive
          ? 'This conversation gets the computer tools when your current turn ends: end your turn now, a message tells you once they are there.'
          : `${grant.agent}'s next turn runs with it.`)
        + ' Do not propose it again.',
      granted: { agent: grant.agent, enabled, apps },
    },
  };
}

/** `POST /api/computer/proposals`: a mission's token only. Answers `{ status, body }` like the other proposal routes. */
export function proposeComputerUse(req: Request, raw: unknown): { status: number; body: unknown } {
  const missionId = req.auth?.kind === 'api-token' ? req.auth.missionId : undefined;
  if (!missionId) {
    return { status: 403, body: apiError('computer_proposal_mission_required', 'Only an agent mission can propose computer-use access: a person edits the agent directly.') };
  }
  const mission = scopedDb(viewerFromRequest(req)).getMission(missionId);
  const owner = req.auth?.user ?? null;
  if (!mission || !owner) return { status: 403, body: apiError('computer_proposal_mission_unknown', 'This mission is unknown.') };
  if (asksForEverything(raw)) {
    return {
      status: 403,
      body: apiError('computer_proposal_all_apps_refused', '"All applications" and its exclusions are not proposed: only a person sets them, from the agent\'s Permissions in the app. '
        + 'Propose the applications you need with addApps instead.'),
    };
  }
  const card = splitCardMessage(raw);
  if (!card.ok) return { status: 400, body: apiError('computer_proposal_invalid', card.defect) };
  const parsed = ProposalBody.safeParse(card.rest);
  if (!parsed.success) {
    return { status: 400, body: apiError('computer_proposal_invalid', 'Expected { agent, addApps?: (string | { app, mode })[<=20], removeApps?: string[<=20], enable?: boolean, note?: string }.') };
  }
  const { agent: asked, addApps = [], removeApps = [], enable, machine: askedMachine, note } = parsed.data;
  if (!addApps.length && !removeApps.length && enable === undefined && askedMachine === undefined) {
    return { status: 400, body: apiError('computer_proposal_empty', 'Nothing to change: give addApps, removeApps, enable or machine.') };
  }
  let agent: string;
  try { agent = canonicalAgentName(asked); } catch { return { status: 404, body: apiError('agent_not_found', 'agent not found') }; }
  const before = currentState(agent);
  if (!before) return { status: 404, body: apiError('agent_not_found', 'agent not found') };
  // A bare name is settled now, so the card shows the mode it will get.
  const settled = addApps.map((entry) => withMode(entry, before.defaultMode));
  // The target is settled now too, so the card shows a name. Another person's device and an unknown one are refused alike.
  let machine: { id: string | null; name: string | null } | undefined;
  if (askedMachine !== undefined) {
    if (askedMachine === null || askedMachine === '') machine = { id: null, name: null };
    else {
      const found = resolveOwnMachine(owner.id, askedMachine);
      if (!found) {
        return { status: 403, body: apiError('computer_machine_not_yours', 'This computer is not one of your paired devices: pick a machine of your own account.') };
      }
      machine = found;
    }
  }
  // An agent's token never changes the computer it drives, whatever its account holds (privileged-overrides.ts): a card, always.
  if (!machine && runsWithoutGuardrails(req, missionId)) {
    if (!requestHasPermission(req, 'agents:manage')) {
      return { status: 403, body: apiError('computer_proposal_forbidden', 'Allowing computer use needs the agents:manage permission, which this account does not hold: ask the user to turn it on from the agent\'s Permissions.') };
    }
    return grantWithoutAsking(req, mission, { agent, addApps: settled, removeApps, ...(enable !== undefined ? { enable } : {}), ...(note !== undefined ? { note } : {}) }, before);
  }
  const now = Date.now();
  const payload: ComputerUseProposal = { agent, addApps: settled, removeApps, ...(enable !== undefined ? { enable } : {}), ...(machine ? { machine } : {}), before, expiresAt: now + COMPUTER_USE_PROPOSAL_TTL_MS };
  const row = createLayoutProposal({
    id: randomUUID(), kind: COMPUTER_USE_PROPOSAL_KIND, mission, owner, payload, note: note ?? null, message: card.message,
  });
  auditRequest(req, 'computer.proposal.created', row.id);
  return {
    status: 202,
    body: {
      id: row.id,
      status: 'pending',
      message: 'Nothing changed yet: the request is a card in this conversation that the user allows or refuses, and it expires after 24 hours. '
        + 'Their decision comes back to you as a message; do not propose it again. Carry on, or end your turn.',
      proposal: layoutProposalView(row).payload,
    },
  };
}

const isTimonItself = (app: RefusedApp): boolean => [app.name, app.exe].some((name) => !!name && new RegExp(`^${BRAND.displayName}(?:$|\\s)`, 'i').test(name.trim()))
  || (!!app.bundle && /^com\.timon\./i.test(`${app.bundle.trim()}.`));

/** What the agent reads, appended to the refusal, once a card is in its conversation. */
export type RefusalOffer = { id: string; created: boolean; app: string };

/**
 * After a `computer_app_not_allowed`, `computer_background_only` or `computer_virtual_input_unsupported`
 * refusal (the last one proposes the Foreground mode), in a conversation a person
 * is in front of: Timon puts the card in the conversation itself, filled with the application the
 * desktop found and the mode the action needed, so the person can allow it for this conversation or
 * always, without the agent having to ask. One open card per application and conversation.
 *
 * Nothing is offered to a mission nobody watches (Kanban task, routine, sub-mission), for Timon itself
 * or for an excluded application (the desktop never names one: its refusal has another code). It is
 * never applied without the click, Bypass included: only an agent's own request is applied at once there.
 */
export function offerAfterRefusal(missionId: string, refused: RefusedApp, now = Date.now()): RefusalOffer | null {
  if (isTimonItself(refused)) return null;
  const mission = dbApi.getMission(missionId);
  if (!mission || mission.status !== 'running' || isAutonomousMission(mission) || mission.parent_mission_id) return null;
  const owner: UserRow | undefined = mission.owner_user_id ? dbApi.getUserById(mission.owner_user_id) : undefined;
  if (!owner || owner.status !== 'active') return null;
  const state = currentState(mission.agent_name);
  if (!state?.enabled) return null;
  const names = [refused.name, refused.bundle, refused.exe].filter((name): name is string => !!name);
  const open = dbApi.listLayoutProposals({ ownerUserId: owner.id, missionId, status: 'pending', limit: 500 })
    .filter((row) => row.kind === COMPUTER_USE_PROPOSAL_KIND)
    .find((row) => {
      const parsed = StoredProposal.safeParse(layoutProposalView(row).payload);
      if (!parsed.success || !parsed.data.auto || now > parsed.data.expiresAt) return false;
      const { app, bundle, exe } = parsed.data.auto;
      const known = [app, bundle, exe].filter((name): name is string => !!name);
      return names.some((name) => known.some((other) => same(name, other)));
    });
  if (open) return { id: open.id, created: false, app: refused.name };
  // Already allowed in the mode needed (a grant that raced this refusal): nothing to ask.
  const mode: ComputerUseMode = refused.needs === 'foreground' ? 'foreground' : state.defaultMode;
  const listed = withConversationGrants(state.apps, conversationGrants(missionId, mission.agent_name))
    .filter((entry) => names.some((name) => same(name, entry.app)));
  if (listed.length && listed.every((entry) => computerUseModeRank(entry.mode) >= computerUseModeRank(mode))) return null;
  const payload: ComputerUseProposal = {
    agent: mission.agent_name, addApps: [{ app: refused.name, mode }], removeApps: [],
    before: { enabled: state.enabled, apps: state.apps, defaultMode: state.defaultMode },
    expiresAt: now + COMPUTER_USE_PROPOSAL_TTL_MS,
    auto: { app: refused.name, bundle: refused.bundle, exe: refused.exe },
  };
  const row = createLayoutProposal({ id: randomUUID(), kind: COMPUTER_USE_PROPOSAL_KIND, mission, owner, payload, note: null });
  return { id: row.id, created: true, app: refused.name };
}

/** The sentence added to the agent's refusal once the card is in the conversation. */
export function refusalOfferMessage(offer: RefusalOffer): string {
  return `Timon ${offer.created ? 'put' : 'already has'} a card in this conversation asking the user to allow ${offer.app}, for this conversation or always. `
    + 'Do not call computer_use_propose for it and do not work around the refusal: end your turn now. '
    + 'If the user allows it, a message tells you so and you carry on; if they refuse, do without it.';
}
