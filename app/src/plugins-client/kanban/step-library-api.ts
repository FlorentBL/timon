/**
 * The step library (reusable step templates) through the app's same-origin
 * proxy (`app/api/ui/kanban/steps`), which forwards the session cookie: the
 * daemon answers with the built-in templates and those the account may see,
 * and judges the rights to write (`kanban-pipelines:manage`).
 *
 * Mirror of the daemon's `step-template-definition.ts` and of the routes'
 * `view()` (`kanban-step-template-routes.ts`): the app never imports the
 * daemon's code.
 */
import { useEffect, useState } from 'react';
import { apiErrorMessage, responseErrorMessage } from '@/lib/api-error';
import { readIssues, type PipelineIssue } from './pipeline-edit-model';
import type {
  ChainStepKind, PassWhen, PipelineOutputField, PipelineStepAssignee, PipelineStepCapability, PipelineStepProof, StepRepository,
} from './pipeline-types';

/** Who runs a step made from the template. */
export type StepExecutor = 'agent' | 'human';

export type StepTemplateView = {
  id: string;
  name: string;
  version: number;
  builtin: boolean;
  icon?: string;
  description: string;
  executor: StepExecutor;
  /** An agent's step: the agent type that runs it (an agent role id). */
  agentType?: string;
  /** An agent type's step: what it does to the repository (the store fills the type's default). */
  repository?: StepRepository;
  /** An agent type's step: how it passes (the store fills what its proofs say). */
  passWhen?: PassWhen;
  /** Stored before agent types (and on a built-in): what the engine does with
   *  an agent's step. A template written now names its agent type instead. */
  kind?: ChainStepKind;
  /** Stored before agent types: the post it runs on, or the agent it names. */
  runner?: { role: string; agent?: string };
  /** A person's step: who it waits for. */
  assignee?: PipelineStepAssignee;
  instructions: string;
  backend?: string;
  model?: string;
  fallbackBackend?: string;
  fallbackModel?: string;
  output: Record<string, PipelineOutputField>;
  proof: PipelineStepProof[];
  capabilities: PipelineStepCapability[];
  owner_user_id: string | null;
  created_at: number | null;
  updated_at: number | null;
};

/** The fields a template is written with (`TEMPLATE_FIELDS` of the store). */
export type StepTemplateBody = Pick<StepTemplateView, 'name' | 'description' | 'executor' | 'instructions' | 'output' | 'proof'>
  & Partial<Pick<StepTemplateView, 'icon' | 'agentType' | 'repository' | 'passWhen' | 'kind' | 'runner' | 'assignee' | 'backend' | 'model'
    | 'fallbackBackend' | 'fallbackModel'>>;

/** The fields a change may take back to their default (`RESETTABLE_TEMPLATE_FIELDS`). */
export const RESETTABLE_TEMPLATE_FIELDS = [
  'icon', 'description', 'runner', 'assignee', 'instructions', 'backend', 'model', 'fallbackBackend', 'fallbackModel',
] as const;

const BASE = '/api/ui/kanban/steps';

export async function listStepTemplates(): Promise<{ ok: true; value: StepTemplateView[] } | { ok: false; error: string }> {
  try {
    const res = await fetch(BASE, { cache: 'no-store' });
    if (!res.ok) return { ok: false, error: await responseErrorMessage(res) };
    const body = (await res.json()) as { templates?: StepTemplateView[] };
    return { ok: true, value: Array.isArray(body.templates) ? body.templates : [] };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * What a write answers: the template as stored, or why not. `conflict`: it
 * changed elsewhere since it was read (a PATCH answering 409; a DELETE's 409
 * says the pipelines that still use it). `issues`: a refused template (400),
 * each naming its field.
 */
export type TemplateWrite =
  | { ok: true; value: StepTemplateView }
  | { ok: false; error: string; status: number; conflict: boolean; issues: PipelineIssue[] };

async function write(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<TemplateWrite> {
  try {
    const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const json: unknown = await res.json().catch(() => null);
    if (res.ok) {
      const template = (json as { template?: StepTemplateView } | null)?.template;
      if (template) return { ok: true, value: template };
    }
    return {
      ok: false,
      error: apiErrorMessage(json, { status: res.status }),
      status: res.status,
      conflict: method === 'PATCH' && res.status === 409,
      issues: res.status === 400 ? readIssues(json) : [],
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), status: 0, conflict: false, issues: [] };
  }
}

export function createStepTemplate(body: StepTemplateBody): Promise<TemplateWrite> {
  return write(BASE, 'POST', body);
}

/**
 * Saves a new version from the version it was read at. A field the draft no
 * longer has is reset to its default: the store keeps any field a change
 * leaves out, so an absent one is named rather than silently kept.
 */
/** `expectedCreatedAt`: the creation date of the template a draft opened from
 *  an agent's proposal was made from; one deleted and created again under its
 *  id since answers a conflict. */
export function updateStepTemplate(stored: StepTemplateView, draft: StepTemplateBody, expectedCreatedAt?: number): Promise<TemplateWrite> {
  const reset = RESETTABLE_TEMPLATE_FIELDS.filter((key) => stored[key] !== undefined && draft[key] === undefined);
  return write(`${BASE}/${encodeURIComponent(stored.id)}`, 'PATCH', {
    ...draft, version: stored.version, ...(reset.length ? { reset } : {}), ...(expectedCreatedAt !== undefined ? { expectedCreatedAt } : {}),
  });
}

export function duplicateStepTemplate(id: string, body: { name?: string } = {}): Promise<TemplateWrite> {
  return write(`${BASE}/${encodeURIComponent(id)}/duplicate`, 'POST', body);
}

export async function deleteStepTemplate(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(`${BASE}/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) return { ok: false, error: await responseErrorMessage(res) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The template's body as a write sends it: nothing the store sets. */
export function templateBody(t: StepTemplateView | StepTemplateBody): StepTemplateBody {
  const body: StepTemplateBody = {
    name: t.name, description: t.description, executor: t.executor, instructions: t.instructions,
    output: t.output, proof: t.proof,
  };
  for (const key of ['icon', 'agentType', 'repository', 'passWhen', 'kind', 'runner', 'assignee', 'backend', 'model', 'fallbackBackend', 'fallbackModel'] as const) {
    if (t[key] !== undefined) (body as Record<string, unknown>)[key] = t[key];
  }
  return body;
}

/** Does the draft differ from what was read? */
export function templateChanged(stored: StepTemplateView, draft: StepTemplateBody): boolean {
  return JSON.stringify(templateBody(stored)) !== JSON.stringify(templateBody(draft));
}

/**
 * The step library as the canvas's "+" offers it: read when `active`
 * becomes true (the menu opens), again each time. Empty while unread or
 * unreadable: the "+" then offers the built-in kinds only.
 */
export function useStepLibrary(active: boolean): StepTemplateView[] {
  const [templates, setTemplates] = useState<StepTemplateView[]>([]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void listStepTemplates().then((read) => { if (live && read.ok) setTemplates(read.value); });
    return () => { live = false; };
  }, [active]);
  return templates;
}
