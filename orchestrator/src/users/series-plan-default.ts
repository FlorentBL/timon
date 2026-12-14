/**
 * An account's default series plan (`kanban_plan`, issue #203): an execution
 * mode, optionally a model preset for the primary and for the fallback column,
 * and the switch that lets the planner answer with it instead of opening its
 * dialog. Stored as JSON in `user_prefs.series_plan_default`.
 *
 * It is the account's, like the presets it points to: the presets are not
 * copied here, only their ids, so editing a preset changes the default too, and
 * a preset deleted since is simply no longer applied (the models of that column
 * then follow the project's roles).
 */
import { z } from 'zod';
import type { SeriesPlanMode } from '../series-plan.js';

/**
 * `SERIES_PLAN_MODES`, restated: `series-plan.ts` imports `db.ts`, which reads
 * this module, so a value import would close a cycle. The assertions below fail
 * to compile the day the lists drift apart.
 */
const DEFAULT_PLAN_MODES = [
  'sequential-here', 'sequential-new-mission', 'kanban-full', 'kanban-code-self', 'kanban-code-group',
] as const;
type DefaultMode = (typeof DEFAULT_PLAN_MODES)[number];
const everySeriesMode: Record<SeriesPlanMode, DefaultMode> = {
  'sequential-here': 'sequential-here',
  'sequential-new-mission': 'sequential-new-mission',
  'kanban-full': 'kanban-full',
  'kanban-code-self': 'kanban-code-self',
  'kanban-code-group': 'kanban-code-group',
};
const everyDefaultMode: Record<DefaultMode, SeriesPlanMode> = everySeriesMode;
void everyDefaultMode;

export const SeriesPlanDefaultSchema = z.object({
  mode: z.enum(DEFAULT_PLAN_MODES),
  /** A preset of the account's list, applied to the primary models. Absent = the project's roles decide. */
  primaryPresetId: z.string().trim().min(1).max(64).nullable().optional(),
  /** A preset applied to the fallback models. */
  fallbackPresetId: z.string().trim().min(1).max(64).nullable().optional(),
  /** `kanban_plan` returns this plan at once instead of opening the dialog. Off by default. */
  skipDialog: z.boolean().optional(),
}).strict();

export const SeriesPlanDefaultBodySchema = z.object({
  /** `null` forgets the default (and with it the skip). */
  value: SeriesPlanDefaultSchema.nullable(),
}).strict();

export type SeriesPlanDefault = {
  mode: SeriesPlanMode;
  primaryPresetId: string | null;
  fallbackPresetId: string | null;
  skipDialog: boolean;
};

export function normalizeSeriesPlanDefault(value: z.infer<typeof SeriesPlanDefaultSchema>): SeriesPlanDefault {
  return {
    mode: value.mode,
    primaryPresetId: value.primaryPresetId ?? null,
    fallbackPresetId: value.fallbackPresetId ?? null,
    skipDialog: value.skipDialog === true,
  };
}

/** The stored column, read defensively: anything malformed is "no default", never a throw. */
export function parseStoredSeriesPlanDefault(raw: string | null | undefined): SeriesPlanDefault | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = SeriesPlanDefaultSchema.safeParse(value);
  return parsed.success ? normalizeSeriesPlanDefault(parsed.data) : null;
}
