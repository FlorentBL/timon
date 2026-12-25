/**
 * A project's default Kanban pipeline: the one its new tasks and series start
 * in when nobody names one. The setting is the project's (one optional id on
 * its row), never the pipeline's.
 *
 * Where a pipeline is not named, the order is: what the caller names, then
 * the project's default, then the account's saved default plan, then `full`.
 * The default is a fallback, never a lock: a pilot or a person may still pick
 * another. It is judged each time it would apply, against the account the
 * work is for and the project it runs in (slice 11's availability by agent
 * types): one that stopped being usable (deleted, not seen by that account,
 * an agent type left without an agent) is skipped, with the reason, and the
 * next fallback applies. Nothing blocks on it.
 *
 * Only roots read it: the tasks the daemon creates inside a chain (iterations,
 * review, merge, doc, finishing tasks, repairs) keep their chain's pipeline.
 */
import { dbApi, type DbViewer } from './db.js';
import { getKanbanPipeline, getKanbanPipelineForAccount } from './kanban-pipelines.js';
import type { PipelineDefinition } from './pipeline-definition.js';
import { isBuiltinPipelineId } from './pipeline-modes.js';
import { describePipelineUnavailable, pipelineProjectFor, pipelineUnavailable, type PipelineUnavailable } from './pipeline-step-runner.js';

/** Why the project's default cannot be used: gone or not seen by the account,
 *  the grouped merge (which gathers a whole job, never a default), or a step
 *  no agent of the project can run. */
export type ProjectDefaultRefusal =
  | { pipeline: string; reason: 'not_found' }
  | { pipeline: string; reason: 'grouped' }
  | { pipeline: string; reason: 'unavailable'; unavailable: PipelineUnavailable };

/** The project's default as it applies: `pipeline` when usable, else the refusal
 *  (both null when the project names none). */
export type ProjectDefaultPipeline = { pipeline: string | null; refusal: ProjectDefaultRefusal | null };

/** A pipeline as the account the work is for sees it, null when it does not. */
export type PipelineLookup = (id: string) => PipelineDefinition | null;

/** The lookup of the account `ownerUserId` (null: a single-user install). */
export function accountPipelineLookup(ownerUserId: string | null): PipelineLookup {
  return (id) => {
    try { return getKanbanPipelineForAccount(id, ownerUserId)?.definition ?? null; } catch { return null; }
  };
}

/** The lookup of a request's viewer: what the person or agent writing the setting sees. */
export function viewerPipelineLookup(viewer: DbViewer | null | undefined): PipelineLookup {
  return (id) => getKanbanPipeline(id, viewer)?.definition ?? null;
}

/** A pipeline id as a caller writes it: the shape of `pipeline-definition.ts`. */
const PIPELINE_ID = /^[a-z][a-z0-9_-]{0,39}$/;

/** Why `raw` may not be written as the project's default, or null. An id is
 *  judged for the writer and the project; clearing (null, or an empty string)
 *  always passes. `not_found`: no such project. */
export function defaultPipelineWriteRefusal(
  project: string,
  raw: unknown,
  see: PipelineLookup,
): { code: 'invalid' | 'not_found'; message: string } | null {
  const slug = projectRowSlug(project);
  if (!slug) return { code: 'not_found', message: `unknown project: "${project}"` };
  if (raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !PIPELINE_ID.test(raw)) {
    return { code: 'invalid', message: 'default_pipeline: a pipeline id, or null to clear it' };
  }
  const refusal = defaultPipelineRefusal(raw, slug, see);
  return refusal ? { code: 'invalid', message: `default_pipeline refused: ${describeDefaultRefusal(refusal)}` } : null;
}

/** Writes what `defaultPipelineWriteRefusal` let through; returns what is stored. */
export function writeDefaultPipeline(project: string, raw: string | null): string | null {
  const slug = projectRowSlug(project);
  const value = raw === '' ? null : raw;
  if (slug) dbApi.setProjectDefaultPipeline(slug, value);
  return slug ? value : null;
}

/** The project's row slug as stored: the name given, else its lower case. */
export function projectRowSlug(project: string | null | undefined): string | null {
  if (!project) return null;
  for (const slug of [project, project.toLowerCase()]) if (dbApi.getProjectRow(slug)) return slug;
  return null;
}

/** The id the project stores, whether or not it is usable now. */
export function storedDefaultPipeline(project: string | null | undefined): string | null {
  const slug = projectRowSlug(project);
  return slug ? dbApi.getProjectRow(slug)?.default_pipeline ?? null : null;
}

/** Why `id` cannot be the default of `project` for the account `see` reads as, or null. */
export function defaultPipelineRefusal(id: string, project: string, see: PipelineLookup): ProjectDefaultRefusal | null {
  if (id === 'code-group') return { pipeline: id, reason: 'grouped' };
  if (isBuiltinPipelineId(id)) return null;
  const definition = see(id);
  if (!definition) return { pipeline: id, reason: 'not_found' };
  const unavailable = pipelineUnavailable(definition, pipelineProjectFor(definition, project));
  return unavailable ? { pipeline: id, reason: 'unavailable', unavailable } : null;
}

/** The project's default for the account `see` reads as: usable, refused, or none. */
export function projectDefaultPipeline(project: string | null | undefined, see: PipelineLookup): ProjectDefaultPipeline {
  const slug = projectRowSlug(project);
  const id = slug ? dbApi.getProjectRow(slug)?.default_pipeline ?? null : null;
  if (!slug || !id) return { pipeline: null, refusal: null };
  const refusal = defaultPipelineRefusal(id, slug, see);
  return refusal ? { pipeline: null, refusal } : { pipeline: id, refusal: null };
}

/** The refusal in one English sentence, for an error or a log. */
export function describeDefaultRefusal(refusal: ProjectDefaultRefusal): string {
  if (refusal.reason === 'not_found') return `the pipeline "${refusal.pipeline}" does not exist, or this account cannot use it`;
  if (refusal.reason === 'grouped') return 'code-group gathers a whole job in one merge and cannot be a project\'s default';
  return `the pipeline "${refusal.pipeline}" is ${describePipelineUnavailable(refusal.unavailable)}`;
}

/** The projects whose stored default is each pipeline, by pipeline id, slugs
 *  sorted: told on the Pipelines page and before a deletion. */
export function projectsByDefaultPipeline(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const row of dbApi.listProjectRows()) {
    if (!row.default_pipeline) continue;
    out.set(row.default_pipeline, [...(out.get(row.default_pipeline) ?? []), row.slug]);
  }
  return out;
}
