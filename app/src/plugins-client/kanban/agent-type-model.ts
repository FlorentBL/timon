/**
 * A step run by an agent type, as the editor changes it: its agent type (an
 * agent role id), what it does to the repository and how it passes. Mirror of
 * the daemon's `agentTypeDefaults` (`step-template-definition.ts`) and
 * `withAgentTypeDefaults` (`pipeline-definition.ts`); pure, tested without a
 * DOM. The daemon judges the result on save.
 */
import {
  REPOSITORY_KIND, repositoryOfKind,
  type PassWhen, type PipelineOutputField, type PipelineStepProof, type PipelineStepView, type StepRepository,
} from './pipeline-types';

/** The agent types every instance has, in the roles page's order, for when
 *  the roles cannot be read. The orchestrator steers, it runs no step. */
export const BUILTIN_AGENT_TYPES: readonly string[] = ['coder', 'reviewer', 'merger', 'librarian', 'ops', 'research'];

/** The agent type a post stands for (`roleForTaskType` of the daemon; the doc
 *  post is the librarian's). */
export function agentTypeOfPost(post: string): string {
  // A Map: a post is a name a person chose, and `constructor` must not read `Object.prototype`.
  return POST_TYPES.get(post) ?? post;
}
const POST_TYPES: ReadonlyMap<string, string> = new Map([
  ['code', 'coder'], ['review', 'reviewer'], ['merge', 'merger'], ['chore', 'ops'], ['doc', 'librarian'],
]);

/** What an agent type does to the repository unless its step says otherwise. */
export function defaultRepositoryOf(agentType: string): StepRepository {
  if (agentType === 'coder') return 'writes_worktree';
  if (agentType === 'reviewer') return 'reads_worktree';
  if (agentType === 'merger') return 'merges_branch';
  return 'none';
}

/** Everything a step of `agentType` starts from: a reviewer decides on a
 *  `verdict`, a merger proves its merge commit, any other type passes once its
 *  contract is met. Every value stays editable. */
export function agentTypeDefaults(agentType: string): {
  repository: StepRepository; passWhen: PassWhen; output: Record<string, PipelineOutputField>;
} {
  const repository = defaultRepositoryOf(agentType);
  if (agentType === 'reviewer') {
    return {
      repository,
      passWhen: { rule: 'decision', field: 'verdict', passing: ['pass'] },
      output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'], required: true } },
    };
  }
  if (repository === 'merges_branch') return { repository, passWhen: { rule: 'contract' }, output: { merged_sha: { type: 'git_sha', required: true } } };
  return { repository, passWhen: { rule: 'contract' }, output: {} };
}

/**
 * Does the step's closing decide whether it passes (`decidesOutcome` of the
 * daemon)? A review always does; a step run by an agent type only when its
 * pass rule is a decision, whatever its kind.
 */
export function decidesOutcome(step: Pick<PipelineStepView, 'kind' | 'proof' | 'agentType'>): boolean {
  if (step.agentType !== undefined) return step.proof.some((p) => p.id === 'review_verdict');
  return step.kind === 'review';
}

/** The proof a pass rule compiles to, or null for `contract`. */
export function passWhenProof(passWhen: PassWhen): PipelineStepProof | null {
  if (passWhen.rule === 'approved_by_human') return { id: 'approved_by_human' };
  if (passWhen.rule === 'decision') {
    return {
      id: 'review_verdict', field: passWhen.field, equals: passWhen.passing[0] ?? '',
      ...(passWhen.passing.length > 1 ? { passing: [...passWhen.passing] } : {}),
    };
  }
  return null;
}

/** How the step passes: the rule it stores, else the one its proofs say. */
export function passWhenOf(step: Pick<PipelineStepView, 'passWhen' | 'proof'>): PassWhen {
  if (step.passWhen) return step.passWhen;
  if (step.proof.some((p) => p.id === 'approved_by_human')) return { rule: 'approved_by_human' };
  const verdict = step.proof.find((p) => p.id === 'review_verdict');
  if (verdict && verdict.id === 'review_verdict') return { rule: 'decision', field: verdict.field, passing: verdict.passing ?? [verdict.equals] };
  return { rule: 'contract' };
}

/** The enum fields of the step's contract: what a decision can read. */
export function decisionFields(step: Pick<PipelineStepView, 'output'>): string[] {
  return Object.entries(step.output).filter(([, f]) => f.type === 'enum').map(([name]) => name);
}

/** A decision on `field`, passing on its first value (or the values it kept). */
export function decisionOn(step: Pick<PipelineStepView, 'output'>, field: string, kept: readonly string[] = []): PassWhen | null {
  const f = step.output[field];
  if (!f || f.type !== 'enum' || !f.values.length) return null;
  const passing = kept.filter((v) => f.values.includes(v));
  return { rule: 'decision', field, passing: passing.length ? passing : [f.values[0]!] };
}

