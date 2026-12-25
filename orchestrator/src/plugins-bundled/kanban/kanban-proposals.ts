/**
 * An agent proposes a Kanban pipeline or a step template; a person creates it.
 *
 * The maintainer's rule (07/12/2026): an agent never writes a Kanban pipeline
 * nor a step template (`kanban-pipeline-routes.ts` refuses every mission). It
 * PROPOSES one instead: a full definition, new or a change of a stored one
 * from a given version, with a short rationale. The proposal is checked as a
 * save would check it (schema, graph rules, the rights on the stored row,
 * the version), with nothing stored (`dryRun`), then becomes a card in the
 * mission's conversation through the shared layout-proposal mechanism
 * (`settings/layout-proposals.ts`, the one `widgets_propose` and
 * `computer_use_propose` use): its events, its notification, its decision
 * delivered to the agent.
 *
 * Accepting is a person's: the resolve route answers a browser only, and the
 * daemon writes inside the transaction that claims the card, as a save from
 * the editor would, with the person's own `kanban-pipelines:manage`, their
 * LLM override grid, and their name on the remote-writes record. A change
 * proposed against a version that moved meanwhile, or against a record
 * deleted and created again under its id, is refused (409); so is a proposal
 * past its delay. Nothing is stored as a pipeline before that click.
 *
 * The agent reads the outcome (pending, accepted, dismissed, expired) with
 * `GET /api/kanban/proposals/:id`, besides the message its decision sends.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import {
  dbApi, type DbViewer, type KanbanPipelineRow, type KanbanStepTemplateRow, type LayoutProposalRow, type LayoutProposalStatus, type MissionRow,
  type UserRow,
} from '../../db.js';
import type { PipelineDefinition } from '../../pipeline-definition.js';
import { isBuiltinTemplateId, parseTemplateRef } from '../../step-template-definition.js';
import { apiError } from '../../api-error.js';
import {
  createKanbanPipeline, getKanbanPipeline, KanbanPipelineError, remoteWritingSteps, updateKanbanPipeline, type KanbanPipelineIssue,
} from '../../kanban-pipelines.js';
import { createStepTemplate, getStepTemplate, updateStepTemplate } from '../../kanban-step-templates.js';
import { emitKanbanPipelineEvent } from '../../kanban-pipeline-events.js';
import { auditRequest } from '../../users/audit-actor.js';
import { isSessionAuth, requestHasPermission, viewerFromRequest } from '../../users/identity.js';
import { scopedDb } from '../../users/scoped-db.js';
import { writeOriginFromRequest } from '../../write-origin.js';
import { createLayoutProposal, layoutProposalView, registerProposalKind, type ProposalKind } from '../settings/layout-proposals.js';
import { splitCardMessage, type CardTool } from '../../chat-post.js';
import {
  describeIssues, KANBAN_PIPELINES_MANAGE, locatedIssues, writeOptions as pipelineWriteOptions,
} from './kanban-pipeline-routes.js';
import { writeOptions as stepWriteOptions } from './kanban-step-template-routes.js';

export const KANBAN_PIPELINE_PROPOSAL_KIND = 'kanban-pipeline';
export const KANBAN_STEP_PROPOSAL_KIND = 'kanban-step';
const KINDS: readonly string[] = [KANBAN_PIPELINE_PROPOSAL_KIND, KANBAN_STEP_PROPOSAL_KIND];

/** A card nobody answered for this long is no longer accepted: the agent proposes again. */
export const KANBAN_PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const KANBAN_PROPOSAL_RATIONALE_MAX = 500;

/** Where the outcome of an accepted proposal is kept for the agent to read. */
const RESULT_STORE = '@timon/kanban';
const resultKey = (id: string) => `proposal-result:${id}`;

type Problem = { code: string; message: string };
type Target = 'pipeline' | 'step';

