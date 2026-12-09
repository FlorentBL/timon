/**
 * The account's default series plan, turned into the answer the planner dialog
 * would have returned (issue #203).
 *
 * WHY HERE AND NOT IN `users/series-plan-default.ts`: resolving needs the mode
 * table of `series-plan.ts`, which imports `db.ts`, which reads the storage
 * module — a cycle the storage module avoids by not knowing the plan.
 */
import { dbApi } from './db.js';
import { ROLES_BY_MODE, SERIES_PLAN_ROLES, validateSeriesPlanAnswer, type SeriesPlanAnswer, type SeriesPlanRoleConfig } from './series-plan.js';

/** Said to the agent, in the plan's own `note`, so it never mistakes a default for a choice the person just made. */
export const DEFAULT_PLAN_NOTE =
  'Applied without asking: the account has a default series plan and "Skip the series plan dialog" is on. '
  + 'The person did not review this plan for this job; call `kanban_plan` again with `ask: true` if they want to choose.';

/**
 * The plan to return without opening the dialog, or null when the dialog must
 * open: no account behind the mission, no default, skip off, `ask` set for this
 * launch, or a default that does not validate.
 *
 * A preset deleted since, or a role it names outside the chosen mode, is left
 * out: that role then follows the project's roles, as an untouched menu would.
 */
export function defaultSeriesPlanFor(ownerUserId: string | null | undefined, ask: boolean): SeriesPlanAnswer | null {
  if (ask || !ownerUserId) return null;
  const def = dbApi.userSeriesPlanDefaultGet(ownerUserId);
  if (!def || !def.skipDialog) return null;
  const presets = dbApi.userPlanPresetsGet(ownerUserId);
  const primary = presets.find((p) => p.id === def.primaryPresetId);
  const fallback = presets.find((p) => p.id === def.fallbackPresetId);
  const roles: Partial<Record<(typeof SERIES_PLAN_ROLES)[number], SeriesPlanRoleConfig>> = {};
  for (const role of ROLES_BY_MODE[def.mode]) {
    const cfg: SeriesPlanRoleConfig = {};
    const main = primary?.roles[role];
    if (main) { cfg.backend = main.backend; cfg.model = main.model; }
    const fb = fallback?.roles[role];
    if (fb) { cfg.fallbackBackend = fb.backend; cfg.fallbackModel = fb.model; }
    if (Object.keys(cfg).length > 0) roles[role] = cfg;
  }
  const plan: SeriesPlanAnswer = { mode: def.mode, roles, note: DEFAULT_PLAN_NOTE };
  return validateSeriesPlanAnswer(plan) === null ? plan : null;
}
