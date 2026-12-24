/**
 * The crew of a bloc on the series planner (`series-plan-form.tsx`): who
 * will run its pipeline in the job's project, in the order of the steps.
 *
 * The daemon resolves who runs each step (`orchestrator/src/pipeline-crew.ts`)
 * and sends it with the form (`crew`); this only gathers it per bloc: an agent
 * that runs several steps appears once, every agent of a step's agent type is
 * listed (the least busy takes the step at dispatch), a person's step shows
 * the person. Pure on purpose: the card and its tests share it.
 */
import type { SeriesPlanRole } from '@/components/series-plan-form';
import { BLOC_NEW_MISSION, isPipelineChoice, type BlocChoice } from '@/lib/series-plan-blocs';
import { planRoleBindings, type PlanPipelineOption } from '@/lib/series-plan-pipelines';

/** A person a step waits for, as the daemon names them. */
export type SeriesPlanCrewPerson = { name: string | null; avatar_url: string | null; you: boolean };

/** One step of a pipeline and who runs it in the job's project. */
export type SeriesPlanCrewStep = {
  step: string;
  kind: string;
  agents: string[];
  agentType?: string;
  person?: SeriesPlanCrewPerson;
};

/** The form's `crew`: per pipeline id, its steps; and the pilot a bloc sent
 *  to a new mission runs as. */
export type SeriesPlanCrew = { pilot: string; pipelines: Record<string, SeriesPlanCrewStep[]> };

/** One step a member runs: its kind and id, the model row it reads, and how
 *  many agents share it (the least busy takes it). */
export type CrewStepRef = { step: string; kind: string; role: SeriesPlanRole | null; shared: number };

export type CrewMember =
  | { type: 'agent'; name: string; steps: CrewStepRef[] }
  | { type: 'person'; key: string; person: SeriesPlanCrewPerson; steps: CrewStepRef[] };

/** The model row a step's kind reads, as the Models tab draws its columns. */
function rolesByKind(option: PlanPipelineOption): Map<string, SeriesPlanRole> {
  const out = new Map<string, SeriesPlanRole>();
  for (const binding of planRoleBindings(option)) {
    for (const s of binding.steps) if (!out.has(s.kind)) out.set(s.kind, binding.role);
  }
  return out;
}

/**
 * The crew of a bloc: its new mission's pilot, its pipeline's agents and
 * people, or nobody for a bloc done in this mission or held back.
 */
export function blocCrew(choice: BlocChoice, option: PlanPipelineOption | null, crew: SeriesPlanCrew | undefined): CrewMember[] {
  if (!crew) return [];
  if (choice === BLOC_NEW_MISSION) {
    return [{ type: 'agent', name: crew.pilot, steps: [{ step: 'mission', kind: 'mission', role: 'mission', shared: 1 }] }];
  }
  if (!isPipelineChoice(choice) || !option) return [];
  const steps = Object.prototype.hasOwnProperty.call(crew.pipelines, option.id) ? crew.pipelines[option.id]! : [];
  const roles = rolesByKind(option);
  const members: CrewMember[] = [];
  for (const s of steps) {
    const ref: CrewStepRef = { step: s.step, kind: s.kind, role: roles.get(s.kind) ?? null, shared: s.agents.length };
    if (s.person) {
      const key = s.person.you ? 'you' : `person:${s.person.name ?? s.step}`;
      const found = members.find((m) => m.type === 'person' && m.key === key);
      if (found) found.steps.push(ref);
      else members.push({ type: 'person', key, person: s.person, steps: [ref] });
      continue;
    }
    for (const name of s.agents) {
      const found = members.find((m) => m.type === 'agent' && m.name === name);
      if (found) found.steps.push(ref);
      else members.push({ type: 'agent', name, steps: [ref] });
    }
  }
  return members;
}

/** The model rows a member's steps read: what a change for this series touches. */
export function memberRoles(member: CrewMember): SeriesPlanRole[] {
  return [...new Set(member.steps.flatMap((s) => (s.role ? [s.role] : [])))];
}