/** What is stored with the card and shown on it. */
const StoredProposal = z.object({
  target: z.enum(['pipeline', 'step']),
  op: z.enum(['create', 'update']),
  /** The stored pipeline or template a change is about; null for a new one. */
  id: z.string().nullable(),
  /** The version a change was made from; null for a new one. */
  baseVersion: z.number().int().nullable(),
  /**
   * Which stored record that version was: a pipeline or template deleted and
   * created again under the same id starts at version 1 too, and a change
   * shown against the first must never apply to the second. `baseCreatedAt`
   * is what the editor compares (it reads no definition hash);
   * `baseFingerprint` (the creation date, the owner and the stored
   * definition) is what accepting checks.
   */
  baseCreatedAt: z.number().nullable(),
  baseFingerprint: z.string().nullable(),
  /** What accepting sends to the store, as a save from the editor would. */
  body: z.record(z.string(), z.unknown()),
  /** The definition or template as it would be stored, every default applied. */
  proposed: z.unknown(),
  /** The current version a change replaces: what the card compares with. */
  before: z.unknown().nullable(),
  /** A pipeline's steps through which the daemon would write on a remote. */
  remoteSteps: z.array(z.string()),
  /**
   * The step templates a pipeline proposal was pinned to (`<id>@<version>`,
   * as its body and its preview name them), each with the stored version it
   * was shown from (null for a built-in): accepting refuses a template
   * version deleted, or deleted and created again, since.
   */
  templates: z.array(z.object({ ref: z.string(), fingerprint: z.string().nullable() })).default([]),
  rationale: z.string(),
  expiresAt: z.number(),
});
export type KanbanProposal = z.infer<typeof StoredProposal>;

// ── What the agent sends ─────────────────────────────────────────────────────

const rationale = z.string().trim().min(1, 'say in a sentence why').max(KANBAN_PROPOSAL_RATIONALE_MAX);
const storedId = z.string().min(1).max(100);
const version = z.number().int().min(1);

const PipelineProposalBody = z.strictObject({
  /** A change of this stored pipeline; absent: a new one. */
  pipeline_id: storedId.optional(),
  version: version.optional(),
  id: z.unknown().optional(),
  name: z.unknown().optional(),
  steps: z.unknown().optional(),
  /** How the work lands; on a change, null removes it. The store judges it. */
  landing: z.unknown().optional(),
  rationale,
}).superRefine((b, ctx) => {
  if (b.pipeline_id !== undefined) {
    if (b.version === undefined) ctx.addIssue({ code: 'custom', path: ['version'], message: 'a change names the version it was made from' });
    if (b.id !== undefined) ctx.addIssue({ code: 'custom', path: ['id'], message: 'a change keeps the pipeline\'s id' });
    if (b.name === undefined && b.steps === undefined && b.landing === undefined) {
      ctx.addIssue({ code: 'custom', path: [], message: 'nothing to change: send name, steps and/or landing' });
    }
  } else {
    if (b.version !== undefined) ctx.addIssue({ code: 'custom', path: ['version'], message: 'only a change names a version (with pipeline_id)' });
    if (b.name === undefined) ctx.addIssue({ code: 'custom', path: ['name'], message: 'required' });
    if (b.steps === undefined) ctx.addIssue({ code: 'custom', path: ['steps'], message: 'required' });
  }
});

/** The template fields a proposal carries as they were sent: the store's schema judges them. */
const TEMPLATE_FIELDS = [
  'icon', 'description', 'executor', 'agentType', 'repository', 'passWhen', 'kind', 'runner', 'assignee', 'instructions',
  'backend', 'model', 'fallbackBackend', 'fallbackModel', 'output', 'proof', 'capabilities',
] as const;
const templateFields = Object.fromEntries(TEMPLATE_FIELDS.map((k) => [k, z.unknown().optional()])) as
  Record<(typeof TEMPLATE_FIELDS)[number], z.ZodOptional<z.ZodUnknown>>;

