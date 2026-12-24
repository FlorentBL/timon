/**
 * Who runs a step of a Kanban pipeline, told apart from what the step is.
 *
 * A step has a KIND (what Timon does with it: a code task, a review verdict,
 * a merge sha, a doc) and a RUNNER (which agent does it). The runner is the
 * project post the step declares (`role`, the agent of that post in the
 * task's project, as always) unless the step names an agent of its own
 * (`agent`, user pipelines only), which then wins.
 *
 * A named agent works in its own folder, so it only runs in a task of the
 * project its config names explicitly (`config.project`) and only when that folder is in the project's
 * own Git repository (`inProjectRepository`): a pipeline is AVAILABLE in a
 * project when every step an agent runs resolves to such an agent there. The
 * repository rule is what keeps a chain in ONE repository whoever runs its
 * steps, so the merge, the worktree GC and the pruning keep resolving it as
 * they always did, from the task's own agent and project. The planner, the task form
 * and the task routes offer or refuse a pipeline on this, and the dispatcher
 * blocks a step whose named agent was removed or moved since
 * (`stepAgentRefusal`), never falling back on the post in silence.
 */
import { existsSync, readdirSync } from 'node:fs';
import { loadConfig } from './agent-config.js';
import { checkCwd } from './cwd-check.js';
import { repositoryOfSync } from './git.js';
import { previewRoleAgent, roleForTaskType } from './agent-seed.js';
import { agentNameKey, isValidAgentName } from './agent-name.js';
import { canonicalAgentRoleId } from './agent-roles.js';
import { dbApi, isTaskType } from './db.js';
import { AGENTS_DIR, agentConfig } from './paths.js';
import { projectFromCwd } from './task-project.js';
import { isChainStepKind, type PipelineDefinition, type PipelineStep } from './pipeline-definition.js';
import { entryStepOf, partStepById } from './pipeline-evaluator.js';
import { readRoles, type TaskRole } from './projects.js';
import { taskProjectSlug } from './task-project.js';
import { unresolvedTemplateStep } from './kanban-step-templates.js';

/**
 * The agent a part step of `definition` names (the step, or its id), or null:
 * a built-in, a step the definition does not have, or a step that runs on its
 * post.
 */
export function stepAgentOf(definition: PipelineDefinition, step: PipelineStep | string | undefined): string | null {
  if (definition.builtin) return null;
  return partStepById(definition, typeof step === 'string' ? step : step?.id)?.agent ?? null;
}

/**
 * The agents of the agent type `agentType` (`config.role`, a legacy alias
 * read as its role) that belong to `project` (`config.project`, else the
 * project their folder names), by name. Orchestrators and ephemeral agents
 * never run a step.
 */
