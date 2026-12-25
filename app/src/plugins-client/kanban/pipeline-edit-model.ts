/**
 * What an edit does to a pipeline's steps, before the daemon judges it: pure,
 * so the rules the editor keeps on its own are tested without a DOM.
 *
 * The daemon checks a user pipeline's graph (`graphIssues` in
 * `orchestrator/src/pipeline-definition.ts`, `runIssues` in
 * `orchestrator/src/kanban-pipelines.ts`): every part step reached from the
 * first, the terminal step reachable from every step, a code step before
 * every review and merge, only a review (or a step a person approves) fails,
 * a doc leads on its own only to another doc and is never terminal. A
 * structural edit (insert, remove, change a kind) changes only the arrows it
 * touches: every other transition, forward branches and loops of any event
 * included, and the terminal flag stay as stored, so an edit never alters a
 * path of a pipeline written through the API. A loop is bounded by the steps'
 * visit budgets, and a part may hold several steps of one kind. Whatever the
 * editor cannot keep by construction (a step a backward pass left unreached,
 * a proof on a field just removed) comes back from the API as issues, placed
 * on their step and field.
 */
import { decidesOutcome, defaultRepositoryOf, passWhenOf } from './agent-type-model';
import { savedLanding } from './pipeline-landing';
import {
  GITHUB_STEP_KINDS, isGithubStepKind, isPluginStepKind, REPOSITORY_KIND,
  type PassWhen, type StepRepository,
  type BuiltinStepKind, type ChainStepKind, type GithubStepKind, type KanbanPipelineView, type PipelineConfigValue, type PipelineLanding,
  type PipelineExtensions, type PipelineFieldType, type PipelineOutputField, type PipelineStepKind, type PipelineStepProof,
  type PipelineStepView, type PluginFieldView, type PluginStepKindView,
} from './pipeline-types';

/** The kinds the editor can insert, in the order a line runs them. */
export const STEP_KIND_ORDER: readonly ChainStepKind[] = ['code', 'review', 'merge', 'doc'];

/** The roles a non-doc step can run on (`TASK_TYPES` of the daemon, less `doc`,
 *  the librarian's post, which only a doc step holds). */
export const STEP_ROLES: readonly string[] = ['code', 'review', 'merge', 'research', 'chore'];

/** The posts a step of `kind` can run on: a doc step on the librarian (its
 *  default) or any other post, every other step on any post but the doc one. */
export function rolesFor(kind: PipelineStepKind): readonly string[] {
  return kind === 'doc' ? ['doc', ...STEP_ROLES] : STEP_ROLES;
}

/** The closed vocabulary of an output field's type (`FIELD_TYPES`). */
export const FIELD_TYPES: readonly PipelineFieldType[] = [
  'text', 'markdown', 'enum', 'list', 'boolean', 'number', 'git_sha', 'url', 'file_list', 'link_list',
];

/** The daemon's limits (`pipeline-definition.ts`). */
export const MAX_INSTRUCTIONS_LENGTH = 8000;
export const MAX_ITERATIONS = { min: 1, max: 10 } as const;
export const MAX_OUTPUT_FIELDS = 20;
export const MAX_PROOFS = 8;

/** An id the schema accepts for a step, an output field or a pipeline. */
export const SLUG = /^[a-z][a-z0-9_-]{0,39}$/;
/** A value of an enum field. */
export const ENUM_VALUE = /^[a-z][a-z0-9_]{0,39}$/;

/** A refusal of the API, as `kanban-pipeline-routes.ts` answers it: the path
 *  of the faulty field and, for a step, the step's id when it is a valid one. */
export type PipelineIssue = { path: (string | number)[]; message: string; step?: string };

/** The steps run once per part, in the order they run. */
export function partLine(steps: readonly PipelineStepView[]): PipelineStepView[] {
  return steps.filter((s) => s.scope === 'part');
}