const StepProposalBody = z.strictObject({
  /** A change of this stored template; absent: a new one. */
  template_id: storedId.optional(),
  version: version.optional(),
  id: z.unknown().optional(),
  name: z.unknown().optional(),
  reset: z.unknown().optional(),
  ...templateFields,
  rationale,
}).superRefine((b, ctx) => {
  if (b.template_id !== undefined) {
    if (b.version === undefined) ctx.addIssue({ code: 'custom', path: ['version'], message: 'a change names the version it was made from' });
    if (b.id !== undefined) ctx.addIssue({ code: 'custom', path: ['id'], message: 'a change keeps the template\'s id' });
  } else {
    if (b.version !== undefined) ctx.addIssue({ code: 'custom', path: ['version'], message: 'only a change names a version (with template_id)' });
    if (b.reset !== undefined) ctx.addIssue({ code: 'custom', path: ['reset'], message: 'only a change resets fields' });
    if (b.name === undefined) ctx.addIssue({ code: 'custom', path: ['name'], message: 'required' });
  }
});

/** The keys a refusal may repeat: the bodies' own. Anything else is "(field)". */
const BODY_KEYS: ReadonlySet<string> = new Set([
  'pipeline_id', 'template_id', 'version', 'id', 'name', 'steps', 'landing', 'reset', 'rationale', ...TEMPLATE_FIELDS,
]);

function bodyIssues(error: z.ZodError): KanbanPipelineIssue[] {
  return error.issues.map((i) => {
    const path = i.path.map((p) => (typeof p === 'number' ? p : BODY_KEYS.has(String(p)) ? String(p) : '(field)'));
    // Never the unknown keys themselves: they are the caller's, and could be anything.
    if (i.code === 'unrecognized_keys') return { path, message: i.keys.length > 1 ? `${i.keys.length} unknown fields` : 'unknown field' };
    return { path, message: i.message };
  });
}

export type ProposeReply = { status: number; body: unknown };

/** A refusal with its error body (`apiError` called with a literal code, so the
 *  app's error-code check reads it) and, for a refused definition, its issues. */
function refusal(status: number, body: ReturnType<typeof apiError>, issues?: KanbanPipelineIssue[]): ProposeReply {
  return { status, body: issues ? { ...body, issues } : body };
}

/** Every string the caller sent, at any depth: what a refusal must not repeat. */
function sentStrings(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === 'string') into.add(value);
  else if (Array.isArray(value)) for (const v of value) sentStrings(v, into);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) sentStrings(v, into);
  return into;
}

/**
 * The store's issues as the proposing agent reads them: the paths (whose keys
 * the store already reduced to its schema's), and messages with every quoted
 * value the agent sent masked. The editor's messages quote a step id the
 * schema accepted, which is still the agent's: a proposal repeats none. The
 * alternatives of an enum (`"a"|"b"`) are the schema's, and stay.
 */
function valueFreeIssues(issues: readonly KanbanPipelineIssue[], sent: Set<string>): KanbanPipelineIssue[] {
  return issues.map((issue) => ({
    path: issue.path,
    message: issue.message.replace(/(?<!\|)"([^"]*)"(?!\|)/g, (quoted, inner: string) => (sent.has(inner) ? '"(value)"' : quoted)),
  }));
}