export function agentsOfType(agentType: string, project: string): string[] {
  if (!existsSync(AGENTS_DIR)) return [];
  const key = project.toLowerCase();
  const out: string[] = [];
  for (const name of readdirSync(AGENTS_DIR)) {
    if (!isValidAgentName(name) || !existsSync(agentConfig(name))) continue;
    let cfg;
    try { cfg = loadConfig(name); } catch { continue; }
    if (!cfg.role || canonicalAgentRoleId(cfg.role) !== agentType) continue;
    if (cfg.orchestrator === true || cfg.ephemeral === true) continue;
    if ((cfg.project ?? projectFromCwd(cfg.cwd))?.toLowerCase() !== key) continue;
    out.push(name);
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** A step run by an agent type, as far as choosing its agent goes. */
export type AgentTypeStep = { agentType: string; kind: string };

/** The roles.json post each agent role of the product runs. A role of the
 *  user's own has none: its step's post is the only one to read. */
const POST_OF_AGENT_TYPE: Partial<Record<string, TaskRole>> = {
  coder: 'code', reviewer: 'review', merger: 'merge', ops: 'chore', librarian: 'doc', research: 'research',
};

/** Is the agent's configured folder no longer on disk? A folder the OS only
 *  refuses to show (a protected one on macOS) is still there. */
function folderGone(name: string): boolean {
  let cwd: string | undefined;
  try { cwd = loadConfig(name).cwd; } catch { return false; }
  if (!cwd) return false;
  const check = checkCwd(cwd);
  return !check.ok && check.error !== 'denied';
}

/** The agents of the type a task may go to: those whose folder is still
 *  there, or every one of them when none is (the dispatch then says why). */
function usableAgentsOfType(agentType: string, project: string): string[] {
  const all = agentsOfType(agentType, project);
  const there = all.filter((a) => !folderGone(a));
  return there.length ? there : all;
}

function agentIn(pool: readonly string[], name: string | null | undefined): string | undefined {
  return name ? pool.find((a) => agentNameKey(a) === agentNameKey(name)) : undefined;
}

/** The agent of `pool` that roles.json pins to the post of the step's agent
 *  type, else to the post of the step's own kind. */
function pinnedIn(pool: readonly string[], step: AgentTypeStep, project: string): { agent: string; post: TaskRole } | null {
  let roles;
  try { roles = readRoles(project.toLowerCase()); } catch { return null; }
  for (const post of [POST_OF_AGENT_TYPE[step.agentType], step.kind]) {
    if (!post || !isTaskType(post)) continue;
    const agent = agentIn(pool, roles[post]?.agent?.trim());
    if (agent) return { agent, post };
  }
  return null;
}

/** The agents a step run by an agent type may go to when the task chose none:
 *  the pinned one alone, else every usable agent of the type. */
export function agentTypeCandidates(step: AgentTypeStep, project: string): string[] {
  const pool = usableAgentsOfType(step.agentType, project);
  const pin = pinnedIn(pool, step, project);
  return pin ? [pin.agent] : pool;
}

/** The fewest PENDING and IN_PROGRESS tasks, `exclude` aside: the task being
 *  dispatched would count against the agent it was created on. */
function leastBusy(agents: readonly string[], exclude?: string): string | null {
  if (agents.length <= 1) return agents[0] ?? null;
  const load = new Map<string, number>(agents.map((a) => [agentNameKey(a), 0]));
  for (const { agent_name, n } of dbApi.countOpenTasksByAgent(exclude)) {
    const k = agentNameKey(agent_name);
    const current = load.get(k);
    if (current !== undefined) load.set(k, current + n);
  }
  // `agents` is sorted by name, and the sort is stable: a tie keeps that order.
  return [...agents].sort((a, b) => load.get(agentNameKey(a))! - load.get(agentNameKey(b))!)[0]!;
}

/**
 * The agent of the step's type in `project` that runs a step's task: the one
 * chosen for the task, else the one pinned to the post, else the least busy,
 * ties broken by name. An agent whose folder is gone is passed over while
 * another of the type can work. Null when the project has no agent of that
 * type: the dispatcher blocks the task with the reason (`stepAgentRefusal`),
 * never runs it on another type.
 */
export function agentOfType(
  step: AgentTypeStep, project: string | null, choice: { chosen?: string | null; exclude?: string } = {},
): string | null {
  if (!project) return null;
  return agentIn(usableAgentsOfType(step.agentType, project), choice.chosen)
    ?? leastBusy(agentTypeCandidates(step, project), choice.exclude);
}

/** Why `runner`, not the agent `named` on the task, runs a step of an agent type. */
export function whyNotNamed(named: string, step: AgentTypeStep, project: string, runner: string): string {
  if (!agentIn(agentsOfType(step.agentType, project), named)) return `${named} is not a ${step.agentType} agent of the task's project`;
  if (folderGone(named)) return `the folder of ${named} no longer exists`;
  const pin = pinnedIn(usableAgentsOfType(step.agentType, project), step, project);
  return pin?.agent === runner
    ? `the ${pin.post} role is pinned to ${runner} in roles.json`
    : `${runner} is the least busy ${step.agentType} agent`;
}

/** What a task brings to the choice of its step's agent. */
export type RunnerChoice = {
  /** The agent the person chose for the task. */
  chosen?: string | null;
  iteration?: number;
  exclude?: string;
};

/**
 * Who runs `step` in a chain of `project`: the agent it names, else, for a
 * step run by an agent type, the agent of that type `agentOfType` picks, else
 * null (the step runs on its post, resolved by the caller as always). The
 * task's chosen agent counts for the entry step and for a later round of a
 * code step, never for the review or the merge that judges its work.
 */
export function stepRunnerOf(
  definition: PipelineDefinition, step: PipelineStep | undefined, project: string | null, choice: RunnerChoice = {},
): string | null {
  if (definition.builtin || !step) return null;
  if (step.agent !== undefined) return step.agent;
  if (step.agentType === undefined) return null;
  const takesChoice = step.id === entryStepOf(definition)?.id || (step.kind === 'code' && (choice.iteration ?? 1) > 1);
  return agentOfType(
    { agentType: step.agentType, kind: step.kind }, project,
    { chosen: takesChoice ? choice.chosen : null, exclude: choice.exclude },
  );
}

/** Does the agent exist? A name that is not one path segment does not. */
function agentExists(name: string): boolean {
  try {
    return existsSync(agentConfig(name));
  } catch {
    return false;
  }
}

/**
 * The project an agent explicitly belongs to (`config.project`); `undefined`
 * when the agent does not exist, null when its config names none. Never
 * guessed from its folder: a named agent runs a project's steps only when its
 * owner said it belongs there.
 */
export function agentProjectOf(name: string): string | null | undefined {
  if (!agentExists(name)) return undefined;
  try {
    return loadConfig(name).project?.trim() || null;
  } catch {
    return null;
  }
}

function sameProject(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && agentNameKey(a) === agentNameKey(b);
}

/** Why a pipeline cannot run in a project: the first step an agent runs that
 *  resolves to no agent there. `agent` is the step's own, never the caller's. */
export type PipelineUnavailable =
  | { step: string; kind: string; reason: 'no_agent' }
  /** The step's agent type has no agent in the project (or there is no
   *  project to look in). `agentType` is the pipeline's, never the caller's. */
  | { step: string; kind: string; reason: 'no_agent_type'; agentType: string }
  | { step: string; kind: string; reason: 'agent_elsewhere'; agent: string }
  | { step: string; kind: string; reason: 'agent_other_repo'; agent: string }
  /** An agent the step falls to (its post's, or the task's own when the post
   *  is vacant) works outside the project's repository: never named, since it
   *  may be the request's own value. */
  | { step: string; kind: string; reason: 'runner_other_repo' }
  /** The step template the step was made from no longer resolves for the
   *  pipeline's owner (`unresolvedTemplateStep`), whatever the project. */
  | { step: string; kind: string; reason: 'template_unresolved' };

/**
 * Does the agent `name` work in the Git repository of `project`'s folder
 * (`repositoryOfSync`: its checkout, a worktree or a subfolder of it)? An
 * agent outside Git, or in another repository, does not. Two identities that
 * do not resolve are never the same repository: a project with no repository
 * (no folder, or one outside Git) has none a named agent could share, so a
 * step that names its agent cannot run there.
 */
export function inProjectRepository(name: string, project: string): boolean {
  const own = agentRepositoryOf(name);
  return own !== null && own === projectRepositoryOf(project);
}

/** The Git repository an agent's folder is in (`repositoryOfSync`), or null. */
export function agentRepositoryOf(name: string): string | null {
  let cwd: string | null = null;
  try { cwd = loadConfig(name).cwd ?? null; } catch { cwd = null; }
  return repositoryOfSync(cwd);
}

/** The Git repository of a project's folder, or null: none registered, or outside Git. */
export function projectRepositoryOf(project: string): string | null {
  return repositoryOfSync(dbApi.getProjectRow(project.toLowerCase())?.cwd ?? null);
}

/** The steps an agent runs: the part steps the daemon chains, and a job step
 *  a project post runs (the pull request task, on the merge post). */
function agentRunSteps(definition: PipelineDefinition): PipelineStep[] {
  return definition.steps.filter((s) => (isChainStepKind(s.kind) && s.scope === 'part' && s.createdBy === 'daemon')
    || (s.scope === 'job' && s.role !== undefined));
}

/**
 * Does the project's post have an agent the dispatcher would run? The doc
 * post runs on the librarian, whose absence only skips the doc (the kind's
 * own behaviour): never a reason to refuse. Any other post resolves as the
 * dispatcher resolves it (pin, holder, naming default): an agent that does not
 * exist yet is seeded when the project has a folder, so only a project with
 * neither has no agent for it.
 */
function postHasAgent(project: string, role: string): boolean {
  if (role === 'doc' || !isTaskType(role)) return true;
  let spec;
  try { spec = readRoles(project.toLowerCase())[role as TaskRole]; } catch { spec = undefined; }
  const preview = previewRoleAgent(project, roleForTaskType(role), spec);
  if (!preview) return true;
  if (preview.exists) return true;
  return !!dbApi.getProjectRow(project.toLowerCase())?.cwd;
}

/**
 * The agent of the project's post `role` when one exists, else null: the post
 * is vacant, and its tasks run on the task's own agent, or on one seeded in
 * that agent's folder (`resolveRoleAgent`, `roleAgentForProject`).
 */
function postAgentOf(project: string, role: string): string | null {
  if (!isTaskType(role)) return null;
  let spec;
  try { spec = readRoles(project.toLowerCase())[role as TaskRole]; } catch { spec = undefined; }
  const preview = previewRoleAgent(project, roleForTaskType(role), spec);
  return preview?.exists ? preview.agent : null;
}

/** Does `definition` name the agent of at least one step? Such a chain keeps
 *  every task in the project's repository (`pipelineUnavailable`). */
export function namesStepAgent(definition: PipelineDefinition): boolean {
  return !definition.builtin && definition.steps.some((s) => s.agent !== undefined);
}

/**
 * Does the step's task do git work? A doc task gets no worktree and is read
 * by no merge or worktree cleanup: where its agent works does not split the
 * chain's repository.
 */
function stepWorksInGit(kind: string): boolean {
  return kind !== 'doc';
}

/**
 * Why `definition` cannot run in `project`, or null when it can. Built-ins are
 * never refused: they name no agent, and their posts resolve exactly as they
 * always did. A named agent runs only in its own project; with no project in
 * context, a named agent has no project to run in, while a post keeps today's
 * resolution (the task's own agent).
 *
 * One repository per chain: a pipeline that names a step's agent runs every
 * task of its chain in the project's Git repository, whoever runs it. Its
 * worktrees are cut in a runner's folder, while the merge's seed, the worktree
 * cleanup and the pruning read a task's own agent (the task's `launcher`, which
 * the root code task and a repair iteration carry): an agent of any of them in
 * another repository would split the chain. So each step's agent (the named
 * one, its post's, or the launcher when the post is vacant) and the launcher
 * itself must work in the project's repository. With no launcher known (a
 * list asked for a project only, the planner card), the posts are judged and
 * the creation judges the launcher.
 */
export function pipelineUnavailable(
  definition: PipelineDefinition,
  project: string | null,
  launcher: string | null = null,
): PipelineUnavailable | null {
  if (definition.builtin) return null;
  // A step whose template its owner can no longer use: the pipeline is not
  // what it was saved as for them, wherever it would run.
  const unresolved = unresolvedTemplateStep(definition);
  if (unresolved) return { step: unresolved.id, kind: unresolved.kind, reason: 'template_unresolved' };
  const oneRepository = namesStepAgent(definition) && !!project;
  const repository = oneRepository && project ? projectRepositoryOf(project) : null;
  const outside = (agent: string) => repository === null || agentRepositoryOf(agent) !== repository;
  for (const step of agentRunSteps(definition)) {
    // A step run by an agent type needs one agent of that type in the
    // project: `agentOfType` chooses which at dispatch.
    if (step.agentType !== undefined) {
      if (!project || agentsOfType(step.agentType, project).length === 0) {
        return { step: step.id, kind: step.kind, reason: 'no_agent_type', agentType: step.agentType };
      }
      continue;
    }
    if (step.agent !== undefined) {
      if (!project || !sameProject(agentProjectOf(step.agent), project)) {
        return { step: step.id, kind: step.kind, reason: 'agent_elsewhere', agent: step.agent };
      }
      if (!inProjectRepository(step.agent, project)) {
        return { step: step.id, kind: step.kind, reason: 'agent_other_repo', agent: step.agent };
      }
      continue;
    }
    if (project && !postHasAgent(project, step.role ?? step.kind)) return { step: step.id, kind: step.kind, reason: 'no_agent' };
    if (oneRepository && project && stepWorksInGit(step.kind)) {
      const runner = postAgentOf(project, step.role ?? step.kind) ?? launcher;
      if (runner !== null && outside(runner)) return { step: step.id, kind: step.kind, reason: 'runner_other_repo' };
    }
  }
  if (oneRepository && launcher !== null && outside(launcher)) {
    // The launcher's name is on the root code task: the entry step's agent of record.
    const entry = entryStepOf(definition);
    return { step: entry?.id ?? 'code', kind: entry?.kind ?? 'code', reason: 'runner_other_repo' };
  }
  return null;
}

/**
 * Why a task of a chain whose pipeline names a step's agent cannot run on
 * `agents` (the agent the dispatcher runs it on, the one it is recorded on):
 * one of them works outside the project's repository, where every task of
 * such a chain runs (`pipelineUnavailable`). Null for a built-in, a chain that
 * names no agent, and a doc task. The dispatcher blocks the task with it
 * before its spawn: a review, merge or repair the daemon created on a post
 * whose agent moved since, never run in another repository.
 */
export function chainRepositoryRefusal(
  definition: PipelineDefinition,
  kind: string,
  agents: readonly string[],
  project: string | null,
): { agent: string; reason: string } | null {
  if (!namesStepAgent(definition) || !stepWorksInGit(kind)) return null;
  const repository = project ? projectRepositoryOf(project) : null;
  for (const agent of new Set(agents)) {
    if (repository !== null && agentRepositoryOf(agent) === repository) continue;
    return {
      agent,
      reason: `the agent ${agent} that runs the ${kind} step works in another repository than this task's project, `
        + 'where every task of a pipeline that names a step\'s agent runs',
    };
  }
  return null;
}

/**
 * The project a pipeline is judged against when the caller names none: the
 * project of the entry step's named agent, since the root runs there. Null
 * when neither says.
 */
export function pipelineProjectFor(definition: PipelineDefinition, project: string | null): string | null {
  if (project) return project;
  const code = stepAgentOf(definition, entryStepOf(definition));
  return code ? agentProjectOf(code) ?? null : null;
}

/**
 * Whether a task created on `agentName`, in `project` when the request names
 * one, can run `definition`, and the project it runs it in: the rule
 * POST /api/tasks applies, and the one the task form's list asks for
 * (`GET /api/kanban/pipelines?agent=`), so what the form offers is what the
 * creation accepts. With no project named, the agent's own project counts;
 * with none either, a named code agent's project (`pipelineProjectFor`); with
 * none at all, a pipeline whose step names an agent has no project to run in.
 */
export function taskPipelineAvailability(
  definition: PipelineDefinition,
  project: string | null,
  agentName: string | null,
): { project: string | null; unavailable: PipelineUnavailable | null } {
  let own = project || null;
  if (!own && agentName) { try { own = taskProjectSlug({}, loadConfig(agentName)); } catch { own = null; } }
  const judged = pipelineProjectFor(definition, own);
  return { project: judged, unavailable: pipelineUnavailable(definition, judged, agentName) };
}

/** The reason in one English sentence, for an error or a log. */
export function describePipelineUnavailable(u: PipelineUnavailable): string {
  if (u.reason === 'no_agent') return `not available in this project: no agent for the ${u.kind} step`;
  if (u.reason === 'no_agent_type') return `not available in this project: no ${u.agentType} agent in this project`;
  if (u.reason === 'agent_other_repo') return `not available in this project: ${u.agent}, who runs the ${u.kind} step, works in another repository`;
  if (u.reason === 'runner_other_repo') return `not available in this project: the agent that would run the ${u.kind} step works outside this project's Git repository`;
  if (u.reason === 'template_unresolved') return `not available: the step template of the ${u.kind} step "${u.step}" no longer exists, or its owner no longer sees it`;
  return `not available in this project: ${u.agent}, who runs the ${u.kind} step, is not in this project`;
}

/**
 * Why the step `step` cannot run its task in a chain of `project`, or null:
 * the agent it names no longer exists, belongs to another project now, or
 * no longer works in the project's repository.
 * The dispatcher blocks the task with it before the spawn.
 */
export function stepAgentRefusal(step: Pick<PipelineStep, 'agent' | 'kind'> & { agentType?: string }, project: string | null): string | null {
  // A step run by an agent type: one agent of that type in the project, or
  // the step waits for a person to add one.
  if (step.agentType !== undefined) {
    if (!project) return `the ${step.kind} step runs on a ${step.agentType} agent of the task's project, and this task has no project`;
    if (agentsOfType(step.agentType, project).length === 0) return `no ${step.agentType} agent in this task's project runs the ${step.kind} step: add one, then put the task back in the queue`;
    return null;
  }
  if (step.agent === undefined) return null;
  const home = agentProjectOf(step.agent);
  if (home === undefined) return `the agent ${step.agent} that runs the ${step.kind} step no longer exists`;
  if (!project || !sameProject(home, project)) return `the agent ${step.agent} that runs the ${step.kind} step is no longer in this task's project`;
  if (!inProjectRepository(step.agent, project)) return `the agent ${step.agent} that runs the ${step.kind} step works in another repository than this task's project`;
  return null;
}
