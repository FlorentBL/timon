/**
 * The refusals a task's fields get before any write, shared by the HTTP routes
 * (`routes.ts`) and the plugin facade (`plugins/tasks-facade.ts`): a task a
 * plugin creates must be refused for exactly what an agent's is.
 *
 * Extracted verbatim from `createTaskFromBody` and `PUT /api/tasks/:id`; each
 * returns the refusal text, `null` when the value is acceptable. They refuse
 * rather than guess — a value left unrecognised used to be dropped silently
 * at dispatch (a review that never ran, a backend that fell back to the
 * agent's default).
 */
import { asBackendName, backendCatalog } from '../../backends/index.js';
import { TASK_LANDINGS, dbApi, type DbViewer } from '../../db.js';
import { isBuiltinPipelineId, PIPELINES } from '../../pipeline-modes.js';
import { getKanbanPipeline } from '../../kanban-pipelines.js';
import { visibleProjectSlugs } from '../../users/project-access.js';
import { parsePlanGroup } from '../../series-service.js';

/** A group of volets is a label: non-empty, bounded, never interpreted. */
export function planGroupRefusal(planGroup: unknown): string | null {
  const parsed = parsePlanGroup(planGroup);
  return parsed.ok ? null : parsed.error;
}

/** An unknown pipeline would silently disable the review. Built-ins only:
 *  the plugin facade's contract names the three built-in modes, and a plugin
 *  never picks a pipeline an account wrote. */
export function pipelineRefusal(pipeline: string | null | undefined): string | null {
  if (pipeline != null && !(PIPELINES as readonly string[]).includes(pipeline)) {
    return `invalid pipeline "${pipeline}" (expected: ${PIPELINES.join(' | ')})`;
  }
  return null;
}

/**
 * The pipeline of a task created through the API (`POST /api/tasks`, the
 * promotion of an idea): a built-in, or a Kanban pipeline the creator sees
 * (`kanban-pipelines.ts`). Unknown and invisible are refused alike, so an id
 * cannot be probed. `definitionFor` runs an unknown id as `full`: that is a
 * fallback for old rows, never a choice a creator may make.
 *
 * The refused value is not repeated: unlike a built-in name, a user pipeline
 * id is free text the caller typed.
 */
export function taskPipelineRefusal(pipeline: string | null | undefined, viewer: DbViewer | null | undefined): string | null {
  if (pipeline == null || isBuiltinPipelineId(pipeline)) return null;
  if (getKanbanPipeline(pipeline, viewer)) return null;
  return `unknown pipeline (expected: ${PIPELINES.join(' | ')}, or the id of a Kanban pipeline you can see: timon task pipeline list)`;
}

/**
 * `landing` names the task that ends a job on its branch: `pr` opens the
 * pull request, `local` merges the branch into its local target. A `merge`
 * task, the only kind with a worktree of its own on the job's branch.
 * Elsewhere it would be read by nothing.
 */
export function landingRefusal(landing: string | null | undefined, type: string | undefined): string | null {
  if (landing == null || landing === '') return null;
  if (!(TASK_LANDINGS as readonly string[]).includes(landing)) {
    return `invalid landing "${landing}" (expected: ${TASK_LANDINGS.join(' | ')})`;
  }
  if (type !== 'merge') return `landing "${landing}" is only for a merge task (type "merge")`;
  return null;
}

/**
 * An unknown backend would be silently dropped at dispatch (`asBackendName`
 * returns null) and the task would start on the agent's config. Same guard for the
 * fallback, plus the 'none' sentinel (= "no automatic fallback for this task").
 */
export function backendRefusal(
  body: { backend_override?: string | null; fallback_backend_override?: string | null },
): string | null {
  if (body.backend_override != null && !asBackendName(body.backend_override)) {
    return `unknown backend "${body.backend_override}" `
      + `(available: ${backendCatalog().map((b) => b.id).join(' | ')})`;
  }
  if (
    body.fallback_backend_override != null &&
    body.fallback_backend_override !== 'none' &&
    !asBackendName(body.fallback_backend_override)
  ) {
    return `unknown fallback_backend_override "${body.fallback_backend_override}" `
      + `(available: none | ${backendCatalog().map((b) => b.id).join(' | ')})`;
  }
  return null;
}

/**
 * An unknown slug would resolve no role: the task would start without chaining.
 * The projects it lists are the ones `viewer` may see: a member of X does not
 * learn the name of Y from a typo.
 */
export function projectRefusal(project: string | null | undefined, viewer?: DbViewer | null): string | null {
  if (project != null && project !== '' && !dbApi.getProjectRow(project)) {
    const visible = visibleProjectSlugs(viewer);
    const known = dbApi.listProjectRows().map((p) => p.slug).filter((slug) => !visible || visible.has(slug));
    return `unknown project "${project}" (known: ${known.join(' | ') || '(none)'})`;
  }
  return null;
}

export { isPlausibleGitRef } from '../../task-git.js';
