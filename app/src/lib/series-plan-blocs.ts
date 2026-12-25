/**
 * The blocs of the series planner (`series-plan-form.tsx`, slice 12). A bloc
 * is a set of parts that leave together: one destination, one set of models.
 * A part's `group` names its bloc; a part without one is a bloc of its own,
 * named by its title.
 *
 * Pure on purpose: the card and its tests share these rules. They mirror
 * `orchestrator/src/series-plan.ts` (`blocOf`, `planBlocNames`,
 * `resolveFormBlocs`, `receiptBlocs`), which judges the answer again: a drift
 * shows as a refused plan, never as a plan the person did not see.
 */
import type { ModelPick } from '@/components/model-picker';
import type {
  SeriesPlanAnswer, SeriesPlanBlocDestination, SeriesPlanFormPayload, SeriesPlanGroupConfig, SeriesPlanMode,
  SeriesPlanRole, SeriesPlanRoleConfig, SeriesPlanVolet,
} from '@/components/series-plan-form';

/** What a bloc's menu holds: a pipeline id, or one of these. */
export const BLOC_HERE = 'here';
export const BLOC_NEW_MISSION = 'new-mission';
export const BLOC_WAIT = 'wait';
/** A pipeline id as the daemon writes one (`PIPELINE_ID`). */
const PIPELINE_ID = /^[a-z][a-z0-9_-]{0,39}$/;
/** The pipeline a bloc follows when nothing else is proposed. */
const DEFAULT_BLOC_PIPELINE = 'full';
/** The daemon's `MAX_GROUP_NAME_CHARS`: a longer bloc name (a part title)
 *  cannot carry models of its own. */
const MAX_BLOC_MODELS_NAME_CHARS = 60;

/** A pipeline id, `here`, `new-mission` or `wait`. */
export type BlocChoice = string;

/** Is `value` something a bloc's menu may hold? Never `code-group`, whose
 *  grouped merge gathers the whole job. */
export function isBlocChoice(value: unknown): value is BlocChoice {
  return typeof value === 'string' && value !== 'code-group' && PIPELINE_ID.test(value);
}

export function isPipelineChoice(choice: BlocChoice): boolean {
  return choice !== BLOC_HERE && choice !== BLOC_NEW_MISSION && choice !== BLOC_WAIT;
}

/** The bloc a part belongs to: its group, else its title. */
export function blocOf(volet: Pick<SeriesPlanVolet, 'title' | 'group'>): string {
  return typeof volet.group === 'string' && volet.group.trim() !== '' ? volet.group : volet.title;
}

