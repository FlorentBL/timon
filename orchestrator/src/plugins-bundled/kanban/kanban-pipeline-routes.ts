/**
 * The Kanban pipelines of an account (`kanban-pipelines.ts`): list, read,
 * create, change, duplicate, delete, under `/api/kanban/pipelines`.
 *
 * Not the legacy workflow templates of `/api/pipelines` (`pipelines.ts`): a
 * Kanban pipeline is what follows a task on its own (review, merge, doc), and
 * the two never share a route, a tool or a name.
 *
 * Authentication, declared by every route: an identity first (401), then
 *
 * - reading: `kanban:read`, which a mission token holds (an agent may look at
 *   the pipeline its chain follows); the list and the reads follow the owner
 *   rules of the core module, a pipeline someone else owns answering 404;
 * - writing: `kanban-pipelines:manage`, superadmin by default and delegable
 *   through a role. Never a mission's: the permission is outside the mission
 *   token cap, and a mission-bound token is refused here even when its
 *   lineage would resolve as a superadmin (a developer-owner mission), since a
 *   pipeline decides what runs unattended, models included. The daemon token
 *   is the operator's CLI and passes as the superadmin it is.
 *
 * The body is checked after the rights, so a refused caller learns nothing of
 * its shape. A refused definition answers 400 with every issue, each naming
 * its field by path and, for a step, the step's id (its index alone when the
 * id is what is refused); no message repeats a value or a key the caller
 * chose beyond an accepted id or a name, so a credential pasted into the
 * wrong field, an output key or an unknown property never travels back.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { dbApi } from '../../db.js';
import { isValidAgentName } from '../../agent-name.js';
import { pipelineProjectFor, pipelineUnavailable, taskPipelineAvailability, type PipelineUnavailable } from '../../pipeline-step-runner.js';
import type { PipelineDefinition } from '../../pipeline-definition.js';
import { apiError } from '../../api-error.js';
import { loadConfig } from '../../agent-config.js';
import { accountCrew } from '../../pipeline-crew.js';
import { taskProjectSlug } from '../../task-project.js';
import { projectDefaultPipeline, projectsByDefaultPipeline, viewerPipelineLookup } from '../../project-default-pipeline.js';
import {
  createKanbanPipeline, deleteKanbanPipeline, duplicateKanbanPipeline, getKanbanPipeline, KanbanPipelineError,
  listKanbanPipelines, updateKanbanPipeline, type KanbanPipeline, type KanbanPipelineIssue,
} from '../../kanban-pipelines.js';
import { emitKanbanPipelineEvent } from '../../kanban-pipeline-events.js';
import { readProjectAdjustment, unfitAdjustments } from '../../kanban-pipeline-adjustments.js';
import { listRegisteredProofs, listRegisteredStepKinds } from '../../kanban-step-registry.js';
import { auditRequest } from '../../users/audit-actor.js';
import { writeOriginFromRequest } from '../../write-origin.js';
import { isPrivilegedCaller, overrideAuthority, pipelineLlmRefusal, rejectOverride } from '../../users/privileged-overrides.js';
import type { KanbanPipelineWriteOptions } from '../../kanban-pipelines.js';
import { forbidden, rejectIfDenied, requireAuth, viewerFromRequest } from '../../users/identity.js';

/** The right that writes a Kanban pipeline (`users/permission-catalog.ts`). */
export const KANBAN_PIPELINES_MANAGE = 'kanban-pipelines:manage';

/** Identity and `kanban:read`; answers the refusal itself. */
export function readable(req: Request, res: Response): boolean {
  if (!requireAuth(req, res)) return false;
  return !rejectIfDenied(req, res, 'kanban:read');
}

/**
 * What a write judges beyond the shape: the backends the steps select, under
 * the writer's own override grid (`pipelineLlmRefusal`). `kanban-pipelines:manage`
 * is delegable apart from `agents:privileged-config`, so holding it must not
 * select a backend the task routes would refuse the same account.
 */
export function writeOptions(req: Request): KanbanPipelineWriteOptions {
  if (isPrivilegedCaller(req)) return {};
  const authority = overrideAuthority(req);
  return { authorize: (def) => pipelineLlmRefusal(def.steps, authority) };
}