/** A store error as the proposing agent reads it: issues by path, never a value it sent. */
function storeRefusal(err: unknown, target: Target, op: 'create' | 'update', sent: Record<string, unknown>): ProposeReply {
  const what = target === 'pipeline' ? 'pipeline' : 'step template';
  if (err instanceof KanbanPipelineError) {
    switch (err.code) {
      case 'invalid': {
        // Never `err.message` nor the step labels of the routes: both repeat what was sent.
        const issues = valueFreeIssues(err.issues, sentStrings(sent));
        const detail = issues.length ? describeIssues(issues) : `the ${what} is refused`;
        const message = `invalid ${what}: ${detail}`;
        return refusal(400, apiError('kanban_proposal_invalid', message, { detail: message }), issues);
      }
      case 'not_found': return refusal(404, apiError('kanban_proposal_target_not_found', `no such ${what} for this account`));
      case 'forbidden':
        return refusal(403, apiError('kanban_proposal_target_read_only',
          `this ${what} cannot be changed: a built-in one is duplicated first, and another account's stays theirs`));
      case 'conflict':
        return op === 'update'
          ? refusal(409, apiError('kanban_proposal_conflict', `the ${what} is no longer at the version sent: read it again and propose from its current version`))
          : refusal(409, apiError('kanban_proposal_id_taken', `the ${what} id is already taken, or none is left for that name: propose another id`));
      // A dry run passes no model grid (the person's is checked on accepting),
      // so this is the store's own refusal: its message names the step.
      case 'denied': return refusal(403, apiError('kanban_proposal_denied', `the ${what} is refused for this account`));
    }
  }
  // Never the error's text: a parser may quote the body.
  const kind = err instanceof Error ? err.name : typeof err;
  console.error(`[kanban] Kanban proposal failed (${kind})`);
  return refusal(500, apiError('kanban_proposal_failed', 'the proposal could not be checked'));
}

/** The proposing mission and the account it acts for, or why not. */
function proposer(req: Request): { mission: MissionRow; owner: UserRow } | ProposeReply {
  const missionId = req.auth?.kind === 'api-token' ? req.auth.missionId : undefined;
  if (!missionId) {
    return refusal(403, apiError('kanban_proposal_mission_required',
      'Only an agent mission proposes a Kanban pipeline or step: a person writes it from the editor.'));
  }
  const mission = scopedDb(viewerFromRequest(req)).getMission(missionId);
  const owner = req.auth?.user ?? null;
  if (!mission || !owner) return refusal(403, apiError('kanban_proposal_mission_unknown', 'This mission has no account to propose to.'));
  return { mission, owner };
}

/**
 * The stored record a change is made from, as accepting checks it: the same
 * id and version are not enough, since a record deleted and created again
 * starts at version 1 again. Its creation date, owner and definition are.
 */
function fingerprint(row: Pick<KanbanPipelineRow | KanbanStepTemplateRow, 'created_at' | 'owner_user_id' | 'definition'>): string {
  return createHash('sha256').update(JSON.stringify([row.created_at, row.owner_user_id, row.definition])).digest('hex');
}

/**
 * What the person approves is what gets stored: every template reference of
 * the proposal's steps becomes the exact version its preview resolved
 * (`<id>@<version>`), so a template version published before the click
 * changes nothing. Returns the templates pinned, with the stored version each
 * one was shown from.
 */
function pinTemplates(body: Record<string, unknown>, definition: PipelineDefinition): KanbanProposal['templates'] {
  if (!Array.isArray(body.steps)) return [];
  const resolved = new Map(definition.steps.filter((s) => s.template !== undefined).map((s) => [s.id, s.template!]));
  body.steps = body.steps.map((step: unknown) => {
    if (!step || typeof step !== 'object' || Array.isArray(step)) return step;
    const s = step as Record<string, unknown>;
    const pinned = typeof s.id === 'string' && s.template !== undefined ? resolved.get(s.id) : undefined;
    return pinned === undefined ? step : { ...s, template: pinned };
  });
  const sent = new Set((body.steps as unknown[]).flatMap((s) => {
    const ref = s && typeof s === 'object' ? (s as { template?: unknown }).template : undefined;
    return typeof ref === 'string' ? [ref] : [];
  }));
  return [...sent].flatMap((ref): KanbanProposal['templates'] => {
    const parts = parseTemplateRef(ref);
    if (!parts) return [];
    if (isBuiltinTemplateId(parts.id)) return [{ ref, fingerprint: null }];
    const row = dbApi.getKanbanStepTemplate(parts.id, parts.version);
    return row ? [{ ref, fingerprint: fingerprint(row) }] : [];
  });
}

/**
 * A pinned template version that no longer resolves for the person who
 * accepts, or is no longer the stored version the card was shown from
 * (deleted and created again under its id): the card stays pending.
 */
