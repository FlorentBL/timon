/**
 * What the user had already chosen and typed in a `kanban_plan` form (the
 * series planner), kept for the length of the browser session. The planner is
 * the form an autonomous mission shows: its card can expire and come back as
 * a NEW card, and a page reload rebuilds the component from scratch — either
 * way the destinations, the models and a long note were lost (TODO #515). A
 * card that plans the same job with the same workstreams, in the same mission,
 * starts from that draft. Same mechanism as `ask-user-draft.ts`.
 */
import type { SeriesPlanFormPayload } from '@/components/series-plan-form';
import type { LandingOverride } from '@/lib/series-plan-landings';
import type { ModelPick } from '@/components/model-picker';
import { isBlocChoice, planBlocNames } from '@/lib/series-plan-blocs';

/** Selections of one bloc, keyed `${role}:main` / `${role}:fallback`. */
export type SeriesPlanPicks = Record<string, ModelPick>;
export type SeriesPlanDraft = {
  /** The destination chosen per bloc against the card's proposal; only the
   *  blocs the person moved. */
  blocs: Record<string, string>;
  /** The models changed per bloc. */
  picks: Record<string, SeriesPlanPicks>;
  /** The answer typed under a held bloc. */
  notes: Record<string, string>;
  note: string;
  /** What the person changed of a pipeline's branch and end, by pipeline id;
   *  absent when untouched. */
  landings?: Record<string, LandingOverride>;
};
type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const ROLES = new Set(['orchestrator', 'mission', 'code', 'review', 'merge', 'doc', 'research', 'chore']);

/** Same mission, same job, same workstreams in the same order: the same draft. */
export function seriesPlanDraftKey(missionId: string, form: SeriesPlanFormPayload): string {
  const volets = form.volets.map((v) => [v.title, v.group ?? '']);
  return `timon.seriesPlanDraft:${missionId}:${JSON.stringify([form.chantier, volets])}`;
}

/** A draft holds something worth restoring: anything the user changed. */
function hasContent(draft: SeriesPlanDraft): boolean {
  return Object.keys(draft.blocs).length > 0
    || Object.values(draft.picks).some((p) => Object.keys(p).length > 0)
    || Object.values(draft.notes).some((n) => n.trim() !== '')
    || draft.note.trim() !== ''
    || Object.keys(draft.landings ?? {}).length > 0;
}

/** A pipeline id as the daemon writes one. */
const PIPELINE_ID = /^[a-z][a-z0-9_-]{0,39}$/;

/** Keeps the well-formed overrides of a pipeline id; none when nothing is left. */
function cleanLandings(raw: unknown): Record<string, LandingOverride> | null {
  if (!raw || typeof raw !== 'object') return null;
  const out = Object.create(null) as Record<string, LandingOverride>;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!PIPELINE_ID.test(id) || !value || typeof value !== 'object') continue;
    const { kind, topic, picked, finish, resolves } = value as Record<string, unknown>;
    if (kind !== 'new' && kind !== 'existing' && kind !== 'target') continue;
    if (finish !== 'merge' && finish !== 'keep') continue;
    out[id] = {
      kind, finish, topic: typeof topic === 'string' ? topic : '', picked: typeof picked === 'string' ? picked : '', resolves: resolves === true,
    };
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Keeps the cells that name a role and hold a well-formed pair. */
function cleanPicks(raw: unknown): SeriesPlanPicks {
  const out: SeriesPlanPicks = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const [role, column, ...rest] = key.split(':');
    if (rest.length > 0 || role === undefined || !ROLES.has(role) || (column !== 'main' && column !== 'fallback')) continue;
    if (!value || typeof value !== 'object') continue;
    const { backend, model } = value as Record<string, unknown>;
    if (typeof backend === 'string' && backend !== '' && typeof model === 'string' && model !== '') {
      out[key] = { backend, model };
    }
  }
  return out;
}

/** The entries of `raw` whose key is a bloc of the card, kept by `keep`. */
function perBloc<T>(raw: unknown, blocs: ReadonlySet<string>, keep: (value: unknown) => T | null): Record<string, T> {
  const out: Record<string, T> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!blocs.has(name)) continue;
    const kept = keep(value);
    if (kept !== null) out[name] = kept;
  }
  return out;
}

/**
 * The draft of this form, reduced to what still fits it: a bloc the new card
 * no longer has is dropped, not sent back to the agent. A model is kept as
 * long as it is well formed — the catalog it was picked from lives in the
 * same browser session, and the daemon validates the plan on its way back.
 * A pipeline the list no longer has falls back on the card, visibly.
 */
export function loadSeriesPlanDraft(
  storage: DraftStorage | null,
  missionId: string | null,
  form: SeriesPlanFormPayload,
): SeriesPlanDraft | null {
  if (!storage || !missionId) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(storage.getItem(seriesPlanDraftKey(missionId, form)) ?? 'null');
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const stored = raw as Record<string, unknown>;
  const blocs = new Set(planBlocNames(form.volets));
  const landings = cleanLandings(stored.landings);
  const draft: SeriesPlanDraft = {
    blocs: perBloc(stored.blocs, blocs, (v) => (isBlocChoice(v) ? v : null)),
    picks: perBloc(stored.picks, blocs, (v) => {
      const clean = cleanPicks(v);
      return Object.keys(clean).length > 0 ? clean : null;
    }),
    notes: perBloc(stored.notes, blocs, (v) => (typeof v === 'string' && v !== '' ? v : null)),
    note: typeof stored.note === 'string' ? stored.note : '',
    ...(landings ? { landings } : {}),
  };
  return hasContent(draft) ? draft : null;
}

export function saveSeriesPlanDraft(
  storage: DraftStorage | null,
  missionId: string | null,
  form: SeriesPlanFormPayload,
  draft: SeriesPlanDraft,
): void {
  if (!storage || !missionId) return;
  const key = seriesPlanDraftKey(missionId, form);
  try {
    if (hasContent(draft)) storage.setItem(key, JSON.stringify(draft));
    else storage.removeItem(key);
  } catch {
    // A full or blocked storage costs the draft, never the form.
  }
}

export function clearSeriesPlanDraft(storage: DraftStorage | null, missionId: string | null, form: SeriesPlanFormPayload): void {
  if (!storage || !missionId) return;
  try { storage.removeItem(seriesPlanDraftKey(missionId, form)); } catch { /* same as above */ }
}