/** Identity, not a mission, and `kanban-pipelines:manage`; answers the refusal
 *  itself. `what` names what is written, for the refusal. */
export function writable(req: Request, res: Response, what = 'a Kanban pipeline'): boolean {
  const auth = requireAuth(req, res);
  if (!auth) return false;
  if (auth.missionId != null) {
    forbidden(req, res, {
      kind: 'permission',
      permission: KANBAN_PIPELINES_MANAGE,
      reason: `a mission never writes ${what}`,
      hint: 'Propose it instead (kanban_pipeline_propose, kanban_step_propose): the user creates it from a card in the conversation.',
    });
    return false;
  }
  return !rejectIfDenied(req, res, KANBAN_PIPELINES_MANAGE);
}

type RouteIssue = KanbanPipelineIssue & { step?: string };

/**
 * The step id an issue's path points into, read from what the caller sent
 * (`steps.<i>`), so a person reads "step review" rather than an index. Only a
 * string id that the schema would accept is repeated: never a free value.
 */
function stepIdAt(steps: unknown, index: unknown): string | undefined {
  if (!Array.isArray(steps) || typeof index !== 'number') return undefined;
  const step: unknown = steps[index];
  if (!step || typeof step !== 'object') return undefined;
  const id = (step as { id?: unknown }).id;
  // The step id rule of `pipeline-definition.ts`.
  return typeof id === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(id) ? id : undefined;
}

export function locatedIssues(issues: KanbanPipelineIssue[], steps: unknown): RouteIssue[] {
  return issues.map((issue) => {
    // When the id itself is what is refused (a duplicate, a reserved one),
    // the path's index locates the step: the id is not repeated.
    const step = issue.path[0] === 'steps' && issue.path[2] !== 'id' ? stepIdAt(steps, issue.path[1]) : undefined;
    return step ? { ...issue, step } : issue;
  });
}

export function describeIssues(issues: RouteIssue[]): string {
  return issues.map((issue) => {
    const where = issue.path.length ? issue.path.join('.') : '';
    const label = issue.step ? `step "${issue.step}" (${where})` : where;
    return label ? `${label}: ${issue.message}` : issue.message;
  }).join('; ');
}

/** The steps the caller sent, when it sent any: where an issue's index points. */
function sentSteps(body: unknown): unknown {
  return body && typeof body === 'object' ? (body as { steps?: unknown }).steps : undefined;
}

/** `steps`: where the indexes of the issues point (the body's, or the
 *  source's for a duplicate, which sends none). */
function answerError(req: Request, res: Response, err: unknown, steps: unknown): void {
  if (err instanceof KanbanPipelineError) {
    switch (err.code) {
      case 'denied':
        // Audited and answered as the task routes answer the same override.
        rejectOverride(req, res, 'kanban_pipeline.override_denied', null, err.message);
        return;
      case 'invalid': {
        const issues = locatedIssues(err.issues, steps);
        const detail = issues.length ? describeIssues(issues) : err.message;
        // `issues` beside the translated body: `params` carries scalars only.
        res.status(400).json({ ...apiError('kanban_pipeline_invalid', `invalid pipeline: ${detail}`, { detail }), issues });
        return;
      }
      case 'not_found':
        res.status(404).json(apiError('kanban_pipeline_not_found', 'Kanban pipeline not found'));
        return;
      case 'forbidden':
        res.status(403).json(apiError('kanban_pipeline_read_only', err.message, { detail: err.message }));
        return;
      case 'conflict':
        res.status(409).json(apiError('kanban_pipeline_conflict', err.message, { detail: err.message }));
        return;
    }
  }
  // Neither answered nor logged as text: an unexpected failure may quote the
  // body or a stored definition (a parser, a constraint). Its class is enough
  // to know where to look.
  const kind = err instanceof Error ? err.name : typeof err;
  console.error(`[kanban] Kanban pipeline request failed (${kind})`);
  res.status(500).json(apiError('kanban_pipeline_failed', 'the Kanban pipeline request failed'));
}