function staleTemplates(proposal: KanbanProposal, viewer: DbViewer | null | undefined): { problems: Problem[] } | null {
  for (const { ref, fingerprint: shown } of proposal.templates) {
    const parts = parseTemplateRef(ref);
    const builtin = parts !== null && isBuiltinTemplateId(parts.id);
    const row = parts && !builtin ? dbApi.getKanbanStepTemplate(parts.id, parts.version) : undefined;
    const same = shown === null ? builtin : row !== undefined && fingerprint(row) === shown;
    if (!parts || !same || !getStepTemplate(parts.id, viewer, parts.version)) {
      return problem('stale_version',
        'a step template this pipeline was proposed with is no longer the version shown: ask the agent to propose it again');
    }
  }
  return null;
}

function pick(body: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
}

function record(input: {
  req: Request; mission: MissionRow; owner: UserRow; kind: string; proposal: KanbanProposal;
  /** The agent's `message`, posted right above the card. */
  message: string | null;
}): ProposeReply {
  const row = createLayoutProposal({
    id: randomUUID(), kind: input.kind, mission: input.mission, owner: input.owner, payload: input.proposal,
    note: input.proposal.rationale, message: input.message,
  });
  auditRequest(input.req, 'kanban_proposal.created', row.id);
  const what = input.proposal.target === 'pipeline' ? 'pipeline' : 'step template';
  return {
    status: 202,
    body: {
      id: row.id,
      status: 'pending',
      expires_at: input.proposal.expiresAt,
      message: `Nothing is stored yet: the ${what} is a card in this conversation that the user creates or dismisses, `
        + 'and it expires after 7 days. Their decision comes back to you as a message, and kanban_proposal_get reads it; '
        + 'do not propose it again. Carry on, or end your turn.',
      proposed: input.proposal.proposed,
    },
  };
}

/** `POST /api/kanban/pipeline-proposals`: a mission's token only. */
export function proposePipeline(req: Request, raw: unknown): ProposeReply {
  const who = proposer(req);
  if ('status' in who) return who;
  const card = splitCardMessage(raw);
  if (!card.ok) return refusal(400, apiError('kanban_proposal_invalid', `invalid proposal: ${card.defect}`, { detail: card.defect }));
  const parsed = PipelineProposalBody.safeParse(card.rest);
  if (!parsed.success) {
    const issues = bodyIssues(parsed.error);
    const message = `invalid proposal: ${describeIssues(issues)}`;
    return refusal(400, apiError('kanban_proposal_invalid', message, { detail: message }), issues);
  }
  const b = parsed.data;
  // As the proposing mission sees them: a pipeline it cannot read is not found.
  const viewer = viewerFromRequest(req);
  const sent = b as Record<string, unknown>;
  try {
    if (b.pipeline_id === undefined) {
      const body = pick(sent, ['id', 'name', 'steps', 'landing']);
      const proposed = createKanbanPipeline(body, viewer, { dryRun: true });
      // The id the card shows is the one stored: derived from the name now, it
      // could otherwise differ from the one derived at the person's click.
      body.id = proposed.definition.id;
      const templates = pinTemplates(body, proposed.definition);
      return record({
        req, ...who, message: card.message, kind: KANBAN_PIPELINE_PROPOSAL_KIND,
        proposal: {
          target: 'pipeline', op: 'create', id: null, baseVersion: null, baseCreatedAt: null, baseFingerprint: null, body,
          proposed: proposed.definition, before: null, templates,
          remoteSteps: remoteWritingSteps(proposed.definition).map((s) => s.id), rationale: b.rationale, expiresAt: Date.now() + KANBAN_PROPOSAL_TTL_MS,
        },
      });
    }
    const before = getKanbanPipeline(b.pipeline_id, viewer);
    const body = pick(sent, ['name', 'steps', 'landing', 'version']);
    const proposed = updateKanbanPipeline(b.pipeline_id, body, viewer, { dryRun: true });
    // The dry run found the row, readable and at the version sent.
    const base = dbApi.getKanbanPipeline(b.pipeline_id)!;
    const templates = pinTemplates(body, proposed.definition);
    return record({
      req, ...who, message: card.message, kind: KANBAN_PIPELINE_PROPOSAL_KIND,
      proposal: {
        target: 'pipeline', op: 'update', id: proposed.definition.id, baseVersion: b.version!,
        baseCreatedAt: base.created_at, baseFingerprint: fingerprint(base), body, proposed: proposed.definition, templates,
        before: before?.definition ?? null, remoteSteps: remoteWritingSteps(proposed.definition).map((s) => s.id),
        rationale: b.rationale, expiresAt: Date.now() + KANBAN_PROPOSAL_TTL_MS,
      },
    });
  } catch (err) {
    return storeRefusal(err, 'pipeline', b.pipeline_id === undefined ? 'create' : 'update', sent);
  }
}

