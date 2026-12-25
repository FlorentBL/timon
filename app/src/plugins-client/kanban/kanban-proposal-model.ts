/**
 * A Kanban pipeline or step template an agent proposes
 * (`kanban_pipeline_propose`, `kanban_step_propose`), as the card in the
 * conversation reads it. Mirror of the payload the daemon stores
 * (`orchestrator/src/plugins-bundled/kanban/kanban-proposals.ts`): the two
 * packages are separate, no import possible. Pure: tested without a DOM.
 *
 * The daemon checked the proposal as a save would and stores it on the
 * person's click; the card only shows it, compares a change with the current
 * version, and hands it to the editor unsaved.
 */
import type { KanbanPipelineView, PipelineLanding, PipelineStepView } from './pipeline-types';
import type { StepTemplateBody, StepTemplateView } from './step-library-api';

export const KANBAN_PIPELINE_PROPOSAL_KIND = 'kanban-pipeline';
export const KANBAN_STEP_PROPOSAL_KIND = 'kanban-step';

type Definition = { id: string; name: string; version: number; steps: PipelineStepView[]; landing?: PipelineLanding };

export type PipelineProposal = {
  target: 'pipeline';
  op: 'create' | 'update';
  /** The stored pipeline a change is about; null for a new one. */
  id: string | null;
  baseVersion: number | null;
  /** When the stored pipeline was created: one deleted and created again under its id is another one. */
  baseCreatedAt: number | null;
  proposed: Definition;
  before: Definition | null;
  /** The steps through which the daemon would write on a remote. */
  remoteSteps: string[];
  rationale: string;
  expiresAt: number;
};

export type TemplateProposal = {
  target: 'step';
  op: 'create' | 'update';
  id: string | null;
  baseVersion: number | null;
  baseCreatedAt: number | null;
  proposed: StepTemplateView;
  before: StepTemplateView | null;
  rationale: string;
  expiresAt: number;
};

export type KanbanProposal = PipelineProposal | TemplateProposal;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function definition(value: unknown): Definition | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string' || !Array.isArray(value.steps)) return null;
  if (!value.steps.every((s) => isRecord(s) && typeof s.id === 'string' && typeof s.kind === 'string')) return null;
  return value as unknown as Definition;
}

function template(value: unknown): StepTemplateView | null {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return null;
  if (value.executor !== 'agent' && value.executor !== 'human') return null;
  return { output: {}, proof: [], capabilities: [], description: '', instructions: '', ...value } as unknown as StepTemplateView;
}

/** The stored payload of a card, or null when it is not one this build reads. */
export function parseKanbanProposal(raw: unknown): KanbanProposal | null {
  if (!isRecord(raw)) return null;
  const op: KanbanProposal['op'] | null = raw.op === 'create' ? 'create' : raw.op === 'update' ? 'update' : null;
  if (!op || typeof raw.expiresAt !== 'number') return null;
  const common = {
    op,
    id: typeof raw.id === 'string' ? raw.id : null,
    baseVersion: typeof raw.baseVersion === 'number' ? raw.baseVersion : null,
    baseCreatedAt: typeof raw.baseCreatedAt === 'number' ? raw.baseCreatedAt : null,
    rationale: typeof raw.rationale === 'string' ? raw.rationale : '',
    expiresAt: raw.expiresAt,
  };
  if (raw.target === 'pipeline') {
    const proposed = definition(raw.proposed);
    if (!proposed) return null;
    const remoteSteps = Array.isArray(raw.remoteSteps) ? raw.remoteSteps.filter((s): s is string => typeof s === 'string') : [];
    return { target: 'pipeline', ...common, proposed, before: definition(raw.before), remoteSteps };
  }
  if (raw.target === 'step') {
    const proposed = template(raw.proposed);
    if (!proposed) return null;
    return { target: 'step', ...common, proposed, before: template(raw.before) };
  }
  return null;
}

export function isExpired(proposal: Pick<KanbanProposal, 'expiresAt'>, now = Date.now()): boolean {
  return now > proposal.expiresAt;
}