/** What a pipeline answers as: the definition and who owns it. */
function view(pipeline: KanbanPipeline) {
  return { ...pipeline.definition, builtin: pipeline.builtin, owner_user_id: pipeline.owner_user_id,
    created_at: pipeline.created_at, updated_at: pipeline.updated_at };
}

/** A project slug as the query names it; anything else is not read. */
const projectQuery = z.string().max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
/** An agent name as the query names it; anything else is not read. */
const agentQuery = z.string().max(200).refine(isValidAgentName);

/**
 * The project `?project=` names, when it is one the daemon knows. Anything
 * else reads as no project.
 */
function projectOf(req: Request): string | null {
  const parsed = projectQuery.safeParse(req.query.project);
  if (!parsed.success) return null;
  for (const slug of [parsed.data, parsed.data.toLowerCase()]) if (dbApi.getProjectRow(slug)) return slug;
  return null;
}

/** The project of the agent `?agent=` names, as a task created on it would get; null otherwise. */
function agentProjectOf(req: Request): string | null {
  const agent = agentQuery.safeParse(req.query.agent);
  if (!agent.success) return null;
  try { return taskProjectSlug({}, loadConfig(agent.data)); } catch { return null; }
}

/**
 * How the list judges each pipeline, or null when it is not asked to:
 * - `?agent=<name>` (and `?project=` when the task names one): as
 *   POST /api/tasks judges a task created on that agent
 *   (`taskPipelineAvailability`), its own project or none included;
 * - `?project=<slug>` alone: against that project.
 * The list then says, for each pipeline, why it cannot run (`unavailable`).
 */
function availabilityJudge(req: Request): ((def: PipelineDefinition) => PipelineUnavailable | null) | null {
  const project = projectOf(req);
  const agent = agentQuery.safeParse(req.query.agent);
  if (agent.success) return (def) => taskPipelineAvailability(def, project, agent.data).unavailable;
  if (project) return (def) => pipelineUnavailable(def, pipelineProjectFor(def, project));
  return null;
}

function idParam(req: Request): string {
  return String(req.params.id ?? '');
}

/**
 * The step kinds and proofs plugins provide now (`kanban-step-registry.ts`),
 * for the editor: their declarations only, never their functions. A field's
 * vocabulary is the closed one of the definitions, so the editor draws it
 * itself, never from plugin HTML.
 */
function extensionsView() {
  return {
    kinds: listRegisteredStepKinds().map((k) => ({
      kind: k.kind, plugin_id: k.pluginId, plugin_version: k.pluginVersion, label: k.label,
      description: k.description ?? null, scope: k.scope, config_fields: k.configFields,
      output_fields: k.outputFields, proofs: k.proofs, writes_remote: k.writesRemote,
    })),
    proofs: listRegisteredProofs().map((p) => ({
      proof: p.proof, plugin_id: p.pluginId, plugin_version: p.pluginVersion, label: p.label,
      description: p.description ?? null, field_type: p.fieldType, settings_fields: p.settingsFields,
    })),
  };
}