/** `POST /api/kanban/step-proposals`: a mission's token only. */
export function proposeStepTemplate(req: Request, raw: unknown): ProposeReply {
  const who = proposer(req);
  if ('status' in who) return who;
  const card = splitCardMessage(raw);
  if (!card.ok) return refusal(400, apiError('kanban_proposal_invalid', `invalid proposal: ${card.defect}`, { detail: card.defect }));
  const parsed = StepProposalBody.safeParse(card.rest);
  if (!parsed.success) {
    const issues = bodyIssues(parsed.error);
    const message = `invalid proposal: ${describeIssues(issues)}`;
    return refusal(400, apiError('kanban_proposal_invalid', message, { detail: message }), issues);
  }
  const b = parsed.data;
  const viewer = viewerFromRequest(req);
  const sent = b as Record<string, unknown>;
  try {
    if (b.template_id === undefined) {
      const body = pick(sent, ['id', 'name', ...TEMPLATE_FIELDS]);
      const proposed = createStepTemplate(body, viewer, { dryRun: true });
      // As for a pipeline: the id shown on the card is the one stored.
      body.id = proposed.template.id;
      return record({
        req, ...who, message: card.message, kind: KANBAN_STEP_PROPOSAL_KIND,
        proposal: {
          target: 'step', op: 'create', id: null, baseVersion: null, baseCreatedAt: null, baseFingerprint: null, body,
          proposed: proposed.template, before: null,
          remoteSteps: [], templates: [], rationale: b.rationale, expiresAt: Date.now() + KANBAN_PROPOSAL_TTL_MS,
        },
      });
    }
    const before = getStepTemplate(b.template_id, viewer);
    const body = pick(sent, ['name', 'reset', 'version', ...TEMPLATE_FIELDS]);
    const proposed = updateStepTemplate(b.template_id, body, viewer, { dryRun: true });
    // The dry run found its latest version, readable and the one sent.
    const base = dbApi.getKanbanStepTemplate(b.template_id)!;
    return record({
      req, ...who, message: card.message, kind: KANBAN_STEP_PROPOSAL_KIND,
      proposal: {
        target: 'step', op: 'update', id: proposed.template.id, baseVersion: b.version!,
        baseCreatedAt: base.created_at, baseFingerprint: fingerprint(base), body, proposed: proposed.template,
        before: before?.template ?? null, remoteSteps: [], templates: [], rationale: b.rationale, expiresAt: Date.now() + KANBAN_PROPOSAL_TTL_MS,
      },
    });
  } catch (err) {
    return storeRefusal(err, 'step', b.template_id === undefined ? 'create' : 'update', sent);
  }
}

// ── Accepting ────────────────────────────────────────────────────────────────

function problem(code: string, message: string): { problems: Problem[] } {
  return { problems: [{ code, message }] };
}

function stillValid(payload: unknown, now: number): { problems: Problem[] } | { proposal: KanbanProposal } {
  const parsed = StoredProposal.safeParse(payload);
  if (!parsed.success) return problem('invalid_payload', 'the proposal is malformed');
  if (now > parsed.data.expiresAt) return problem('expired', 'this proposal expired: ask the agent to propose it again');
  return { proposal: parsed.data };
}

