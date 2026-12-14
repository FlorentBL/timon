/**
 * Who would run each step of a Kanban pipeline in a project: the crew the
 * series planner card shows beside a bloc's pipeline.
 *
 * Read from the dispatcher's own resolution, never guessed by the card: a
 * step that names an agent runs on it; a step run by an agent type runs on
 * the least busy agent of that type, chosen at dispatch, so every agent of the
 * type is listed; any other step runs on its project post (the librarian for
 * the doc post, as `doc-task.ts` picks it). A person's step names who it waits
 * for. Steps no agent or person runs (waits, notifications) are left out.
 */
import { previewRoleAgent, roleForTaskType } from './agent-seed.js';
import { isTaskType } from './db.js';
import { librarianFor } from './doc-task.js';
import { isHumanStepKind, type PipelineDefinition, type PipelineStep, type StepAssignee } from './pipeline-definition.js';
import { agentsOfType } from './pipeline-step-runner.js';
import { readRoles, type TaskRole } from './projects.js';

/** One step of the crew, in the pipeline's order. */
export type StepCrew = {
  step: string;
  kind: string;
  /** The agents that may run it: one, or every agent of its agent type (the
   *  least busy takes it). Empty when nobody resolves in the project. */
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
  if (step.agentType !== undefined) return project ? agentsOfType(step.agentType, project) : [];
  const role = step.role ?? step.kind;
  // A step that creates no task an agent runs (a wait, a notification).
  if (!isTaskType(role)) return null;
  const agent = project ? postAgent(project, role) : null;
  return agent ? [agent] : [];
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