/** The step with `passWhen` as its pass rule: the proof an earlier rule
 *  compiled to goes, the new one is added (as the daemon reads it). */
export function setPassWhen(step: PipelineStepView, passWhen: PassWhen): PipelineStepView {
  const proof = step.proof.filter((p) => p.id !== 'review_verdict' && p.id !== 'approved_by_human');
  const compiled = passWhenProof(passWhen);
  return { ...step, passWhen, proof: compiled ? [...proof, compiled] : proof };
}

/** The step with `repository` as its setting and the engine kind it gives. A
 *  step that lands the branch proves its merge commit (the merge guard
 *  refuses one without); one that no longer lands it drops that proof. */
export function setRepository(step: PipelineStepView, repository: StepRepository): PipelineStepView {
  let next: PipelineStepView = { ...step, repository, kind: REPOSITORY_KIND[repository] };
  if (repository === 'merges_branch') {
    const field = Object.entries(step.output).find(([, f]) => f.type === 'git_sha')?.[0] ?? 'merged_sha';
    if (!step.output[field]) next = { ...next, output: { ...next.output, [field]: { type: 'git_sha', required: true } } };
    if (!next.proof.some((p) => p.id === 'merged_sha')) next = { ...next, proof: [...next.proof, { id: 'merged_sha', field }] };
  } else {
    next = { ...next, proof: next.proof.filter((p) => p.id !== 'merged_sha') };
  }
  return next;
}

/**
 * The step run by `agentType`: no post nor named agent. `prefill` (a template
 * whose type changes) gives it the type's repository setting, pass rule and
 * the contract fields that rule reads; otherwise it keeps its settings, or
 * takes the ones its kind stands for when it had none (a step stored with a
 * post, converted).
 */
export function setAgentType(step: PipelineStepView, agentType: string, prefill = false): PipelineStepView {
  const { role: _role, agent: _agent, ...rest } = step;
  let next: PipelineStepView = { ...rest, agentType };
  if (prefill || !step.repository) {
    const defaults = agentTypeDefaults(agentType);
    const repository = prefill ? defaults.repository : repositoryOfKind(step.kind) ?? defaults.repository;
    if (prefill) {
      const output = { ...next.output };
      for (const [name, field] of Object.entries(defaults.output)) if (!output[name]) output[name] = field;
      next = { ...next, output };
    }
    next = setRepository(next, repository);
    next = setPassWhen(next, prefill ? defaults.passWhen : passWhenOf(step));
  }
  return next;
}

/** The agent-only fields a person's step never carries. */
const AGENT_FIELDS = ['role', 'agent', 'agentType', 'repository', 'passWhen', 'backend', 'model', 'fallbackBackend', 'fallbackModel'] as const;

/**
 * The step run by a person instead: its place in the graph, instructions and
 * contract kept, its first verdict proof kept (a person proves one decision
 * at most, never a merge), no agent field. Without that verdict it cannot
 * fail: its fail arrow goes.
 */
export function toPersonStep(step: PipelineStepView): PipelineStepView {
  const next: PipelineStepView = { ...step, kind: 'human' };
  for (const key of AGENT_FIELDS) delete next[key];
  const verdict = step.proof.find((p) => p.id === 'review_verdict');
  next.proof = verdict ? [verdict] : [];
  if (!verdict && next.on.fail) {
    const { fail: _fail, ...on } = next.on;
    next.on = on;
  }
  return next;
}

/** A person's step run by `agentType` instead, with that type's settings. */
export function toAgentStep(step: PipelineStepView, agentType: string): PipelineStepView {
  const { assignee: _assignee, deadlineHours: _deadline, ...rest } = step;
  return setAgentType({ ...rest, kind: 'code', proof: step.proof.filter((p) => p.id !== 'review_verdict') }, agentType, true);
}

/** Can the step name an agent type? An agent's part step the daemon chains,
 *  of a kind a repository setting stands for (never a doc, a person's step, a
 *  GitHub or a plugin step), not given by a template. */
export function canChooseAgentType(step: Pick<PipelineStepView, 'kind' | 'scope' | 'createdBy' | 'template'>): boolean {
  return step.scope === 'part' && step.createdBy === 'daemon' && step.template === undefined && repositoryOfKind(step.kind) !== undefined;
}

/** The agent type a step is run by, as the editor shows it: its own, else
 *  the type of the agent it names (`agentRoles`: agent name → role), else the
 *  type its post stands for. `legacy` says what it was stored with. */
export function shownAgentType(
  step: Pick<PipelineStepView, 'kind' | 'role' | 'agent' | 'agentType'>,
  agentRoles: (name: string) => string | undefined,
): { agentType: string | null; legacy: 'post' | 'agent' | null } {
  if (step.agentType) return { agentType: step.agentType, legacy: null };
  if (step.agent) return { agentType: agentRoles(step.agent) ?? null, legacy: 'agent' };
  return { agentType: agentTypeOfPost(step.role ?? step.kind), legacy: 'post' };
}