/** A store refusal at accept time, as the card's problems. */
function applyProblems(err: unknown, proposal: KanbanProposal): { problems: Problem[] } {
  const what = proposal.target === 'pipeline' ? 'pipeline' : 'step template';
  if (err instanceof KanbanPipelineError) {
    switch (err.code) {
      case 'conflict':
        return proposal.op === 'update'
          ? problem('stale_version', `the ${what} changed since the agent proposed this (${err.message}): ask it to propose again from the current version`)
          : problem('id_taken', `${err.message}: ask the agent to propose it again under another id`);
      case 'invalid': {
        const issues = proposal.target === 'pipeline' ? locatedIssues(err.issues, (proposal.body as { steps?: unknown }).steps) : err.issues;
        return problem('invalid', `invalid ${what}: ${issues.length ? describeIssues(issues) : err.message}`);
      }
      case 'denied': return problem('denied', err.message);
      case 'not_found': return problem('gone', `the ${what} no longer exists`);
      case 'forbidden': return problem('forbidden', err.message);
    }
  }
  throw err;
}

/**
 * Who may accept: a person signed in to the app (the resolve route already
 * refuses tokens; a paired device is refused here, as for an approval),
 * holding `kanban-pipelines:manage`. A refusal is the person's rights, not a
 * stale card: the route answers 403 before claiming anything.
 */
function whoAccepts(req: Request): Problem[] {
  if (!isSessionAuth(req.auth) || !req.auth.user) {
    return problem('forbidden', 'only a person signed in to the app creates a proposed Kanban pipeline or step').problems;
  }
  if (!requestHasPermission(req, KANBAN_PIPELINES_MANAGE)) {
    return problem('forbidden', `creating a Kanban pipeline or step needs the ${KANBAN_PIPELINES_MANAGE} permission`).problems;
  }
  return [];
}

/**
 * A change whose stored record is no longer the one it was shown against,
 * although its id and version match: deleted and created again since. Read
 * inside the claim's transaction, which the write that follows shares. A
 * version that moved, or a record gone, is the store's to say.
 */
function replacedBase(proposal: KanbanProposal): { problems: Problem[] } | null {
  if (proposal.op !== 'update' || proposal.id === null) return null;
  const row = proposal.target === 'pipeline' ? dbApi.getKanbanPipeline(proposal.id) : dbApi.getKanbanStepTemplate(proposal.id);
  if (!row || row.version !== proposal.baseVersion || fingerprint(row) === proposal.baseFingerprint) return null;
  const what = proposal.target === 'pipeline' ? 'pipeline' : 'step template';
  return problem('stale_version',
    `the ${what} this change was proposed for was deleted and created again since: ask the agent to propose it again from the current one`);
}

/**
 * Inside the claim: the person `whoAccepts` lets through (checked again here,
 * the claim's own guard) writes through the store as a save from the editor
 * would, under their own override grid. A refusal leaves the card pending.
 */