/** Distinct bloc names, in the order of first appearance of the parts. */
export function planBlocNames(volets: ReadonlyArray<Pick<SeriesPlanVolet, 'title' | 'group'>>): string[] {
  const names: string[] = [];
  for (const v of volets) {
    const name = blocOf(v);
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** One bloc of the card: its parts (with their place in the plan) and what
 *  the pilot proposed for it. */
export type PlanBloc = {
  name: string;
  parts: Array<{ volet: SeriesPlanVolet; index: number }>;
  reason?: string;
  missing?: string;
  /** The pilot held it back. */
  held: boolean;
  /** The pipeline the pilot proposed that the account does not have: the
   *  bloc opened on what the daemon fell back to. */
  notFound?: string;
  /** Nobody named its pipeline: it opened on the project's default. */
  projectDefault?: true;
};

export function planBlocs(form: Pick<SeriesPlanFormPayload, 'volets' | 'blocs'>): PlanBloc[] {
  return planBlocNames(form.volets).map((name) => {
    const proposal = form.blocs?.[name] ?? {};
    const bloc: PlanBloc = {
      name,
      parts: form.volets.flatMap((volet, index) => (blocOf(volet) === name ? [{ volet, index }] : [])),
      held: proposal.ready === false,
    };
    if (typeof proposal.reason === 'string' && proposal.reason !== '') bloc.reason = proposal.reason;
    if (typeof proposal.missing === 'string' && proposal.missing !== '') bloc.missing = proposal.missing;
    if (isBlocChoice(proposal.not_found)) bloc.notFound = proposal.not_found;
    if (proposal.project_default === true) bloc.projectDefault = true;
    return bloc;
  });
}

/**
 * Where each bloc opens: the draft (the person's own choice in this session),
 * else held back when the pilot held it, else the pilot's proposal (the daemon
 * filled it with the account's default where the pilot proposed none), else a
 * card in the earlier shape: the group's pipeline, the form's, then `full`.
 */
export function initialBlocChoices(
  form: Pick<SeriesPlanFormPayload, 'volets' | 'blocs' | 'pipeline' | 'group_pipelines'>,
  drafted: Readonly<Record<string, string>> = {},
): Record<string, BlocChoice> {
  const out: Record<string, BlocChoice> = {};
  for (const name of planBlocNames(form.volets)) {
    const proposal = form.blocs?.[name];
    const own = drafted[name];
    out[name] = isBlocChoice(own)
      ? own
      : proposal?.ready === false
        ? BLOC_WAIT
        : [proposal?.destination, form.group_pipelines?.[name], form.pipeline].find(isBlocChoice) ?? DEFAULT_BLOC_PIPELINE;
  }
  return out;
}

/** A menu choice as the answer spells it. */
export function blocDestination(choice: BlocChoice, note?: string): SeriesPlanBlocDestination {
  if (choice === BLOC_HERE) return { kind: 'here' };
  if (choice === BLOC_NEW_MISSION) return { kind: 'new-mission' };
  if (choice === BLOC_WAIT) return note && note.trim() !== '' ? { kind: 'wait', note: note.trim() } : { kind: 'wait' };
  return { kind: 'pipeline', pipeline: choice };
}

/** May this bloc carry models of its own? The daemon prints a Kanban bloc's
 *  name as its group: a part title too long cannot. */
export function blocCarriesModels(name: string, choice: BlocChoice): boolean {
  if (choice === BLOC_HERE || choice === BLOC_WAIT) return false;
  return choice === BLOC_NEW_MISSION || name.trim().length <= MAX_BLOC_MODELS_NAME_CHARS;
}

/** Selections of one bloc, keyed `${role}:main` / `${role}:fallback`. */
export type BlocPicks = Record<string, ModelPick>;

/**
 * The models of one bloc as the answer's `groups[<bloc>]` carries them: the
 * rows of its pipeline (model and fallback), or the new mission's model alone.
 * A pick left on a row the destination no longer has is not sent.
 */
export function blocGroupConfig(choice: BlocChoice, picks: BlocPicks, rows: readonly SeriesPlanRole[]): SeriesPlanGroupConfig | null {
  if (choice === BLOC_NEW_MISSION) {
    const main = picks['mission:main'];
    return main ? { mission: { backend: main.backend, model: main.model } } : null;
  }
  if (!isPipelineChoice(choice)) return null;
  const out: Record<string, SeriesPlanRoleConfig> = {};
  for (const role of rows) {
    const cfg: SeriesPlanRoleConfig = {};
    const main = picks[`${role}:main`];
    if (main) { cfg.backend = main.backend; cfg.model = main.model; }
    const fb = picks[`${role}:fallback`];
    if (fb) { cfg.fallbackBackend = fb.backend; cfg.fallbackModel = fb.model; }
    if (Object.keys(cfg).length > 0) out[role] = cfg;
  }
  return Object.keys(out).length > 0 ? out as SeriesPlanGroupConfig : null;
}

/** How many cells a bloc changed: what its folded models line counts. */
export function changedCount(picks: BlocPicks, rows: readonly SeriesPlanRole[], choice: BlocChoice): number {
  if (choice === BLOC_NEW_MISSION) return picks['mission:main'] ? 1 : 0;
  return rows.reduce((n, role) => n + (picks[`${role}:main`] ? 1 : 0) + (picks[`${role}:fallback`] ? 1 : 0), 0);
}

/** The mode an answer with blocs sends: it only carries the saved default
 *  plan, the blocs decide; the one the daemon runs it as. */
export function blocAnswerMode(choices: Readonly<Record<string, BlocChoice>>): SeriesPlanMode {
  const values = Object.values(choices);
  if (values.some(isPipelineChoice)) return 'kanban-full';
  return values.includes(BLOC_NEW_MISSION) ? 'sequential-new-mission' : 'sequential-here';
}

/** The blocs and models of an answer: every bloc named, its models where it
 *  may carry some. */
export function blocAnswer(
  blocs: readonly PlanBloc[],
  choices: Readonly<Record<string, BlocChoice>>,
  notes: Readonly<Record<string, string>>,
  picks: Readonly<Record<string, BlocPicks>>,
  rowsOf: (name: string) => readonly SeriesPlanRole[],
): Pick<SeriesPlanAnswer, 'mode' | 'roles' | 'blocs' | 'groups'> {
  const out: Record<string, SeriesPlanBlocDestination> = {};
  const groups: Record<string, SeriesPlanGroupConfig> = {};
  for (const { name } of blocs) {
    const choice = choices[name] ?? DEFAULT_BLOC_PIPELINE;
    out[name] = blocDestination(choice, notes[name]);
    if (!blocCarriesModels(name, choice)) continue;
    const cfg = blocGroupConfig(choice, picks[name] ?? {}, rowsOf(name));
    if (cfg) groups[name] = cfg;
  }
  return {
    mode: blocAnswerMode(choices),
    roles: {},
    blocs: out,
    ...(Object.keys(groups).length > 0 ? { groups } : {}),
  };
}

/** What an answered card shows: its round, and where each bloc went. */
/**
 * Whether the card has something to send the pilot without launching: the
 * free message, or the note of a bloc held back. Ready blocs do not matter:
 * nothing leaves with this answer.
 */
export function hasPilotFeedback(
  note: string,
  notes: Readonly<Record<string, string>>,
  choices: Readonly<Record<string, BlocChoice>>,
): boolean {
  if (note.trim() !== '') return true;
  return Object.entries(notes).some(([name, text]) => choices[name] === BLOC_WAIT && text.trim() !== '');
}

export type PlanReceipt = {
  round?: number;
  earlierTasks?: number;
  /** The person only answered the pilot: nothing left (`launch: false`). */
  launched?: false;
  /** The free message sent with an answer that launched nothing. */
  note?: string;
  blocs: Array<{
    bloc: string;
    parts: number;
    destination: SeriesPlanBlocDestination;
    missing?: string;
    /** Model cells the person changed for the bloc. */
    changed: number;
  }>;
};

function cellsSet(cfg: unknown): number {
  if (!cfg || typeof cfg !== 'object') return 0;
  let n = 0;
  for (const [key, row] of Object.entries(cfg as Record<string, unknown>)) {
    if (key === 'pipeline' || !row || typeof row !== 'object') continue;
    const r = row as SeriesPlanRoleConfig;
    if (r.model) n += 1;
    if (r.fallbackBackend) n += 1;
  }
  return n;
}

function isDestination(value: unknown): value is SeriesPlanBlocDestination {
  if (!value || typeof value !== 'object') return false;
  const d = value as { kind?: unknown; pipeline?: unknown; note?: unknown };
  if (d.kind === 'pipeline') return typeof d.pipeline === 'string';
  if (d.kind === 'wait') return d.note === undefined || typeof d.note === 'string';
  return d.kind === 'here' || d.kind === 'new-mission';
}

/**
 * The receipt an answered card carries in its `permission_resolved` event
 * (`decision.updatedInput.receipt`), with the models the plan changed per
 * bloc; null for a refusal or a card answered without blocs. Read from a
 * stored event: anything malformed is left out.
 */
export function planReceiptOf(decision: unknown): PlanReceipt | null {
  if (!decision || typeof decision !== 'object') return null;
  const d = decision as { behavior?: unknown; updatedInput?: unknown };
  if (d.behavior !== 'allow' || !d.updatedInput || typeof d.updatedInput !== 'object') return null;
  const input = d.updatedInput as { receipt?: unknown; plan?: unknown };
  const raw = input.receipt as { round?: unknown; earlier_tasks?: unknown; launched?: unknown; blocs?: unknown } | undefined;
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.blocs)) return null;
  const plan = input.plan && typeof input.plan === 'object' ? input.plan as { groups?: unknown; note?: unknown } : undefined;
  const groups = plan?.groups ?? {};
  const note = plan?.note;
  const blocs: PlanReceipt['blocs'] = [];
  for (const entry of raw.blocs as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as { bloc?: unknown; volets?: unknown; destination?: unknown; missing?: unknown };
    if (typeof e.bloc !== 'string' || !isDestination(e.destination)) continue;
    blocs.push({
      bloc: e.bloc,
      parts: Array.isArray(e.volets) ? e.volets.length : 0,
      destination: e.destination,
      ...(typeof e.missing === 'string' && e.missing !== '' ? { missing: e.missing } : {}),
      changed: cellsSet((groups as Record<string, unknown>)[e.bloc]),
    });
  }
  return {
    ...(typeof raw.round === 'number' ? { round: raw.round } : {}),
    ...(typeof raw.earlier_tasks === 'number' ? { earlierTasks: raw.earlier_tasks } : {}),
    ...(raw.launched === false ? { launched: false as const, ...(typeof note === 'string' && note.trim() !== '' ? { note } : {}) } : {}),
    blocs,
  };
}
