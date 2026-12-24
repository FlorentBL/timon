/**
 * Who would run each step of a Kanban pipeline in a project: the crew the
 * series planner card shows beside a bloc's pipeline.
 *
 * Read from the dispatcher's own resolution, never guessed by the card: a
 * step that names an agent runs on it; a step run by an agent type runs on
 * the agent of that type pinned to its post, else on the least busy one,
 * chosen at dispatch, so the pinned agent or every usable one is listed
 * (`agentTypeCandidates`); any other step runs on its project post (the
 * librarian for the doc post, as `doc-task.ts` picks it). A person's step
 * names who it waits for. Steps no agent or person runs (waits,
 * notifications) are left out.
 */
import { previewRoleAgent, roleForTaskType } from './agent-seed.js';
import { dbApi, isTaskType } from './db.js';
import { librarianFor } from './doc-task.js';
import { isHumanStepKind, type PipelineDefinition, type PipelineStep, type StepAssignee } from './pipeline-definition.js';
import { agentTypeCandidates } from './pipeline-step-runner.js';
import { readRoles, type TaskRole } from './projects.js';

/** One step of the crew, in the pipeline's order. */
export type StepCrew = {
  step: string;
  kind: string;
  /** The agents that may run it: one, or every usable agent of its agent type
   *  (the least busy takes it). Empty when nobody resolves in the project. */
  agents: string[];
  /** Set for a person's step: who it waits for. */
  person?: StepAssignee;
  /** Run by an agent type: several agents may share the step. */
  agentType?: string;
};

/** The agent of the project's post `role`, as the dispatcher would resolve
 *  it: pinned, held, or the conventional name seeded on the first task. */
function postAgent(project: string, role: string): string | null {
  if (role === 'doc') return librarianFor(project);
  let spec;
  try { spec = readRoles(project.toLowerCase())[role as TaskRole]; } catch { spec = undefined; }
  return previewRoleAgent(project, roleForTaskType(role), spec)?.agent ?? null;
}

function stepAgents(step: PipelineStep, project: string | null): string[] | null {
  if (step.agent !== undefined) return [step.agent];
  if (step.agentType !== undefined) {
    return project ? agentTypeCandidates({ agentType: step.agentType, kind: step.kind }, project) : [];
  }
  const role = step.role ?? step.kind;
  // A step that creates no task an agent runs (a wait, a notification).
  if (!isTaskType(role)) return null;
  const agent = project ? postAgent(project, role) : null;
  return agent ? [agent] : [];
}

/** A person a step waits for, as a card draws them: never their email. */
export type CrewPerson = { name: string | null; avatar_url: string | null; you: boolean };

/**
 * The crew as the account `owner` reads it (the planner card, a project's
 * default pipeline): a person's step names who it waits for, `owner` itself
 * as "you"; a disabled or unknown account is nobody in particular.
 */
export function accountCrew(
  definition: PipelineDefinition,
  project: string | null,
  owner: string | null,
): Array<Omit<StepCrew, 'person'> & { person?: CrewPerson }> {
  const person = (assignee: StepAssignee): CrewPerson => {
    const id = assignee === 'owner' ? owner : assignee.user;
    const user = id ? dbApi.getUserById(id) : undefined;
    const you = assignee === 'owner' || id === owner;
    if (!user || user.status === 'disabled') return { name: null, avatar_url: null, you };
    return { name: user.name, avatar_url: user.avatar_url, you };
  };
  return pipelineCrew(definition, project).map(({ person: p, ...step }) => (p ? { ...step, person: person(p) } : step));
}

/** The crew of `definition` in `project`, step by step. */
export function pipelineCrew(definition: PipelineDefinition, project: string | null): StepCrew[] {
  const out: StepCrew[] = [];
  for (const step of definition.steps) {
    if (isHumanStepKind(step.kind)) {
      out.push({ step: step.id, kind: step.kind, agents: [], person: step.assignee ?? 'owner' });
      continue;
    }
    const agents = stepAgents(step, project);
    if (agents === null) continue;
    out.push({ step: step.id, kind: step.kind, agents, ...(step.agentType !== undefined ? { agentType: step.agentType } : {}) });
  }
  return out;
}