export function registerKanbanPipelineRoutes(app: Router): void {
  // Auth: identity and `kanban:read`, as reading a pipeline. A path of its
  // own, never under `/api/kanban/pipelines/`, where it would shadow an id.
  app.get('/api/kanban/pipeline-extensions', (req, res) => {
    if (!readable(req, res)) return;
    res.json(extensionsView());
  });

  app.get('/api/kanban/pipelines', (req, res) => {
    if (!readable(req, res)) return;
    const judge = availabilityJudge(req);
    const defaults = projectsByDefaultPipeline();
    // `?project=` (or the project of `?agent=`): its default pipeline, as a
    // task created there without one would start in it, or why it would not.
    const named = projectOf(req);
    const project = named ?? agentProjectOf(req);
    const viewer = viewerFromRequest(req);
    const projectDefault = project ? projectDefaultPipeline(project, viewerPipelineLookup(viewer)) : null;
    res.json({
      pipelines: listKanbanPipelines(viewer).map((pipeline) => {
        const unavailable = judge ? judge(pipeline.definition) : null;
        const shown = { ...view(pipeline), default_for: defaults.get(pipeline.definition.id) ?? [] };
        // `?project=`: who would run each step there, as the planner card shows it.
        const withCrew = named
          ? { ...shown, crew: accountCrew(pipeline.definition, pipelineProjectFor(pipeline.definition, named), viewer?.id ?? null) }
          : shown;
        return unavailable ? { ...withCrew, unavailable } : withCrew;
      }),
      ...(projectDefault && (projectDefault.pipeline || projectDefault.refusal) ? { project_default: projectDefault } : {}),
    });
  });

  app.get('/api/kanban/pipelines/:id', (req, res) => {
    if (!readable(req, res)) return;
    const found = getKanbanPipeline(idParam(req), viewerFromRequest(req));
    if (!found) { res.status(404).json(apiError('kanban_pipeline_not_found', 'Kanban pipeline not found')); return; }
    const pipeline = { ...view(found), default_for: projectsByDefaultPipeline().get(found.definition.id) ?? [] };
    // `?project=`: how that project adjusted it, and the definition its chains
    // start from there (null while the adjustment no longer fits).
    const project = found.builtin ? null : projectOf(req);
    if (!project) { res.json({ pipeline }); return; }
    const { effective, ...adjustment } = readProjectAdjustment(project, found.definition.id, viewerFromRequest(req));
    res.json({ pipeline, adjustment, effective });
  });

  app.post('/api/kanban/pipelines', (req, res) => {
    if (!writable(req, res)) return;
    try {
      // The body goes through the strict schema of the core module
      // (`kanbanPipelineCreateSchema`): an unknown field is refused, by name.
      const created = createKanbanPipeline(req.body, viewerFromRequest(req), writeOptions(req));
      auditRequest(req, 'kanban_pipeline.create', created.definition.id);
      emitKanbanPipelineEvent({ kind: 'kanban_pipeline_created', pipeline: created, origin: writeOriginFromRequest(req) });
      res.status(201).json({ pipeline: view(created) });
    } catch (err) {
      answerError(req, res, err, sentSteps(req.body));
    }
  });

  app.patch('/api/kanban/pipelines/:id', (req, res) => {
    if (!writable(req, res)) return;
    try {
      const updated = updateKanbanPipeline(idParam(req), req.body, viewerFromRequest(req), writeOptions(req));
      auditRequest(req, 'kanban_pipeline.update', `${updated.definition.id} v${updated.definition.version}`);
      emitKanbanPipelineEvent({ kind: 'kanban_pipeline_updated', pipeline: updated, origin: writeOriginFromRequest(req) });
      // The projects whose adjustment the new version no longer fits: kept,
      // and told to whoever changed it, never dropped behind their back.
      const unfit = unfitAdjustments(updated.definition);
      res.json(unfit.length ? { pipeline: view(updated), adjustments_unfit: unfit } : { pipeline: view(updated) });
    } catch (err) {
      answerError(req, res, err, sentSteps(req.body));
    }
  });

  app.post('/api/kanban/pipelines/:id/duplicate', (req, res) => {
    if (!writable(req, res)) return;
    try {
      const copy = duplicateKanbanPipeline(idParam(req), req.body ?? {}, viewerFromRequest(req), writeOptions(req));
      auditRequest(req, 'kanban_pipeline.duplicate', `${idParam(req)} -> ${copy.definition.id}`);
      emitKanbanPipelineEvent({ kind: 'kanban_pipeline_created', pipeline: copy, origin: writeOriginFromRequest(req) });
      res.status(201).json({ pipeline: view(copy) });
    } catch (err) {
      answerError(req, res, err, getKanbanPipeline(idParam(req), viewerFromRequest(req))?.definition.steps);
    }
  });

  app.delete('/api/kanban/pipelines/:id', (req, res) => {
    if (!writable(req, res)) return;
    try {
      const before = getKanbanPipeline(idParam(req), viewerFromRequest(req));
      deleteKanbanPipeline(idParam(req), viewerFromRequest(req));
      auditRequest(req, 'kanban_pipeline.delete', idParam(req));
      if (before) emitKanbanPipelineEvent({ kind: 'kanban_pipeline_deleted', pipeline: before, origin: writeOriginFromRequest(req) });
      res.json({ ok: true, id: idParam(req) });
    } catch (err) {
      answerError(req, res, err, undefined);
    }
  });
}