function accept(row: LayoutProposalRow, payload: unknown, req: Request) {
  const refused = whoAccepts(req);
  if (refused.length) return { problems: refused };
  const valid = stillValid(payload, Date.now());
  if ('problems' in valid) return valid;
  const { proposal } = valid;
  const viewer = viewerFromRequest(req);
  const replaced = replacedBase(proposal) ?? staleTemplates(proposal, viewer);
  if (replaced) return replaced;
  try {
    if (proposal.target === 'pipeline') {
      const opts = pipelineWriteOptions(req);
      const written = proposal.op === 'create'
        ? createKanbanPipeline(proposal.body, viewer, opts)
        : updateKanbanPipeline(proposal.id!, proposal.body, viewer, opts);
      const { id, version: v } = written.definition;
      dbApi.pluginKvSet(RESULT_STORE, resultKey(row.id), JSON.stringify({ id, version: v }));
      return {
        detail: proposal.op === 'create' ? `Kanban pipeline "${id}" created at version ${v}` : `Kanban pipeline "${id}" changed to version ${v}`,
        after: () => {
          auditRequest(req, `kanban_pipeline.${proposal.op}`, proposal.op === 'create' ? id : `${id} v${v}`);
          auditRequest(req, 'kanban_proposal.accepted', row.id);
          emitKanbanPipelineEvent({
            kind: proposal.op === 'create' ? 'kanban_pipeline_created' : 'kanban_pipeline_updated', pipeline: written, origin: writeOriginFromRequest(req),
          });
        },
      };
    }
    const opts = stepWriteOptions(req);
    const written = proposal.op === 'create'
      ? createStepTemplate(proposal.body, viewer, opts)
      : updateStepTemplate(proposal.id!, proposal.body, viewer, opts);
    const { id, version: v } = written.template;
    dbApi.pluginKvSet(RESULT_STORE, resultKey(row.id), JSON.stringify({ id, version: v }));
    return {
      detail: proposal.op === 'create' ? `step template "${id}" created at version ${v}` : `step template "${id}" changed to version ${v}`,
      after: () => {
        auditRequest(req, `kanban_step_template.${proposal.op}`, proposal.op === 'create' ? id : `${id} v${v}`);
        auditRequest(req, 'kanban_proposal.accepted', row.id);
      },
    };
  } catch (err) {
    return applyProblems(err, proposal);
  }
}

function replyFor(label: string) {
  return (status: LayoutProposalStatus, detail: string | null): string => {
    if (status === 'applied') return `The user accepted your ${label}: ${detail ?? 'it is stored'}. Do not propose it again.`;
    if (status === 'dismissed') return `The user dismissed your ${label}. Do not propose it again unless they ask for another one.`;
    return 'The proposal is a card in this conversation; the user creates or dismisses it. Do not propose it again.';
  };
}

function kind(label: string, prefix: string, tool: CardTool): ProposalKind {
  return {
    label,
    tool,
    authorize: whoAccepts,
    revalidate: (payload) => {
      const valid = stillValid(payload, Date.now());
      return 'problems' in valid ? valid.problems : [];
    },
    applyOnServer: accept,
    reply: replyFor(label),
    prefix,
  };
}

export function registerKanbanProposalKinds(): void {
  registerProposalKind(KANBAN_PIPELINE_PROPOSAL_KIND, kind('Kanban pipeline proposal', '[Kanban pipeline proposal]', 'kanban_pipeline_propose'));
  registerProposalKind(KANBAN_STEP_PROPOSAL_KIND, kind('Kanban step proposal', '[Kanban step proposal]', 'kanban_step_propose'));
}

// ── Reading the outcome ──────────────────────────────────────────────────────

export type KanbanProposalOutcome = 'pending' | 'accepted' | 'dismissed' | 'expired';

/** The proposal's outcome as the agent reads it; null when it is not a Kanban proposal. */
export function kanbanProposalOutcome(row: LayoutProposalRow, now = Date.now()) {
  if (!KINDS.includes(row.kind)) return null;
  const parsed = StoredProposal.safeParse(layoutProposalView(row).payload);
  const proposal = parsed.success ? parsed.data : null;
  let status: KanbanProposalOutcome = row.status === 'applied' ? 'accepted' : row.status === 'dismissed' ? 'dismissed' : 'pending';
  if (status === 'pending' && proposal && now > proposal.expiresAt) status = 'expired';
  let result: { id: string; version: number } | null = null;
  if (status === 'accepted') {
    try { result = JSON.parse(dbApi.pluginKvGet(RESULT_STORE, resultKey(row.id)) ?? 'null') as typeof result; } catch { result = null; }
  }
  return {
    id: row.id,
    kind: row.kind,
    mission_id: row.mission_id,
    status,
    target: proposal?.target ?? null,
    op: proposal?.op ?? null,
    target_id: proposal?.id ?? null,
    base_version: proposal?.baseVersion ?? null,
    created_at: row.created_at,
    expires_at: proposal?.expiresAt ?? null,
    decided_at: row.resolved_at,
    result,
  };
}
