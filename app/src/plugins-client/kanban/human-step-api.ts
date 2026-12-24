/**
 * A person's step through the app's same-origin proxy
 * (`app/api/ui/kanban/human-steps`), which forwards the session cookie only:
 * the daemon shows a step to its assignee or a superadmin and refuses every
 * token, so these calls work from a person's browser and nowhere else.
 */
import { apiErrorMessage } from '@/lib/api-error';
import type { HumanVerdict } from './human-step-form-model';
import type { PipelineOutputField } from './pipeline-types';

/** What the board's card and the task detail say of a person's step task.
 *  `root_title` is absent from an older daemon. */
export type AwaitingPerson = { id: string; step_id: string; deadline_at: number | null; can_answer: boolean; root_title?: string | null };

/** A closing comment of the chain; `task_id` only when the viewer can open the task. */
export type PreviousClosing = { task_id: string | null; comment: string };

/** A person's step as its assignee reads it (`HumanStepView` of the daemon). */
export type HumanStepView = {
  id: string;
  task_id: string;
  root_task_id: string;
  step_id: string;
  iteration: number;
  status: 'pending' | 'done' | 'timed_out';
  open: boolean;
  opened_at: number;
  deadline_at: number | null;
  closed_at: number | null;
  task_title: string | null;
  root_title: string | null;
  assignee_user_id: string | null;
  assignee_name: string | null;
  instructions: string;
  fields: Record<string, PipelineOutputField>;
  verdict: HumanVerdict | null;
  /** The code and review closings that led to the step; on a single step's read only. */
  previous?: { code: PreviousClosing | null; review: PreviousClosing | null };
};

/** A refusal of the form: a field the daemon names, never its value. */
export type HumanFormIssue = { path: (string | number)[]; message: string };

const BASE = '/api/ui/kanban/human-steps';

/**
 * The steps waiting for the signed-in person (every waiting one for a
 * superadmin). The assignee's own way in: a named assignee may not read the
 * chain's tasks, so the board's cards never show them their step.
 */
export async function listHumanSteps(): Promise<HumanStepView[] | null> {
  try {
    const res = await fetch(BASE, { cache: 'no-store' });
    if (!res.ok) return null;
    const steps = ((await res.json().catch(() => null)) as { steps?: unknown } | null)?.steps;
    return Array.isArray(steps) ? steps as HumanStepView[] : null;
  } catch {
    return null;
  }
}

export async function readHumanStep(id: string): Promise<{ ok: true; step: HumanStepView } | { ok: false; error: string; status: number }> {
  try {
    const res = await fetch(`${BASE}/${encodeURIComponent(id)}`, { cache: 'no-store' });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: apiErrorMessage(body, { status: res.status }), status: res.status };
    const step = (body as { step?: HumanStepView } | null)?.step;
    return step ? { ok: true, step } : { ok: false, error: apiErrorMessage(body, { status: res.status }), status: res.status };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), status: 0 };
  }
}

/**
 * Closes the step with what the person handed over. `closed`: it no longer
 * waits (answered already, past its deadline, its task moved): a 409.
 * `issues`: the form does not meet the contract (a 400), each naming its field.
 */
export async function closeHumanStep(id: string, output: Record<string, unknown>): Promise<
  | { ok: true; step: HumanStepView | null }
  | { ok: false; error: string; closed: boolean; issues: HumanFormIssue[] }
> {
  try {
    const res = await fetch(`${BASE}/${encodeURIComponent(id)}/close`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ output }),
    });
    const body: unknown = await res.json().catch(() => null);
    if (res.ok) return { ok: true, step: (body as { step?: HumanStepView } | null)?.step ?? null };
    const raw = (body as { issues?: unknown } | null)?.issues;
    const issues = Array.isArray(raw)
      ? raw.filter((i): i is HumanFormIssue => !!i && typeof i === 'object' && Array.isArray((i as HumanFormIssue).path) && typeof (i as HumanFormIssue).message === 'string')
      : [];
    return { ok: false, error: apiErrorMessage(body, { status: res.status }), closed: res.status === 409, issues };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), closed: false, issues: [] };
  }
}
