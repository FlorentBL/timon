/**
 * A step template seen as the one step it describes, so the library edits it
 * with the inspector of the pipeline editor (its runner, models, contract
 * and proofs, label above field), and back. Pure: tested without a DOM.
 *
 * A template keeps nothing of a step's place in a graph (transitions, visit
 * budget, terminal flag): those belong to each pipeline that uses it.
 */
import { defaultRepositoryOf, passWhenOf, setAgentType } from './agent-type-model';
import type { PipelineIssue } from './pipeline-edit-model';
import { REPOSITORY_KIND, type ChainStepKind, type PipelineStepView } from './pipeline-types';
import type { StepTemplateBody, StepTemplateView } from './step-library-api';

/** The id the template's one step carries in the inspector. */
export const TEMPLATE_STEP_ID = 'step';

/** The id of a template not saved yet: outside the grammar of a stored id. */
export const NEW_TEMPLATE_ID = ':new';

/** Is the template written in the agent-type shape (no kind of its own)?
 *  A built-in names both: its kind is what it always ran as. */
export function namesAgentType(t: Pick<StepTemplateBody, 'executor' | 'agentType' | 'kind'>): boolean {
  return t.executor === 'agent' && t.agentType !== undefined && t.kind === undefined;
}

/** The step a template stands for, in the inspector. */
export function stepOfTemplate(t: StepTemplateBody): PipelineStepView {
  const step: PipelineStepView = {
    id: TEMPLATE_STEP_ID, kind: t.executor === 'human' ? 'human' : t.kind ?? 'code', instructions: t.instructions,
    output: structuredClone(t.output), proof: structuredClone(t.proof),
    on: {}, maxIterations: 3, terminal: true, scope: 'part', createdBy: 'daemon',
  };
  if (t.executor === 'human') {
    if (t.assignee !== undefined && t.assignee !== 'owner') step.assignee = structuredClone(t.assignee);
    return step;
  }
  if (namesAgentType(t)) {
    const repository = t.repository ?? defaultRepositoryOf(t.agentType!);
    step.agentType = t.agentType;
    step.repository = repository;
    step.kind = REPOSITORY_KIND[repository];
    step.passWhen = passWhenOf({ passWhen: t.passWhen, proof: t.proof });
  } else {
    step.role = t.runner?.role ?? step.kind;
    if (t.runner?.agent) step.agent = t.runner.agent;
  }
  for (const key of ['backend', 'model', 'fallbackBackend', 'fallbackModel'] as const) {
    if (t[key] !== undefined) step[key] = t[key];
  }
  return step;
}

/**
 * The template the inspector's step now describes, its name, description
 * and icon kept from `base`. Written the way the store fills its defaults
 * (an agent type's repository setting and pass rule, a stored kind's runner,
 * a person's assignee), so a template read back reads unchanged. A step that
 * names its agent type writes no kind nor runner: saving it converts a
 * template stored with a kind.
 */
export function templateOfStep(step: PipelineStepView, base: StepTemplateBody): StepTemplateBody {
  const out: StepTemplateBody = {
    name: base.name, description: base.description, executor: step.kind === 'human' ? 'human' : 'agent',
    instructions: step.instructions, output: step.output, proof: step.proof,
  };
  if (base.icon !== undefined) out.icon = base.icon;
  if (step.kind === 'human') {
    out.assignee = step.assignee ?? 'owner';
    return out;
  }
  if (step.agentType !== undefined) {
    out.agentType = step.agentType;
    out.repository = step.repository ?? defaultRepositoryOf(step.agentType);
    out.passWhen = passWhenOf(step);
  } else {
    out.kind = step.kind as ChainStepKind;
    out.runner = step.agent ? { role: step.role ?? step.kind, agent: step.agent } : { role: step.role ?? step.kind };
    // A built-in (or a copy of one) names its agent type beside its kind: kept as read.
    if (base.agentType !== undefined) out.agentType = base.agentType;
    if (base.repository !== undefined) out.repository = base.repository;
    if (base.passWhen !== undefined) out.passWhen = base.passWhen;
  }
  for (const key of ['backend', 'model', 'fallbackBackend', 'fallbackModel'] as const) {
    if (step[key] !== undefined) out[key] = step[key];
  }
  return out;
}

/**
 * Turns the template's step into the other executor's: a person's step keeps
 * its contract and its first verdict proof (it proves one at most, never a
 * merge or an approval), with no agent type nor model; an agent's step starts
 * as a coder's, with the person's contract.
 */
export function switchExecutor(t: StepTemplateBody, executor: 'agent' | 'human'): StepTemplateBody {
  if (t.executor === executor) return t;
  const {
    kind: _kind, runner: _runner, agentType: _type, repository: _repository, passWhen: _passWhen, assignee: _assignee,
    backend: _b, model: _m, fallbackBackend: _fb, fallbackModel: _fm, ...rest
  } = t;
  if (executor === 'human') {
    const verdict = t.proof.find((p) => p.id === 'review_verdict');
    return { ...rest, executor, assignee: 'owner', proof: verdict ? [verdict] : [] };
  }
  return changeTemplateAgentType({ ...rest, executor, proof: t.proof.filter((p) => p.id !== 'review_verdict') }, 'coder');
}

/**
 * The template run by `agentType`, pre-filled with that type's repository
 * setting, pass rule and the contract field the rule reads (every value stays
 * editable). A template stored with a kind is converted: its kind and runner go.
 */
export function changeTemplateAgentType(t: StepTemplateBody, agentType: string): StepTemplateBody {
  const { kind: _kind, runner: _runner, ...rest } = t;
  const step = setAgentType(stepOfTemplate({ ...rest, agentType }), agentType, true);
  return templateOfStep(step, t);
}

/** A new template, not saved yet: a coder's step handing over a summary. */
export function newTemplateDraft(name: string): StepTemplateBody {
  return {
    name, description: '', executor: 'agent', agentType: 'coder', repository: 'writes_worktree', passWhen: { rule: 'contract' },
    instructions: '', output: { summary: { type: 'markdown', required: false } }, proof: [],
  };
}

/** The meta fields a template is refused on outside its step (its header). */
const HEADER_FIELDS = new Set(['name', 'description', 'icon', 'executor', 'id', 'version']);

/**
 * The API's refusals of a template, placed where the inspector shows them:
 * a field of the step becomes the step's (`steps.0.<field>`, the runner's
 * post and agent as the step's role and agent); the template's own fields
 * (name, description…) and the whole stay the header's.
 */
export function templateIssues(issues: readonly PipelineIssue[]): { step: PipelineIssue[]; header: PipelineIssue[] } {
  const step: PipelineIssue[] = [];
  const header: PipelineIssue[] = [];
  for (const issue of issues) {
    const [first, ...rest] = issue.path;
    if (first === undefined || (typeof first === 'string' && HEADER_FIELDS.has(first))) { header.push(issue); continue; }
    const path = first === 'runner' && (rest[0] === 'role' || rest[0] === 'agent')
      ? ['steps', 0, rest[0], ...rest.slice(1)]
      : ['steps', 0, first, ...rest];
    step.push({ path, message: issue.message, step: TEMPLATE_STEP_ID });
  }
  return { step, header };
}

/** Built-ins first (in the daemon's order), then the account's own by name. */
export function orderTemplates(all: readonly StepTemplateView[]): { builtin: StepTemplateView[]; mine: StepTemplateView[] } {
  return {
    builtin: all.filter((t) => t.builtin),
    mine: all.filter((t) => !t.builtin).sort((a, b) => a.name.localeCompare(b.name)),
  };
}
