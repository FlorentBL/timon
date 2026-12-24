/**
 * The task form's state and what it sends, apart from the DOM: the product's
 * form (`task-form.tsx`) and its tests share these rules, and a plugin that
 * replaces the form reads the same types from `@timon/ui` (`useTaskForm`).
 */

import type { PipelineUnavailable } from '@/plugins-client/kanban/pipeline-types';
import type { TaskApproval } from '@/lib/task-approval';
import type { AwaitingPerson } from '@/plugins-client/kanban/human-step-api';
import type { TaskRunBy } from '@/lib/task-runner';
import { effectivePermissionMode, offeredPermissionModes } from '@/lib/backends';
import type { PendingPermission } from '@/lib/kanban-card';

export type TaskType = 'code' | 'review' | 'merge' | 'research' | 'doc' | 'chore';

export type TaskStatus = 'PENDING' | 'IN_PROGRESS' | 'DONE' | 'BLOCKED';

/** The built-in pipelines; a code task may also name a pipeline of the
 *  person's own by its id (`/kanban/pipelines`). */
export type TaskPipeline = 'full' | 'code-self' | 'code-group';

/** The task a form edits, as the board and the agent pages hold it (the daemon's row). */
export type TaskFormSource = {
  id: string;
  title: string;
  description?: string | null;
  agent_name: string;
  status?: TaskStatus;
  priority: number;
  deps: string;
  /** Shown in the summary rail; a screen that does not know them shows no row. */
  created_at?: number | null;
  updated_at?: number | null;
  status_changed_at?: number | null;
  scheduled_at?: number | null;
  type?: TaskType;
  backend_override?: string | null;
  model_override?: string | null;
  fallback_backend_override?: string | null;
  fallback_model_override?: string | null;
  permission_mode_override?: string | null;
  extra_skills?: string | null;
  extra_mcp_servers?: string | null;
  extra_allowed_tools?: string | null;
  worktree_path?: string | null;
  branch_name?: string | null;
  pipeline?: string | null;
  todo_id?: number | null;
  /** Resolved by the daemon: what the task runs on when it carries no override. */
  effective_backend?: string | null;
  effective_model?: string | null;
  /** The agent that runs the task, or will, when it is not `agent_name` (#1109). */
  run_by?: TaskRunBy | null;
  attachment_count?: number;
  /** The report the agent closed the task with. */
  done_comment?: string | null;
  /** Why the task was blocked, as recorded by the daemon or the agent. */
  blocked_reason?: string | null;
  blocked_reason_code?: string | null;
  /** System cause of an interruption (`rate_limit`, `killed`, `timeout`, `crash`); `null` for a block the agent decided. */
  interrupted_reason?: string | null;
  mission_id?: string | null;
  /** The card a running task's mission waits on, as the task route reads it (TODO #1200). */
  pending_permission?: PendingPermission | null;
  /** The person's approval the task's chain waits for (`approved_by_human`). */
  awaiting_approval?: TaskApproval | null;
  /** What the step handed over through its contract, sent with a pending approval. */
  step_output?: Record<string, unknown> | null;
  /** A person's step waiting for its answer, and whether the viewer may give it. */
  awaiting_person?: AwaitingPerson | null;
};

/** What `POST /api/tasks` (creation) or `PUT /api/tasks/:id` (edition) receives from the form. */
export type TaskFormBody = {
  title: string;
  description: string;
  agent_name: string;
  priority: number;
  type: TaskType;
  deps: string[];
  scheduled_at: number | null;
  backend_override: string | null;
  model_override: string | null;
  fallback_backend_override: string | null;
  fallback_model_override: string | null;
  permission_mode_override: string | null;
  /** Edition only: explicit reset; null alone keeps a stored override. */
  clear_fallback?: boolean;
  clear_permission_mode?: boolean;
  extra_skills: string[];
  extra_mcp_servers: string[];
  extra_allowed_tools: string[];
  /** Creation only: the daemon sets a task's pipeline once. A built-in or the
   *  id of a pipeline of the person's own, which the daemon checks again. */
  pipeline?: string | null;
  /** The TO DO idea this task carries out; `null` detaches it. */
  todo_id: number | null;
};

export const TASK_TYPES: readonly TaskType[] = ['code', 'review', 'merge', 'research', 'doc', 'chore'];

/** The API's scale, highest first: 5 urgent … 1 someday. */
export const PRIORITIES: readonly { value: number; key: string }[] = [
  { value: 5, key: 'urgent' },
  { value: 4, key: 'high' },
  { value: 3, key: 'normal' },
  { value: 2, key: 'low' },
  { value: 1, key: 'someday' },
];

/**
 * `default` inherits the agent's mode; edition also sends the clear sentinel.
 * The others are offered as the task's backend honours them
 * (`taskPermissionOptions`): `auto` only where the CLI has a judge of its own.
 */