/** The proposed pipeline as the canvas draws one. */
export function proposedPipelineView(proposal: PipelineProposal): KanbanPipelineView {
  return {
    id: proposal.proposed.id, name: proposal.proposed.name, version: proposal.proposed.version, builtin: false,
    steps: proposal.proposed.steps, owner_user_id: null, created_at: null, updated_at: null,
    ...(proposal.proposed.landing ? { landing: proposal.proposed.landing } : {}),
  };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export type PipelineDiff = { renamed: boolean; landing: boolean; added: string[]; removed: string[]; changed: string[] };

/** What a change does to a pipeline, step by step (by id), and to its landing. */
export function pipelineDiff(before: Pick<Definition, 'name' | 'steps' | 'landing'>, after: Pick<Definition, 'name' | 'steps' | 'landing'>): PipelineDiff {
  const old = new Map(before.steps.map((s) => [s.id, s]));
  const next = new Map(after.steps.map((s) => [s.id, s]));
  return {
    renamed: before.name !== after.name,
    landing: !same(before.landing ?? null, after.landing ?? null),
    added: after.steps.filter((s) => !old.has(s.id)).map((s) => s.id),
    removed: before.steps.filter((s) => !next.has(s.id)).map((s) => s.id),
    changed: after.steps.filter((s) => old.has(s.id) && !same(old.get(s.id), s)).map((s) => s.id),
  };
}

/** The fields of a template a change compares, in the order the card lists them. */
const TEMPLATE_FIELDS = [
  'name', 'icon', 'description', 'executor', 'kind', 'runner', 'assignee', 'instructions',
  'backend', 'model', 'fallbackBackend', 'fallbackModel', 'output', 'proof', 'capabilities',
] as const;
export type TemplateField = (typeof TEMPLATE_FIELDS)[number];

/** The fields a change of a template gives another value. */
export function templateDiff(before: StepTemplateView, after: StepTemplateView): TemplateField[] {
  return TEMPLATE_FIELDS.filter((key) => !same(before[key], after[key]));
}

/**
 * A step's or a template's fallback models as the card words them: null when
 * it inherits the agent's, "never switches" when it turns them off.
 */
export function fallbackLabel(choice: { fallbackBackend?: string; fallbackModel?: string }): { key: string; vars?: Record<string, string> } | null {
  if (choice.fallbackBackend === 'none') return { key: 'kanbanPipelines.proposal.fallbackNone' };
  if (!choice.fallbackBackend && !choice.fallbackModel) return null;
  return { key: 'kanbanPipelines.proposal.fallback', vars: { models: [choice.fallbackBackend, choice.fallbackModel].filter(Boolean).join(' · ') } };
}

/** What "Open in the editor" hands the pipelines page: a draft, never saved. */
export type PipelineHandoff = {
  target: 'pipeline';
  /** The stored pipeline it changes; null for a new one. */
  id: string | null;
  /** The version the change was made from: saving from another answers a conflict. */
  version: number;
  /**
   * When that stored pipeline was created. One deleted and created again
   * under the same id starts at version 1 again: the version alone does not
   * tell them apart, this does. Absent or null: nothing to compare.
   */
  baseCreatedAt?: number | null;
  name: string;
  steps: PipelineStepView[];
  /** The proposed landing; absent: the pipeline follows its project. */
  landing?: PipelineLanding;
};

export type TemplateHandoff = {
  target: 'step';
  id: string | null;
  /** As for a pipeline: the version a change was made from (null for a new one). */
  version: number | null;
  baseCreatedAt?: number | null;
  body: StepTemplateBody;
};

export type ProposalHandoff = PipelineHandoff | TemplateHandoff;

/** Whether the stored record a change names is no longer the one it was proposed against. */
export function baseReplaced(next: Pick<ProposalHandoff, 'baseCreatedAt'>, stored: { created_at: number | null }): boolean {
  return next.baseCreatedAt != null && stored.created_at !== next.baseCreatedAt;
}