/** A step id not used yet: the kind itself, else `<kind>-2`, `<kind>-3`… */
export function uniqueStepId(base: string, steps: readonly PipelineStepView[]): string {
  const taken = new Set(steps.map((s) => s.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * A new step of `kind`, with what the daemon requires of that kind already
 * there: a review hands over a verdict its proof reads, a merge proves its
 * sha. Everything else starts empty, the model from the agent.
 */
export function defaultStep(kind: BuiltinStepKind, steps: readonly PipelineStepView[]): PipelineStepView {
  const base: PipelineStepView = {
    id: uniqueStepId(kind, steps), kind, role: kind, instructions: '', output: {}, proof: [], on: {},
    maxIterations: 3, terminal: false, scope: 'part', createdBy: 'daemon',
  };
  switch (kind) {
    case 'code':
    case 'doc':
    case 'chore':
      return { ...base, output: { summary: { type: 'markdown', required: false } } };
    case 'review': {
      const code = partLine(steps).find((s) => s.kind === 'code');
      return {
        ...base,
        output: {
          verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true },
          findings: { type: 'list', required: false },
        },
        proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
        // The repair loop, as in `full`: the only fail the daemon runs.
        on: code ? { fail: code.id } : {},
      };
    }
    case 'merge':
      return {
        ...base,
        output: { merged_sha: { type: 'git_sha', required: true } },
        proof: [{ id: 'merged_sha', field: 'merged_sha' }],
      };
    default:
      return githubStep(kind, steps);
  }
}

/**
 * A new GitHub step, as the daemon requires it: once per job, the pull request
 * task created by the pilot on the merge role, the wait steps run by the daemon
 * with no role, each naming the proof of its exit.
 */
export function githubStep(kind: GithubStepKind, steps: readonly PipelineStepView[]): PipelineStepView {
  const { role: _role, ...base }: PipelineStepView = {
    id: uniqueStepId(kind.replace(/_/g, '-'), steps), kind, instructions: '', output: {}, proof: [], on: {},
    maxIterations: 3, terminal: false, scope: 'job', createdBy: 'daemon',
  };
  switch (kind) {
    case 'open_pr': return { ...base, role: 'merge', createdBy: 'pilot' };
    case 'wait_checks': return { ...base, proof: [{ id: 'checks_green' }] };
    case 'wait_remote_review': return base;
    case 'wait_remote_merge': return { ...base, proof: [{ id: 'pr_merged' }] };
  }
}

/**
 * Lays steps on a line, for a draft built from nothing (`newPipelineDraft`);
 * an edit of existing steps never goes through it. A
 * part step that passes forward passes to the next one (the last to none),
 * and a timeout forward follows the pass; an arrow back to an earlier part
 * step stays, whatever its event (a fail only on a step that can fail: a
 * review, or a step a person approves); a doc leads nowhere on its own (a
 * person who approves it may still send it back); the terminal
 * step is the last part step that is not the doc. Job steps carry no
 * transition.
 */
export function normalizeLine(steps: readonly PipelineStepView[]): PipelineStepView[] {
  const line = partLine(steps);
  const position = new Map(line.map((s, i) => [s.id, i]));
  const terminal = [...line].reverse().find((s) => s.kind !== 'doc') ?? line[line.length - 1];
  return steps.map((step) => {
    if (step.scope !== 'part') return step.on.pass || step.on.fail || step.on.timeout ? { ...step, on: {} } : step;
    const at = position.get(step.id)!;
    const next = line[at + 1]?.id;
    const back = (to: string | undefined): to is string => to !== undefined && (position.get(to) ?? Infinity) < at;
    const on: PipelineStepView['on'] = {};
    if (step.kind !== 'doc') {
      if (back(step.on.pass)) on.pass = step.on.pass;
      else if (next) on.pass = next;
      if (back(step.on.timeout)) on.timeout = step.on.timeout;
      else if (next && step.on.timeout) on.timeout = next;
    }
    const fails = step.kind === 'review' || step.proof.some((p) => p.id === APPROVAL_PROOF);
    if (fails && back(step.on.fail)) on.fail = step.on.fail;
    return { ...step, on, terminal: step.id === terminal?.id };
  });
}

/**
 * The kinds the "+" after `afterId` may insert: any, a kind already on the
 * line included, except after a doc (it leads nowhere) and a doc anywhere but
 * at the end of the line (the doc is written once the chain has ended).
 * Nothing goes before the first step: the root task stands for it.
 */
export function insertableKinds(steps: readonly PipelineStepView[], afterId: string): ChainStepKind[] {
  const line = partLine(steps).filter((s) => s.createdBy === 'daemon');
  const at = line.findIndex((s) => s.id === afterId);
  if (at < 0 || line[at]!.kind === 'doc') return [];
  const last = at === line.length - 1;
  return STEP_KIND_ORDER.filter((k) => k !== 'doc' || last);
}

/**
 * Inserts a new step of `kind` right after `afterId`, on its `pass` arrow:
 * `afterId` now passes to the new step, which passes on to where `afterId`
 * led (a doc only to another doc). Only that arrow changes; every other
 * transition and the terminal flag stay as they were, so an edit never alters
 * a path it did not touch. The one exception: a step added right after the
 * terminal step, at the end of its path or before the doc written once the
 * chain has ended, becomes the terminal step (unless it is a doc itself): it
 * is drawn after the terminal step, and the daemon refuses a step that leads
 * only past the terminal one, so the flag moves to where the drawing ends the
 * chain.
 */
export function insertStep(steps: readonly PipelineStepView[], afterId: string, kind: ChainStepKind): { steps: PipelineStepView[]; id: string } {
  return insertBuiltStep(steps, afterId, defaultStep(kind, steps));
}

/** `insertStep` for a step already built (from the step library, or a person's step). */
export function insertBuiltStep(steps: readonly PipelineStepView[], afterId: string, step: PipelineStepView): { steps: PipelineStepView[]; id: string } {
  const kind = step.kind;
  const index = steps.findIndex((s) => s.id === afterId);
  const after = steps[index];
  if (!after || after.scope !== 'part') return { steps: [...steps, step], id: step.id };
  const onward = after.on.pass;
  const onwardIsDoc = onward !== undefined && steps.find((s) => s.id === onward)?.kind === 'doc';
  const leadsOn = onward !== undefined && (kind !== 'doc' || onwardIsDoc);
  const takesTerminal = after.terminal && (onward === undefined || onwardIsDoc) && kind !== 'doc';
  const inserted: PipelineStepView = {
    ...step,
    on: leadsOn ? { ...step.on, pass: onward } : step.on,
    terminal: takesTerminal,
  };
  const next = steps.map((s) => (s.id === after.id
    ? { ...s, on: { ...s.on, pass: inserted.id }, terminal: takesTerminal ? false : s.terminal }
    : s));
  next.splice(index + 1, 0, inserted);
  return { steps: next, id: inserted.id };
}

/**
 * A new person's step, written inline: no agent, the chain root's owner as
 * assignee, and a decision whose `approve` passes and `changes_requested`
 * sends the work back (its fail picked by the person, as a review's), with an
 * optional comment handed over to the next step.
 */
export function humanStep(steps: readonly PipelineStepView[]): PipelineStepView {
  return {
    id: uniqueStepId('sign-off', steps), kind: 'human', instructions: '',
    output: {
      decision: { type: 'enum', values: ['approve', 'changes_requested'], required: true },
      comment: { type: 'markdown', required: false },
    },
    proof: [{ id: 'review_verdict', field: 'decision', equals: 'approve' }],
    on: {}, maxIterations: 3, terminal: false, scope: 'part', createdBy: 'daemon',
  };
}

/** What a library template gives a new pipeline step (`step-library-api.ts`). */
export type LibraryTemplate = {
  id: string; version: number; executor: 'agent' | 'human'; kind?: ChainStepKind;
  agentType?: string; repository?: StepRepository; passWhen?: PassWhen;
  runner?: { role: string; agent?: string }; assignee?: PipelineStepView['assignee'];
  backend?: string; model?: string; fallbackBackend?: string; fallbackModel?: string;
  output: Record<string, PipelineOutputField>; proof: PipelineStepProof[];
};

/** The engine kind of a step made from the template (`templateKindOf` of the
 *  daemon): its stored kind, else the one its repository setting gives. */
export function templateKindOf(template: Pick<LibraryTemplate, 'executor' | 'kind' | 'agentType' | 'repository'>): PipelineStepKind | undefined {
  if (template.executor === 'human') return 'human';
  if (template.kind) return template.kind;
  return template.agentType !== undefined ? REPOSITORY_KIND[template.repository ?? defaultRepositoryOf(template.agentType)] : undefined;
}

/**
 * A new step made from a library template, as saving will resolve it: its
 * reference, its kind, agent type (or stored runner) or assignee, repository
 * setting and pass rule, models, contract and proofs copied, so the draft
 * shows what the step will be. Its instructions stay empty: the template's
 * are given at save. Null for a template that names neither.
 */
export function templateStep(template: LibraryTemplate, steps: readonly PipelineStepView[]): PipelineStepView | null {
  const kind = templateKindOf(template);
  if (!kind) return null;
  const base = SLUG.test(template.id) ? template.id : 'step';
  const step: PipelineStepView = {
    id: uniqueStepId(base, steps), kind, template: `${template.id}@${template.version}`, instructions: '',
    output: structuredClone(template.output), proof: structuredClone(template.proof),
    on: {}, maxIterations: 3, terminal: false, scope: 'part', createdBy: 'daemon',
  };
  if (kind === 'human') {
    if (template.assignee !== undefined) step.assignee = structuredClone(template.assignee);
  } else if (template.kind === undefined && template.agentType !== undefined) {
    // The template fixes who runs the step, what it does to the repository
    // and how it passes: the step carries the same, as the daemon resolves it.
    step.agentType = template.agentType;
    step.repository = template.repository ?? defaultRepositoryOf(template.agentType);
    step.passWhen = passWhenOf({ passWhen: template.passWhen, proof: template.proof });
    if (kind === 'review') {
      const code = partLine(steps).find((s) => s.kind === 'code');
      if (code && decidesOutcome(step)) step.on = { fail: code.id };
    }
  } else {
    step.role = template.runner?.role ?? kind;
    if (template.runner?.agent) step.agent = template.runner.agent;
    // A review fails back to the code step before it, as a new review does.
    if (kind === 'review') {
      const code = partLine(steps).find((s) => s.kind === 'code');
      if (code) step.on = { fail: code.id };
    }
  }
  for (const key of ['backend', 'model', 'fallbackBackend', 'fallbackModel'] as const) {
    if (template[key] !== undefined) step[key] = template[key];
  }
  return step;
}

/**
 * Sets who a person's step waits for; the chain root's owner is the default,
 * stored as absent. A step linked to a template keeps `owner` explicit: the
 * daemon reads an absent assignee there as the template's, which may name
 * another account, and that person would then receive and answer the step.
 */
export function setAssignee(step: PipelineStepView, assignee: PipelineStepView['assignee']): PipelineStepView {
  const { assignee: _old, ...rest } = step;
  if (assignee === undefined) return rest;
  if (assignee === 'owner') return step.template !== undefined ? { ...rest, assignee } : rest;
  return { ...rest, assignee };
}

/** Longest deadline a person's step may set, in hours (`MAX_DEADLINE_HOURS` of the daemon). */
export const MAX_DEADLINE_HOURS = 24 * 90;

/**
 * Sets (hours) or clears (`undefined`) a person's step deadline. The two go
 * with the step's `timeout` transition (the daemon refuses one without the
 * other): a deadline set on a step without a timeout leads it to the next
 * step on the line, or the first other one; a deadline cleared takes its
 * timeout away.
 */
export function setDeadline(steps: readonly PipelineStepView[], id: string, hours: number | undefined): PipelineStepView[] {
  return steps.map((step) => {
    if (step.id !== id) return step;
    const { deadlineHours: _old, ...rest } = step;
    if (hours === undefined) return setTransition(rest, 'timeout', undefined);
    const deadlineHours = Math.min(MAX_DEADLINE_HOURS, Math.max(1, Math.round(hours)));
    if (step.on.timeout !== undefined) return { ...rest, deadlineHours };
    const line = partLine(steps);
    const at = line.findIndex((s) => s.id === id);
    const to = line[at + 1] ?? line.find((s) => s.id !== id);
    return setTransition({ ...rest, deadlineHours }, 'timeout', to?.id);
  });
}

/**
 * Any step can go (slice 11: the first step is free, and a pipeline may be
 * empty while it is drawn). Removing the first one makes the next step the
 * first; removing the only one leaves the empty canvas. A result the daemon
 * would refuse shows its error on the step, like any edit.
 */
export function canRemoveStep(steps: readonly PipelineStepView[], id: string): boolean {
  return steps.some((s) => s.id === id);
}

/**
 * Removes a step; the path closes over it. A `pass` or `timeout` arrow that
 * led to it now leads where its own `pass` did; a `fail` arrow that led to it
 * goes (the person picks another way back). Every other transition stays.
 * A terminal step removed hands the terminal flag to the step whose `pass`
 * led to it, else to the last part step left that is not a doc.
 */
export function removeStep(steps: readonly PipelineStepView[], id: string): PipelineStepView[] {
  if (!canRemoveStep(steps, id)) return [...steps];
  const gone = steps.find((s) => s.id === id)!;
  // The wait steps wait on the pull request open_pr opens: they go with it.
  const opens = gone.kind === 'open_pr';
  const left = steps.filter((s) => s.id !== id && !(opens && isGithubStepKind(s.kind)));
  const onward = gone.on.pass !== undefined && left.some((s) => s.id === gone.on.pass) ? gone.on.pass : undefined;
  const closed = left.map((step) => {
    if (step.on.pass !== id && step.on.fail !== id && step.on.timeout !== id) return step;
    const on: PipelineStepView['on'] = {};
    for (const event of TRANSITION_EVENTS) {
      const to = step.on[event];
      if (to === undefined) continue;
      if (to !== id) on[event] = to;
      else if (event !== 'fail' && onward !== undefined && onward !== step.id && (step.kind !== 'doc' || kindOf(left, onward) === 'doc')) on[event] = onward;
    }
    return { ...step, on };
  });
  if (!gone.terminal || gone.scope !== 'part') return closed;
  const heir = closed.find((s) => s.scope === 'part' && steps.find((o) => o.id === s.id)?.on.pass === id && s.kind !== 'doc')
    ?? [...partLine(closed)].reverse().find((s) => s.kind !== 'doc');
  return closed.map((s) => (s.id === heir?.id ? { ...s, terminal: true } : s));
}

function kindOf(steps: readonly PipelineStepView[], id: string): string | undefined {
  return steps.find((s) => s.id === id)?.kind;
}

/** Replaces one step by `patch` applied to it. */
export function updateStep(
  steps: readonly PipelineStepView[], id: string, patch: (step: PipelineStepView) => PipelineStepView,
): PipelineStepView[] {
  return steps.map((s) => (s.id === id ? patch(s) : s));
}

/** The part steps a step's transitions may lead to (the free graph): any
 *  part step but itself, earlier ones included, whatever the event. The
 *  daemon judges the graph as a whole (reachability, prerequisites) on save. */
export function transitionTargets(steps: readonly PipelineStepView[], id: string): PipelineStepView[] {
  const line = partLine(steps);
  return line.some((s) => s.id === id) ? line.filter((s) => s.id !== id) : [];
}

/** The part steps a step may fail to: any of them but itself, the request
 *  for changes of a person who approves the step included. A review never
 *  fails into a merge (the merge waits for a passing review). */
export function failTargets(steps: readonly PipelineStepView[], id: string): PipelineStepView[] {
  const targets = transitionTargets(steps, id);
  return steps.find((s) => s.id === id)?.kind === 'review' ? targets.filter((s) => s.kind !== 'merge') : targets;
}

/** Is `target` placed before `id` on the line? A transition there goes back. */
export function isEarlier(steps: readonly PipelineStepView[], id: string, target: string): boolean {
  const line = partLine(steps);
  const to = line.findIndex((s) => s.id === target);
  return to >= 0 && to < line.findIndex((s) => s.id === id);
}

/** Sets (or, `undefined`, removes) one transition of a step. */
export function setTransition(step: PipelineStepView, event: 'pass' | 'fail' | 'timeout', to: string | undefined): PipelineStepView {
  const { [event]: _old, ...on } = step.on;
  return { ...step, on: to ? { ...on, [event]: to } : on };
}

/** Sets the step's visit budget; `undefined` reads as its round bound again. */
export function setMaxVisits(step: PipelineStepView, visits: number | undefined): PipelineStepView {
  const { maxVisits: _old, ...rest } = step;
  return visits === undefined ? rest : { ...rest, maxVisits: Math.min(MAX_VISITS, Math.max(1, Math.round(visits))) };
}

/** Hard ceiling of a visit budget (`MAX_VISITS` of the daemon's `pipeline-definition.ts`). */
export const MAX_VISITS = 10;

/** The earlier part steps a step's `pass` may lead back to, starting a loop
 *  bounded by the visit budgets: none from a doc, which leads nowhere. */
export function passBackTargets(steps: readonly PipelineStepView[], id: string): PipelineStepView[] {
  const line = partLine(steps);
  const at = line.findIndex((s) => s.id === id);
  if (at < 0 || line[at]!.kind === 'doc') return [];
  return line.slice(0, at);
}

// ── Models ─────────────────────────────────────────────────────────────────

/** Sets or clears (`null`: from the agent) the step's own backend and model. */
export function setStepModel(step: PipelineStepView, pick: { backend: string; model: string } | null): PipelineStepView {
  const { backend: _b, model: _m, ...rest } = step;
  if (!pick) return rest;
  return { ...rest, backend: pick.backend, ...(pick.model ? { model: pick.model } : {}) };
}

/** Sets the fallback: a pair, `'none'` (never switches), or `null` (from the agent). */
export function setStepFallback(step: PipelineStepView, pick: { backend: string; model: string } | 'none' | null): PipelineStepView {
  const { fallbackBackend: _b, fallbackModel: _m, ...rest } = step;
  if (pick === null) return rest;
  // The schema refuses a fallback model beside "none".
  if (pick === 'none') return { ...rest, fallbackBackend: 'none' };
  return { ...rest, fallbackBackend: pick.backend, ...(pick.model ? { fallbackModel: pick.model } : {}) };
}

// ── Contract ───────────────────────────────────────────────────────────────

/** A field of the given type, keeping `required` and, for an enum, its values. */
export function fieldOfType(type: PipelineFieldType, previous?: PipelineOutputField): PipelineOutputField {
  const required = previous?.required ?? true;
  if (type === 'enum') return { type, values: previous?.type === 'enum' ? previous.values : ['yes', 'no'], required };
  return { type, required };
}

/** A field name not used yet on the step: `field`, `field_2`… */
export function uniqueFieldName(step: PipelineStepView): string {
  if (!step.output.field) return 'field';
  for (let n = 2; ; n++) if (!step.output[`field_${n}`]) return `field_${n}`;
}

/** Can `from` be renamed `name` on this step? Not onto another field's name:
 *  the two would merge into one and the source's proofs would read the other. */
export function canRenameField(step: PipelineStepView, from: string, name: string): boolean {
  return from === name || !Object.prototype.hasOwnProperty.call(step.output, name);
}

/**
 * The step without its template reference: the person's deliberate choice to
 * rewrite what the template gives (**Detach from the template**). Saving a
 * step that names a template fills its kind, contract and proofs from that
 * template again: a field or proof the template gave, changed or removed
 * there, would come back or be refused. Detached, the step keeps everything
 * else as it is (a step written inline, as every step was before the step
 * library). Changing the step's kind detaches it too: a template fixes it.
 */
export function detachedFromTemplate(step: PipelineStepView): PipelineStepView {
  if (step.template === undefined && step.capabilities === undefined) return step;
  // An inline step's capabilities follow from its kind: it carries none.
  const { template: _template, capabilities: _capabilities, ...rest } = step;
  return rest;
}

/**
 * The models a step template sets: its primary pair and its fallback pair
 * (`fallbackBackend: 'none'` when it never switches). Absent keys: the
 * template leaves that choice to the agent.
 */
export type TemplateModels = { backend?: string; model?: string; fallbackBackend?: string; fallbackModel?: string };

/**
 * What a step's template gives it, read from the template version the step
 * names: its contract's field names, how many proofs it has, and its models.
 * A resolved step holds the template's proofs first, then the ones the
 * pipeline added.
 */
export type InheritedContract = { fields: readonly string[]; proofs: number; models: TemplateModels };

export function inheritedContractOf(template: {
  output?: unknown; proof?: unknown; backend?: unknown; model?: unknown; fallbackBackend?: unknown; fallbackModel?: unknown;
}): InheritedContract {
  const output = template.output && typeof template.output === 'object' && !Array.isArray(template.output) ? template.output : {};
  const models: TemplateModels = {};
  for (const key of ['backend', 'model', 'fallbackBackend', 'fallbackModel'] as const) {
    const value = template[key];
    if (typeof value === 'string' && value) models[key] = value;
  }
  return { fields: Object.keys(output), proofs: Array.isArray(template.proof) ? template.proof.length : 0, models };
}

/**
 * Saving a step that names a template and sets neither model key gives it the
 * template's model again (`resolveStepTemplates` of the daemon): "from the
 * agent" does not exist on such a step while the template sets one. Resetting
 * its model therefore restores the template's pair, written out so the draft
 * reads exactly as the reloaded step will; on a template that sets none, it
 * clears the pair (the agent's). Unknown template (`inherited` null): the step
 * is left as it is rather than promising a value the save would not keep.
 * Running a linked step on the agent's model goes through **Detach from the
 * template** (`detachedFromTemplate`), after which the reset clears the pair.
 */
export function resetStepModel(step: PipelineStepView, inherited: InheritedContract | null | undefined): PipelineStepView {
  if (step.template === undefined) return setStepModel(step, null);
  if (!inherited) return step;
  const { backend, model } = inherited.models;
  return setStepModel(step, backend ? { backend, model: model ?? '' } : null);
}

/** The fallback twin of `resetStepModel`: the template's fallback, `none` included. */
export function resetStepFallback(step: PipelineStepView, inherited: InheritedContract | null | undefined): PipelineStepView {
  if (step.template === undefined) return setStepFallback(step, null);
  if (!inherited) return step;
  const { fallbackBackend, fallbackModel } = inherited.models;
  if (fallbackBackend === 'none') return setStepFallback(step, 'none');
  return setStepFallback(step, fallbackBackend ? { backend: fallbackBackend, model: fallbackModel ?? '' } : null);
}

/**
 * Turns "never switch" on (`none`) or off. Off on a step linked to a template
 * goes back to the template's fallback, never silently to its `none`: a
 * template that never switches keeps the box locked (`fallbackNeverLocked`),
 * and a pick in the fallback picker is how such a step switches anyway.
 */
export function setStepNeverSwitch(step: PipelineStepView, never: boolean, inherited: InheritedContract | null | undefined): PipelineStepView {
  if (never) return setStepFallback(step, 'none');
  if (step.template === undefined) return setStepFallback(step, null);
  if (!inherited || inherited.models.fallbackBackend === 'none') return step;
  return resetStepFallback(step, inherited);
}

/** Does unticking "never switch" have nowhere to go? A linked step whose
 *  template never switches (or whose template is not read yet). */
export function fallbackNeverLocked(step: PipelineStepView, inherited: InheritedContract | null | undefined): boolean {
  if (step.template === undefined || step.fallbackBackend !== 'none') return false;
  return !inherited || inherited.models.fallbackBackend === 'none';
}

/** Is the step's primary pair the one its template sets (`resetStepModel` would change nothing)? */
export function modelFromTemplate(step: PipelineStepView, inherited: InheritedContract | null | undefined): boolean {
  if (step.template === undefined || !inherited?.models.backend) return false;
  return step.backend === inherited.models.backend && (step.model ?? '') === (inherited.models.model ?? '');
}

/** Is the step's fallback the one its template sets? */
export function fallbackFromTemplate(step: PipelineStepView, inherited: InheritedContract | null | undefined): boolean {
  if (step.template === undefined || !inherited?.models.fallbackBackend) return false;
  return step.fallbackBackend === inherited.models.fallbackBackend && (step.fallbackModel ?? '') === (inherited.models.fallbackModel ?? '');
}

/**
 * Does the field `name` come from the step's template? While what the
 * template gives is not known yet (`inherited` null), every field of a step
 * that names one is taken as given: nothing is unlinked by accident.
 */
export function isInheritedField(step: PipelineStepView, name: string, inherited: InheritedContract | null | undefined): boolean {
  if (step.template === undefined || !Object.prototype.hasOwnProperty.call(step.output, name)) return false;
  return !inherited || inherited.fields.includes(name);
}

/** Does the proof at `index` come from the step's template? (`isInheritedField`) */
export function isInheritedProof(step: PipelineStepView, index: number, inherited: InheritedContract | null | undefined): boolean {
  if (step.template === undefined || index >= step.proof.length) return false;
  return !inherited || index < inherited.proofs;
}

/** JSON with every object's keys sorted: the same value written in another key order reads the same. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : v));
}

/**
 * Sets the field `name` (renamed from `from` when given), keeping the fields'
 * order. A proof that named the old name follows the rename. A rename onto a
 * name another field already holds changes nothing (`canRenameField`).
 *
 * A field the step's template gives is left as it is: the person detaches the
 * step first (`detachedFromTemplate`). Setting a field to what it already is
 * changes nothing; adding a field, or changing one the pipeline added, keeps
 * the template.
 */
export function setOutputField(
  step: PipelineStepView, name: string, field: PipelineOutputField, from?: string, inherited?: InheritedContract | null,
): PipelineStepView {
  const source = from ?? name;
  if (!canRenameField(step, source, name)) return step;
  const exists = Object.prototype.hasOwnProperty.call(step.output, source);
  if (exists && source === name && canonicalJson(step.output[source]) === canonicalJson(field)) return step;
  if (exists && isInheritedField(step, source, inherited)) return step;
  const output: Record<string, PipelineOutputField> = {};
  let placed = false;
  for (const [key, value] of Object.entries(step.output)) {
    if (key === source) { output[name] = field; placed = true; }
    else if (key !== name) output[key] = value;
  }
  if (!placed) output[name] = field;
  const proof = source === name ? step.proof : step.proof.map((p) => ('field' in p && p.field === source ? { ...p, field: name } : p));
  return { ...step, output, proof };
}

/** Removes a field; one the template gives stays until the step is detached. */
export function removeOutputField(step: PipelineStepView, name: string, inherited?: InheritedContract | null): PipelineStepView {
  if (isInheritedField(step, name, inherited)) return step;
  const { [name]: _gone, ...output } = step.output;
  return { ...step, output };
}

/** Values typed as "a, b, c": trimmed, empty ones dropped. */
export function parseEnumValues(text: string): string[] {
  return text.split(',').map((v) => v.trim()).filter(Boolean);
}

// ── Proofs ─────────────────────────────────────────────────────────────────

/** The proofs the daemon checks today, each with the field type it reads. */
export const PROOF_FIELD_TYPE = { review_verdict: 'enum', merged_sha: 'git_sha' } as const;
export type ProofId = keyof typeof PROOF_FIELD_TYPE;

/** The output fields a proof can read on this step. */
export function proofFields(step: PipelineStepView, id: ProofId): string[] {
  return Object.entries(step.output).filter(([, f]) => f.type === PROOF_FIELD_TYPE[id]).map(([name]) => name);
}

/** A proof of `id` on the step's first field of the right type, or null when it has none. */
export function newProof(step: PipelineStepView, id: ProofId): PipelineStepProof | null {
  const field = proofFields(step, id)[0];
  if (!field) return null;
  if (id === 'merged_sha') return { id, field };
  const values = step.output[field]?.type === 'enum' ? (step.output[field] as { values: string[] }).values : [];
  return { id, field, equals: values.includes('pass') ? 'pass' : values[0] ?? '' };
}

/**
 * The approval proof: a person approves the step once its other proofs pass.
 * It reads no field, so any part step may carry it, once (the daemon refuses a
 * second one and one on a step run once per job).
 */
export const APPROVAL_PROOF = 'approved_by_human' as const;

export function canAddApproval(step: PipelineStepView): boolean {
  return step.scope === 'part' && !step.proof.some((p) => p.id === APPROVAL_PROOF);
}

/**
 * Adds a proof (`index` past the end) or replaces one. Confirming a proof
 * unchanged changes nothing; a proof the template gives stays as it is until
 * the step is detached; adding one, or changing one the pipeline added, keeps
 * the template.
 */
export function setProof(step: PipelineStepView, index: number, proof: PipelineStepProof, inherited?: InheritedContract | null): PipelineStepView {
  if (index < step.proof.length) {
    if (canonicalJson(step.proof[index]) === canonicalJson(proof)) return step;
    if (isInheritedProof(step, index, inherited)) return step;
  }
  const list = [...step.proof];
  if (index >= list.length) list.push(proof);
  else list[index] = proof;
  return { ...step, proof: list };
}

/** Removes a proof; one the template gives stays until the step is detached. */
export function removeProof(step: PipelineStepView, index: number, inherited?: InheritedContract | null): PipelineStepView {
  if (isInheritedProof(step, index, inherited)) return step;
  return { ...step, proof: step.proof.filter((_, i) => i !== index) };
}

// ── Saving ─────────────────────────────────────────────────────────────────

/** What a save sends: the name, the steps and the landing the daemon reads
 *  (`savedLanding`), nothing the store sets (a step's capabilities, which it
 *  derives again from the template and the proofs, so a proof added here is
 *  not refused for the ones it read). */
export function definitionBody(pipeline: Pick<KanbanPipelineView, 'name' | 'steps' | 'landing'>): {
  name: string; steps: PipelineStepView[]; landing?: PipelineLanding;
} {
  const steps = pipeline.steps.map((step) => {
    if (step.capabilities === undefined) return step;
    const { capabilities: _capabilities, ...rest } = step;
    return rest;
  });
  const landing = savedLanding(pipeline);
  return { name: pipeline.name.trim(), steps, ...(landing ? { landing } : {}) };
}

/** Does the draft differ from what was read? (name, steps and landing only) */
export function hasChanges(
  saved: Pick<KanbanPipelineView, 'name' | 'steps' | 'landing'> | null | undefined,
  draft: Pick<KanbanPipelineView, 'name' | 'steps' | 'landing'>,
): boolean {
  if (!saved) return true;
  return JSON.stringify(definitionBody(saved)) !== JSON.stringify(definitionBody(draft));
}

/**
 * The id of a pipeline not saved yet: outside the grammar of a stored id
 * (`SLUG`), so no pipeline the daemon names — "New pipeline" becomes
 * `new-pipeline` — is ever taken for the draft.
 */
export const NEW_PIPELINE_ID = ':new';

/** A pipeline not saved yet, with no step: the person picks the first one,
 *  as any other, from the step list. `version` 0 says it was never saved. */
export function newPipelineDraft(name: string): KanbanPipelineView {
  return {
    id: NEW_PIPELINE_ID, name, version: 0, builtin: false, steps: [],
    owner_user_id: null, created_at: null, updated_at: null,
  };
}

/** The first step of an empty pipeline: alone, it ends the chain (a doc
 *  never does, and the daemon then says what is missing). */
export function insertFirstStep(step: PipelineStepView): { steps: PipelineStepView[]; id: string } {
  return { steps: [{ ...step, on: {}, terminal: step.kind !== 'doc' }], id: step.id };
}

/** The kinds a step may be replaced by: any, a doc only at the end of a line
 *  of more than one step (it leads nowhere, and is written once the chain has
 *  ended). */
export function replaceableKinds(steps: readonly PipelineStepView[], id: string): ChainStepKind[] {
  const line = partLine(steps).filter((s) => s.createdBy === 'daemon');
  const at = line.findIndex((s) => s.id === id);
  if (at < 0) return [];
  const docFits = line.length > 1 && at === line.length - 1;
  return STEP_KIND_ORDER.filter((k) => k !== 'doc' || docFits);
}

/** An arrow a replacement took away, from whichever step it left. */
export type ReplaceRemoval = { step: string; event: TransitionEvent; to: string };

/** The events a step can leave on (`stepEvents` of the editor model, the
 *  daemon's `executableEvents`), here to keep this module free of a cycle. */
function eventsOf(step: PipelineStepView): TransitionEvent[] {
  if (step.kind === 'human') {
    return ['pass', ...(step.proof.some((p) => p.id === 'review_verdict') ? ['fail' as const] : []),
      ...(step.deadlineHours !== undefined ? ['timeout' as const] : [])];
  }
  return decidesOutcome(step) || step.proof.some((p) => p.id === APPROVAL_PROOF) ? ['pass', 'fail'] : ['pass'];
}

/**
 * Replaces a part step by `replacement` (a step built from the "+" list): the
 * step keeps its id, its place, its visit budget and round bound, and every
 * arrow it can still carry; it takes everything else from the replacement
 * (who runs it, repository, pass rule, contract, proofs, instructions,
 * models, template). An arrow it can no longer carry goes: a fail off a step
 * that cannot fail, a timeout off a step with no deadline (a person's step
 * keeps its deadline), a doc's pass to anything but a doc, a review's fail
 * into a merge. The arrows of the other steps stay, less those that now lead
 * where their kind cannot go. A new review with no fail gets the repair loop
 * a new one would. Everything taken away is listed in `removed`.
 */
export function replaceStep(
  steps: readonly PipelineStepView[], id: string, replacement: PipelineStepView,
): { steps: PipelineStepView[]; removed: ReplaceRemoval[] } {
  const old = steps.find((s) => s.id === id);
  if (!old || old.scope !== 'part') return { steps: [...steps], removed: [] };
  const { deadlineHours: _deadline, maxVisits: _visits, ...taken } = replacement;
  const placed: PipelineStepView = {
    ...taken, id, scope: old.scope, createdBy: old.createdBy, maxIterations: old.maxIterations, on: {},
    terminal: old.terminal && replacement.kind !== 'doc',
  };
  if (old.maxVisits !== undefined) placed.maxVisits = old.maxVisits;
  if (placed.kind === 'human' && old.deadlineHours !== undefined) placed.deadlineHours = old.deadlineHours;
  const carried = eventsOf(placed);
  for (const event of TRANSITION_EVENTS) {
    const to = old.on[event];
    if (to === undefined || !carried.includes(event)) continue;
    if (event !== 'fail' && placed.kind === 'doc' && kindOf(steps, to) !== 'doc') continue;
    if (event === 'fail' && placed.kind === 'review' && kindOf(steps, to) === 'merge') continue;
    placed.on[event] = to;
  }
  const repair = replacement.on.fail;
  if (carried.includes('fail') && placed.on.fail === undefined && repair !== undefined && repair !== id && steps.some((s) => s.id === repair)) {
    placed.on.fail = repair;
  }
  let next = steps.map((s) => {
    if (s.id === id) return placed;
    const dropFail = s.on.fail === id && s.kind === 'review' && placed.kind === 'merge';
    const dropOn = s.kind === 'doc' && placed.kind !== 'doc';
    if (!dropFail && !(dropOn && (s.on.pass === id || s.on.timeout === id))) return s;
    const kept = { ...s.on };
    if (dropFail) delete kept.fail;
    if (dropOn && kept.pass === id) delete kept.pass;
    if (dropOn && kept.timeout === id) delete kept.timeout;
    return { ...s, on: kept };
  });
  // A terminal step replaced by a doc hands the flag back, as a removal does.
  if (old.terminal && !placed.terminal) {
    const heir = next.find((s) => s.on.pass === id && s.kind !== 'doc' && s.scope === 'part')
      ?? [...partLine(next)].reverse().find((s) => s.kind !== 'doc');
    next = next.map((s) => (s.id === heir?.id ? { ...s, terminal: true } : s));
  }
  const removed: ReplaceRemoval[] = [];
  for (const was of steps) {
    const now = next.find((s) => s.id === was.id);
    for (const event of TRANSITION_EVENTS) {
      const to = was.on[event];
      if (to && now?.on[event] !== to) removed.push({ step: was.id, event, to });
    }
  }
  return { steps: next, removed };
}

// ── Issues ─────────────────────────────────────────────────────────────────

/**
 * The step an issue is about, as an id of the steps that were SENT (the API's
 * `step` when it named one, else the index of its path), or null for an issue
 * of the whole pipeline (its name, the terminal count).
 */
export function issueStep(issue: PipelineIssue, steps: readonly Pick<PipelineStepView, 'id'>[]): string | null {
  if (issue.path[0] !== 'steps' || typeof issue.path[1] !== 'number') return null;
  return issue.step ?? steps[issue.path[1]]?.id ?? null;
}

/** The field of the step an issue is about: the path after `steps.<i>` (`on.fail`, `proof.0.field`). */
export function issueField(issue: PipelineIssue): string {
  return issue.path[0] === 'steps' && typeof issue.path[1] === 'number'
    ? issue.path.slice(2).join('.')
    : issue.path.join('.');
}

/** The issues of one step, and those about a field starting with one of `prefixes`. */
export function stepIssues(
  issues: readonly PipelineIssue[], steps: readonly Pick<PipelineStepView, 'id'>[], id: string, prefixes?: readonly string[],
): PipelineIssue[] {
  return issues.filter((issue) => {
    if (issueStep(issue, steps) !== id) return false;
    if (!prefixes) return true;
    const field = issueField(issue);
    return prefixes.some((p) => field === p || field.startsWith(`${p}.`));
  });
}

/** Issues about no step in particular (the name, the line as a whole). */
export function pipelineIssues(issues: readonly PipelineIssue[], steps: readonly Pick<PipelineStepView, 'id'>[]): PipelineIssue[] {
  return issues.filter((issue) => issueStep(issue, steps) === null);
}

/** Reads `issues` out of a 400 body; drops anything not shaped as one. */
export function readIssues(body: unknown): PipelineIssue[] {
  const raw = body && typeof body === 'object' ? (body as { issues?: unknown }).issues : undefined;
  if (!Array.isArray(raw)) return [];
  const out: PipelineIssue[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { path, message, step } = item as { path?: unknown; message?: unknown; step?: unknown };
    if (!Array.isArray(path) || typeof message !== 'string') continue;
    const clean = path.filter((p): p is string | number => typeof p === 'string' || typeof p === 'number');
    out.push(typeof step === 'string' ? { path: clean, message, step } : { path: clean, message });
  }
  return out;
}

// ── GitHub steps ───────────────────────────────────────────────────────────

/**
 * The GitHub steps the "+" after the part stack may add: `open_pr` while the
 * pipeline has none, then the wait steps still missing, in their order (each
 * needs the pull request `open_pr` opens).
 */
export function insertableGithubKinds(steps: readonly PipelineStepView[]): GithubStepKind[] {
  const present = new Set(steps.map((s) => s.kind));
  if (!present.has('open_pr')) return ['open_pr'];
  return GITHUB_STEP_KINDS.filter((k) => !present.has(k));
}

/** Adds a GitHub step at its place: after every other step and the GitHub
 *  steps that come before it. */
export function insertGithubStep(steps: readonly PipelineStepView[], kind: GithubStepKind): { steps: PipelineStepView[]; id: string } {
  const step = githubStep(kind, steps);
  const rank = GITHUB_STEP_KINDS.indexOf(kind);
  const after = steps.findIndex((s) => isGithubStepKind(s.kind) && GITHUB_STEP_KINDS.indexOf(s.kind) > rank);
  const next = [...steps];
  next.splice(after < 0 ? next.length : after, 0, step);
  return { steps: next, id: step.id };
}

/** Sets what a wait step does when the forge reports a failure; `ask` is the
 *  default, so it is stored as absent. */
export function setOnFail(step: PipelineStepView, mode: 'ask' | 'repair'): PipelineStepView {
  const { onFail: _gone, ...rest } = step;
  return mode === 'repair' ? { ...rest, onFail: 'repair' } : rest;
}

/**
 * Turns on or off a person's approval before the job's pull request is
 * published (`approved_by_human` on `open_pr`): nothing of the job is pushed
 * before they approve. The only approval a job step may carry.
 */
export function setPublicationApproval(step: PipelineStepView, on: boolean): PipelineStepView {
  const others = step.proof.filter((p) => p.id !== APPROVAL_PROOF);
  return { ...step, proof: on ? [{ id: APPROVAL_PROOF }, ...others] : others };
}

/** Does this step write on a remote: `open_pr`, or a plugin kind that writes remotely? */
function writesRemotely(step: Pick<PipelineStepView, 'kind'>, extensions?: PipelineExtensions): boolean {
  return step.kind === 'open_pr'
    || (isPluginStepKind(step.kind) && extensions?.kinds.some((k) => k.kind === step.kind && k.writes_remote) === true);
}

/**
 * Does the pipeline write on a remote: push and open pull requests on the
 * forge (`open_pr`), or run a plugin step whose kind writes remotely?
 */
export function writesOnForge(pipeline: Pick<KanbanPipelineView, 'steps'>, extensions?: PipelineExtensions): boolean {
  return pipeline.steps.some((s) => writesRemotely(s, extensions));
}

/**
 * Must a save ask the person first? When a remote-writing step of the draft
 * is not one the stored pipeline's decision covers as it is (a new pipeline,
 * a duplicate, one that gains such a step or changes one): the daemon then
 * records them as the one who allowed it, as it does on its side.
 */
export function needsRemoteWriteConfirmation(
  saved: Pick<KanbanPipelineView, 'steps' | 'remoteWrites'> | null | undefined,
  draft: Pick<KanbanPipelineView, 'steps'>,
  extensions?: PipelineExtensions,
): boolean {
  const remote = draft.steps.filter((s) => writesRemotely(s, extensions));
  if (remote.length === 0) return false;
  if (!saved?.remoteWrites) return true;
  const covered = saved.remoteWrites.steps ?? saved.steps.filter((s) => s.kind === 'open_pr').map((s) => s.id);
  const before = new Map(saved.steps.map((s) => [s.id, JSON.stringify(s)]));
  return !remote.every((s) => covered.includes(s.id) && before.get(s.id) === JSON.stringify(s));
}

// ── Plugin steps ───────────────────────────────────────────────────────────

/** The output contract a plugin declares, as a definition writes it. */
export function contractOf(fields: Record<string, PluginFieldView>): Record<string, PipelineOutputField> {
  const out: Record<string, PipelineOutputField> = {};
  for (const [name, field] of Object.entries(fields)) {
    out[name] = field.type === 'enum'
      ? { type: 'enum', values: [...(field.values ?? [])], required: field.required }
      : { type: field.type, required: field.required };
  }
  return out;
}

/**
 * A new step of a plugin's kind, as the daemon requires it: a job step it
 * runs itself (no role, instructions or model), handing over what the kind
 * declares, with the proofs the kind starts with. Its settings start empty:
 * the inspector asks for the required ones, and the save names what is missing.
 */
export function pluginStep(view: PluginStepKindView, steps: readonly PipelineStepView[]): PipelineStepView {
  const local = view.kind.slice(view.kind.indexOf(':') + 1).replace(/_/g, '-');
  return {
    id: uniqueStepId(SLUG.test(local) ? local : 'plugin-step', steps), kind: view.kind, instructions: '',
    output: contractOf(view.output_fields), proof: view.proofs.map((p) => ({ id: p.id as `${string}:${string}`, field: p.field })),
    on: {}, maxIterations: 3, terminal: false, scope: 'job', createdBy: 'daemon', config: {},
  };
}

/**
 * What the "+" after the part stack may add: the GitHub steps still missing,
 * and the plugin kinds registered now. A pipeline ends its job either on the
 * forge or on plugin steps, never both (the daemon refuses the mix), so one
 * family hides the other once a step of it is there.
 */
export function insertableJobKinds(
  steps: readonly PipelineStepView[], extensions: PipelineExtensions,
): { github: GithubStepKind[]; plugins: PluginStepKindView[] } {
  const hasPlugin = steps.some((s) => isPluginStepKind(s.kind));
  const hasGithub = steps.some((s) => isGithubStepKind(s.kind));
  return {
    github: hasPlugin ? [] : insertableGithubKinds(steps),
    plugins: hasGithub ? [] : extensions.kinds,
  };
}

/** Adds a plugin step after every other step. */
export function insertPluginStep(steps: readonly PipelineStepView[], view: PluginStepKindView): { steps: PipelineStepView[]; id: string } {
  const step = pluginStep(view, steps);
  return { steps: [...steps, step], id: step.id };
}

/** Sets one of a plugin step's settings; an empty value is stored as absent. */
export function setStepConfig(step: PipelineStepView, name: string, value: PipelineConfigValue | undefined): PipelineStepView {
  const config: Record<string, PipelineConfigValue> = { ...(step.config ?? {}) };
  const empty = value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
  if (empty) delete config[name];
  else config[name] = value;
  return { ...step, config };
}

/** The registered kind of a plugin step; undefined when no plugin provides it now. */
export function pluginKindOf(step: Pick<PipelineStepView, 'kind'>, extensions: PipelineExtensions): PluginStepKindView | undefined {
  return isPluginStepKind(step.kind) ? extensions.kinds.find((k) => k.kind === step.kind) : undefined;
}

// ── Kind and runner ────────────────────────────────────────────────────────

/** Why the kind picker offers no kind: a doc anywhere but at the end of the
 *  line (it leads nowhere, and is written once the chain has ended); any kind
 *  but code for the entry step (the root task is a code task). */
export type KindRefusal = { reason: 'order' | 'entry' };

export type KindChoice = { kind: ChainStepKind; refusal: KindRefusal | null };

/**
 * The kinds a part step may become, each with why it cannot when it cannot.
 * A part may hold several steps of one kind; only a doc keeps its place, at
 * the end of the line. The entry step may only be a code step (the root task,
 * a code task, stands for it): null when it is one, else only code is
 * offered. Null too when the kind cannot change: a step run once per job, a
 * GitHub or plugin step.
 */
export function kindChoices(steps: readonly PipelineStepView[], id: string): KindChoice[] | null {
  const line = partLine(steps).filter((s) => s.createdBy === 'daemon');
  const at = line.findIndex((s) => s.id === id);
  if (at < 0) return null;
  if (at === 0) {
    // The entry step stays a code step: offered alone, so a definition stored
    // with another entry can be put right (the current kind stays shown).
    const kind = line[0]!.kind;
    if (kind === 'code' || !(STEP_KIND_ORDER as readonly string[]).includes(kind)) return null;
    return STEP_KIND_ORDER.map((k) => ({ kind: k, refusal: k === 'code' || k === kind ? null : { reason: 'entry' } }));
  }
  // A person's step stays one: its kind is not an agent's to switch to.
  if (!(STEP_KIND_ORDER as readonly string[]).includes(line[at]!.kind)) return null;
  const last = at === line.length - 1;
  return STEP_KIND_ORDER.map((kind) => {
    if (kind === line[at]!.kind || kind !== 'doc' || last) return { kind, refusal: null };
    return { kind, refusal: { reason: 'order' } };
  });
}

/** What a kind change took away, for the notice under the picker. */
export type KindChangeRemoval =
  | { type: 'field'; name: string }
  | { type: 'proof'; id: string }
  /** `step`: the step the transition leaves from, the changed one or another. */
  | { type: 'transition'; step: string; event: TransitionEvent; to: string }
  | { type: 'role'; role: string };

type TransitionEvent = 'pass' | 'fail' | 'timeout';
const TRANSITION_EVENTS: readonly TransitionEvent[] = ['pass', 'fail', 'timeout'];

/** The proofs only one kind carries: they go with it. */
const KIND_PROOFS: Partial<Record<ChainStepKind, string>> = { review: 'review_verdict', merge: 'merged_sha' };

/**
 * Turns a part step into a step of `kind`, as inserting one would give it:
 * what belonged to the old kind (its default contract fields, its own proof,
 * a transition it no longer has) is replaced by the new kind's defaults. The
 * person's own contract fields and proofs that stay valid are kept, as are
 * the instructions, the models and the named agent. The post follows the kind
 * only while it was the default one (the post of the same name); a doc step
 * always runs on the doc post, and leaving it returns to the new kind's.
 * Everything taken away is listed in `removed`.
 */
export function changeStepKind(
  steps: readonly PipelineStepView[], id: string, kind: ChainStepKind,
): { steps: PipelineStepView[]; removed: KindChangeRemoval[] } {
  const step = steps.find((s) => s.id === id);
  if (!step || step.kind === kind || !(STEP_KIND_ORDER as readonly string[]).includes(step.kind)) {
    return { steps: [...steps], removed: [] };
  }
  const from = step.kind as ChainStepKind;
  const others = steps.filter((s) => s.id !== id);
  const before = defaultStep(from, others);
  const after = defaultStep(kind, others);
  const removed: KindChangeRemoval[] = [];

  const output: Record<string, PipelineOutputField> = {};
  for (const [name, field] of Object.entries(step.output)) {
    const own = !Object.prototype.hasOwnProperty.call(before.output, name);
    const replaced = Object.prototype.hasOwnProperty.call(after.output, name);
    if (own && !replaced) output[name] = field;
    else if (!replaced || JSON.stringify(field) !== JSON.stringify(after.output[name])) removed.push({ type: 'field', name });
  }
  for (const [name, field] of Object.entries(after.output)) output[name] = field;

  const proof: PipelineStepProof[] = [];
  for (const p of step.proof) {
    const kindOnly = Object.values(KIND_PROOFS).includes(p.id);
    const readsGone = 'field' in p && !(p.field in output);
    if (kindOnly || readsGone) {
      if (!after.proof.some((q) => JSON.stringify(q) === JSON.stringify(p))) removed.push({ type: 'proof', id: p.id });
    } else proof.push(p);
  }
  for (const p of after.proof) if (!proof.some((q) => q.id === p.id)) proof.push(p);

  // A post the person chose stays, the doc one excepted: only a doc step holds it.
  const keepsRole = step.role !== undefined && step.role !== from && step.role !== 'doc';
  const role = keepsRole ? step.role! : kind;
  if (step.role !== undefined && step.role !== from && !keepsRole) removed.push({ type: 'role', role: step.role });

  // The changed step keeps its arrows, less those its new kind cannot run: a
  // fail off a step that cannot fail (a review, or a step a person approves,
  // can), a pass or timeout off a doc to anything but a doc. A review gets
  // the repair loop a new one would.
  const fails = kind === 'review' || proof.some((p) => p.id === APPROVAL_PROOF);
  const on: PipelineStepView['on'] = {};
  for (const event of TRANSITION_EVENTS) {
    const to = step.on[event];
    if (to === undefined) continue;
    if (event === 'fail' ? fails : kind !== 'doc' || kindOf(steps, to) === 'doc') on[event] = to;
  }
  if (kind === 'review' && !on.fail && after.on.fail) on.fail = after.on.fail;
  // A template fixes the step's kind: the step of another kind is written inline.
  const changed: PipelineStepView = { ...detachedFromTemplate(step), kind, role, output, proof, on, terminal: kind === 'doc' ? false : step.terminal };
  // The other steps keep every arrow, less those that now lead where their
  // kind cannot go: a refused review never leads to a merge, a doc leads on
  // only to another doc.
  let next = steps.map((s) => {
    if (s.id === id) return changed;
    const dropFail = s.on.fail === id && s.kind === 'review' && kind === 'merge';
    const dropOn = s.kind === 'doc' && kind !== 'doc';
    if (!dropFail && !(dropOn && (s.on.pass === id || s.on.timeout === id))) return s;
    const kept = { ...s.on };
    if (dropFail) delete kept.fail;
    if (dropOn && kept.pass === id) delete kept.pass;
    if (dropOn && kept.timeout === id) delete kept.timeout;
    return { ...s, on: kept };
  });
  // The terminal flag moves only where the change forces it: off a step
  // turned into a doc (back to the step whose pass leads to it), or onto a
  // doc turned into another kind at the end of the terminal step's path.
  if (step.terminal && kind === 'doc') {
    const heir = next.find((s) => s.on.pass === id && s.kind !== 'doc' && s.scope === 'part')
      ?? [...partLine(next)].reverse().find((s) => s.kind !== 'doc');
    next = next.map((s) => (s.id === heir?.id ? { ...s, terminal: true } : s));
  } else if (from === 'doc' && kind !== 'doc' && changed.on.pass === undefined) {
    const terminal = next.find((s) => s.terminal && s.scope === 'part');
    if (terminal?.on.pass === id) next = next.map((s) => ({ ...s, terminal: s.id === id }));
  }
  // Every edge the change took away, from whichever step it left.
  for (const was of steps) {
    const now = next.find((s) => s.id === was.id);
    for (const event of TRANSITION_EVENTS) {
      const to = was.on[event];
      if (to && now?.on[event] !== to) removed.push({ type: 'transition', step: was.id, event, to });
    }
  }
  return { steps: next, removed };
}

/** Who runs a part step: the agent of the post of its kind (`default`), the
 *  agent of another post (`post`), or an agent it names (`agent`). */
export type StepRunnerChoice = 'default' | 'post' | 'agent';

export function runnerChoice(step: Pick<PipelineStepView, 'kind' | 'role' | 'agent'>): StepRunnerChoice {
  if (step.agent) return 'agent';
  return step.role === undefined || step.role === step.kind ? 'default' : 'post';
}

/** Back to the agent of the post named after the kind. */
export function setDefaultRunner(step: PipelineStepView): PipelineStepView {
  const { agent: _gone, ...rest } = step;
  return { ...rest, role: step.kind };
}

/** The agent of another post of the project. */
export function setRunnerPost(step: PipelineStepView, role: string): PipelineStepView {
  const { agent: _gone, ...rest } = step;
  return { ...rest, role };
}

/** A named agent; the post stays, the series plan sets its models by it. */
export function setRunnerAgent(step: PipelineStepView, agent: string): PipelineStepView {
  return { ...step, agent };
}

/** May this step name its own agent? A part step the daemon chains, of an own pipeline. */
export function canNameAgent(step: Pick<PipelineStepView, 'kind' | 'scope' | 'createdBy'>): boolean {
  return (STEP_KIND_ORDER as readonly string[]).includes(step.kind) && step.scope === 'part' && step.createdBy === 'daemon';
}