export const PERMISSION_MODES: readonly string[] = ['default', 'auto', 'acceptEdits', 'plan', 'bypassPermissions'];

/**
 * The permission choices of a task running on a backend that honours
 * `supported` (null = every mode), and the one to show checked: a stored
 * override the backend does not honour shows the mode it runs in
 * (`auto` → acceptEdits), and a value the form does not know is kept, raw,
 * rather than lost.
 */
export function taskPermissionOptions(
  supported: readonly string[] | null,
  stored: string,
): { modes: string[]; shown: string } {
  const modes = offeredPermissionModes(PERMISSION_MODES, supported, ['default']);
  const shown = stored === 'default' ? stored : effectivePermissionMode(supported, stored);
  return { modes: modes.includes(shown) ? modes : [...modes, shown], shown };
}

export const PIPELINES: readonly TaskPipeline[] = ['full', 'code-self', 'code-group'];

/** The fallback sentinel: this task never moves to another backend on its own. */
export const NO_FALLBACK = 'none';

export type TaskFormTab = 'general' | 'dependencies' | 'capabilities';

export const TASK_FORM_TABS: readonly TaskFormTab[] = ['general', 'dependencies', 'capabilities'];

export type FormState = {
  title: string;
  description: string;
  agent_name: string;
  priority: number;
  type: TaskType;
  /** `datetime-local` value, `''` = as soon as the dependencies are done. */
  scheduled_at: string;
  deps: string[];
  // Raw stored halves: a task saved before the picker may hold only one, and
  // saving the form without touching the model must not complete it.
  backend_override: string;
  model_override: string;
  fallback_backend_override: string;
  fallback_model_override: string;
  permission_mode_override: string;
  extra_skills: string[];
  extra_mcp_servers: string[];
  extra_allowed_tools: string;
  /** A built-in, or the id of a pipeline of the person's own. */
  pipeline: string;
  /** Digits as typed; `''` = no idea linked. */
  todo_id: string;
};

export function parseJsonList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const j: unknown = JSON.parse(raw);
    return Array.isArray(j) ? j.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function toLocalInputValue(ms: number): string {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

/** A task's stored pipeline, else `full` (the daemon's default). */
function asPipeline(raw: string | null | undefined): string {
  return typeof raw === 'string' && raw.trim() !== '' ? raw : 'full';
}

export function isBuiltinTaskPipeline(id: string): id is TaskPipeline {
  return (PIPELINES as readonly string[]).includes(id);
}

/** A Kanban pipeline as the daemon lists it, reduced to what the form names. */
export type TaskPipelineListed = {
  id: string;
  name: string;
  builtin: boolean;
  /** Why a task on the chosen agent cannot run it (the list read with `?agent=`). */
  unavailable?: PipelineUnavailable;
  /** Its steps, the first of which says what its root task is. */
  steps?: ReadonlyArray<{ kind: string }>;
};

/** The list read with `?agent=`: and the default of the agent's project, when it has one. */
export type TaskPipelineList = {
  pipelines?: TaskPipelineListed[];
  /** `pipeline` when a task created there without one would start in it. */
  project_default?: { pipeline: string | null };
};

/**
 * What a new code task's pipeline menu opens on: the project's default when
 * a code task can start in it (listed, able to run there, a code step first),
 * else `full`, as the daemon applies it to a task created without one.
 */
export function projectDefaultChoice(listed: readonly TaskPipelineListed[], projectDefault: TaskPipelineList['project_default']): string {
  const id = projectDefault?.pipeline;
  if (!id) return 'full';
  if (isBuiltinTaskPipeline(id)) return id;
  const found = listed.find((p) => p.id === id);
  const entry = found?.steps?.[0]?.kind;
  const choreRoot = entry === 'chore' || entry === 'human';
  return found && !found.unavailable && !choreRoot ? id : 'full';
}

/** One choice of the pipeline menu: a built-in by its translation key, a
 *  pipeline of the person's own by the name they gave it. */
export type TaskPipelineChoice =
  | { value: string; labelKey: string }
  | { value: string; label: string; unavailable?: PipelineUnavailable };

/**
 * The pipeline menu of a new code task: the built-ins first (always, even
 * when the daemon's list could not be read), then the person's own by name.
 * `current` keeps a stored id the list does not have, so an edited task
 * still names its pipeline.
 */
export function taskPipelineChoices(listed: readonly TaskPipelineListed[], current?: string): TaskPipelineChoice[] {
  const mine = listed.filter((p) => !p.builtin && !isBuiltinTaskPipeline(p.id)).sort((a, b) => a.name.localeCompare(b.name));
  const out: TaskPipelineChoice[] = [
    ...PIPELINES.map((id) => ({ value: id, labelKey: `taskForm.pipeline.${id}` })),
    // One that cannot run in the task's project stays listed, disabled, with why.
    ...mine.map((p) => ({ value: p.id, label: p.name, ...(p.unavailable ? { unavailable: p.unavailable } : {}) })),
  ];
  if (current && !out.some((c) => c.value === current)) out.push({ value: current, label: current });
  return out;
}

export function buildInitial(
  task: TaskFormSource | null | undefined,
  defaultAgent: string | null | undefined,
  agents: readonly { name: string }[],
): FormState {
  return {
    title: task?.title ?? '',
    description: task?.description ?? '',
    agent_name: task?.agent_name ?? defaultAgent ?? agents[0]?.name ?? '',
    priority: task?.priority ?? 3,
    type: task?.type ?? 'chore',
    scheduled_at: task?.scheduled_at ? toLocalInputValue(task.scheduled_at) : '',
    deps: parseJsonList(task?.deps),
    backend_override: task?.backend_override ?? '',
    model_override: task?.model_override ?? '',
    fallback_backend_override: task?.fallback_backend_override ?? '',
    fallback_model_override: task?.fallback_model_override ?? '',
    permission_mode_override: task?.permission_mode_override ?? 'default',
    extra_skills: parseJsonList(task?.extra_skills),
    extra_mcp_servers: parseJsonList(task?.extra_mcp_servers),
    extra_allowed_tools: parseJsonList(task?.extra_allowed_tools).join(', '),
    pipeline: asPipeline(task?.pipeline),
    todo_id: task?.todo_id ? String(task.todo_id) : '',
  };
}

export type FormProblem = 'title' | 'agent' | 'todo';

/** What keeps the form from being sent, in the order the tabs show the fields. */
export function formProblems(form: FormState): FormProblem[] {
  const problems: FormProblem[] = [];
  if (!form.title.trim()) problems.push('title');
  if (!form.agent_name) problems.push('agent');
  if (form.todo_id.trim() && !/^[1-9]\d*$/.test(form.todo_id.trim())) problems.push('todo');
  return problems;
}

/** The tab that holds a field in error, so the form can open it. */
export function tabOfProblem(problem: FormProblem): TaskFormTab | null {
  return null;
}

export function buildBody(form: FormState, mode: 'create' | 'edit'): TaskFormBody {
  const todo = form.todo_id.trim();
  return {
    title: form.title.trim(),
    agent_name: form.agent_name,
    priority: form.priority,
    description: form.description.trim(),
    type: form.type,
    deps: form.deps,
    scheduled_at: form.scheduled_at ? new Date(form.scheduled_at).getTime() : null,
    backend_override: form.backend_override.trim() || null,
    model_override: form.model_override.trim() || null,
    fallback_backend_override: form.fallback_backend_override.trim() || null,
    fallback_model_override: form.fallback_backend_override.trim() === NO_FALLBACK ? null : form.fallback_model_override.trim() || null,
    permission_mode_override: form.permission_mode_override === 'default' ? null : form.permission_mode_override,
    ...(mode === 'edit' && !form.fallback_backend_override.trim() && !form.fallback_model_override.trim() ? { clear_fallback: true } : {}),
    ...(mode === 'edit' && form.permission_mode_override === 'default' ? { clear_permission_mode: true } : {}),
    extra_skills: form.extra_skills,
    extra_mcp_servers: form.extra_mcp_servers,
    extra_allowed_tools: form.extra_allowed_tools.split(',').map((s) => s.trim()).filter(Boolean),
    ...(mode === 'create' && form.type === 'code' ? { pipeline: form.pipeline } : {}),
    todo_id: todo ? Number(todo) : null,
  };
}

/** The number a tab shows next to its name; `0` shows none. */
export function tabCounts(form: FormState, attachments: number): Record<TaskFormTab, number> {
  const tools = form.extra_allowed_tools.split(',').map((s) => s.trim()).filter(Boolean).length;
  return {
    general: attachments,
    dependencies: form.deps.length,
    capabilities: form.extra_skills.length + form.extra_mcp_servers.length + tools,
  };
}

/** Case- and accent-blind match of a filter against a few fields. */
export function matchesFilter(query: string, ...fields: (string | null | undefined)[]): boolean {
  const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const q = fold(query.trim());
  if (!q) return true;
  return fields.some((field) => !!field && fold(field).includes(q));
}

export const BLOCKED_REASON_CLAMP_LINES = 5;
export const BLOCKED_REASON_FIT = 320;

/** Fallback when layout heights are zero (SSR or jsdom): over 5 lines or 320 chars needs a toggle. */
export function isLongBlockedReason(text: string): boolean {
  return text.split('\n').length > BLOCKED_REASON_CLAMP_LINES || text.length > BLOCKED_REASON_FIT;
}
