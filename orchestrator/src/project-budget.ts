/**
 * A project's optional token budget over a rolling day or week (issue #87).
 *
 * What counts is the figure `timon project usage` prints (`projectUsage`): the
 * input plus output tokens of the project's task missions, the cache apart.
 * One computation, so the screen and the cap can never disagree.
 *
 * At the ceiling the dispatcher starts no new task mission for the project; a
 * running turn and a person's conversation are never touched. A warning is
 * raised at 80 % and another at the ceiling, once per crossing: the level
 * already told is stored with the project, so a restart does not repeat it, and
 * it goes down again once the window frees or the budget is raised.
 *
 * A project with no budget costs one read of the projects table
 * per dispatcher tick and nothing else.
 */
import { daemonMessage } from './daemon-message.js';
import { dbApi } from './db.js';
import { createNotification } from './notifications.js';
import { projectUsage } from './project-usage.js';
import { readMetaFile, writeMeta } from './projects.js';

export const BUDGET_PERIOD_MS = { day: 86_400_000, week: 7 * 86_400_000 } as const;
export type BudgetPeriod = keyof typeof BUDGET_PERIOD_MS;
/** Far above any real consumption, still an exact integer. */
export const MAX_BUDGET_TOKENS = 1_000_000_000_000_000;
const WARNING_RATIO = 0.8;

export type ProjectBudget = { tokens: number; period: BudgetPeriod };
export type BudgetStatus = { project: string; budget: ProjectBudget; used: number; reached: boolean };

function budgetOf(tokens: unknown, period: unknown): ProjectBudget | null {
  if (typeof tokens !== 'number' || !Number.isInteger(tokens) || tokens <= 0) return null;
  return period === 'day' || period === 'week' ? { tokens, period } : null;
}

export function projectBudget(slug: string): ProjectBudget | null {
  const row = dbApi.getProjectRow(slug);
  return row ? budgetOf(row.budget_tokens, row.budget_period) : null;
}

/** Tokens the project consumed over the budget's window ending at `now`. */
export function budgetUsedTokens(slug: string, period: BudgetPeriod, now: number = Date.now()): number {
  const { total } = projectUsage(slug, now - BUDGET_PERIOD_MS[period], now);
  return total.input_tokens + total.output_tokens;
}

export function budgetStatus(slug: string, budget: ProjectBudget, now: number = Date.now()): BudgetStatus {
  const used = budgetUsedTokens(slug, budget.period, now);
  return { project: slug, budget, used, reached: used >= budget.tokens };
}

/** Writes the budget (null removes it). A project known only by its folder gets its row first. Throws when it does not exist. */
export function setProjectBudget(slug: string, budget: ProjectBudget | null): void {
  if (!dbApi.getProjectRow(slug)) writeMeta(slug, readMetaFile(slug) ?? {});
  if (!dbApi.setProjectBudget(slug, budget?.tokens ?? null, budget?.period ?? null)) {
    throw new Error(`project not found: ${slug}`);
  }
}

/** The warning a status calls for: 0 none, 80 near the ceiling, 100 at it. */
function levelOf(status: BudgetStatus): number {
  if (status.reached) return 100;
  return status.used >= status.budget.tokens * WARNING_RATIO ? 80 : 0;
}

function tell(status: BudgetStatus, level: number, ownerUserId: string | null): void {
  const { project, used } = status;
  const { tokens: budget, period } = status.budget;
  const window = period === 'day' ? '24 hours' : '7 days';
  const figures = `${used.toLocaleString('en-US')} of ${budget.toLocaleString('en-US')} tokens over the last ${window}`;
  createNotification(level === 100
    ? {
      type: 'alert',
      urgent: true,
      title: `Token budget reached: ${project}`,
      body: `${figures}. No new task mission starts for this project until the window frees up or the budget changes.`,
      message: daemonMessage('project_budget_reached', { project, used, budget, period }),
      ownerUserId,
    }
    : {
      type: 'alert',
      urgent: false,
      title: `Token budget at 80%: ${project}`,
      body: `${figures}.`,
      message: daemonMessage('project_budget_warning', { project, used, budget, period }),
      ownerUserId,
    });
}

/**
 * Reads every budgeted project, raises the warnings newly crossed and returns
 * those at their ceiling. A project whose usage cannot be read is logged and
 * left unheld: a broken figure must not freeze its work.
 */
export function sweepProjectBudgets(now: number = Date.now()): Map<string, BudgetStatus> {
  const reached = new Map<string, BudgetStatus>();
  for (const row of dbApi.listProjectBudgets()) {
    const budget = budgetOf(row.budget_tokens, row.budget_period);
    if (!budget) continue;
    try {
      const status = budgetStatus(row.slug, budget, now);
      if (status.reached) reached.set(row.slug, status);
      const level = levelOf(status);
      const told = row.budget_alert ?? 0;
      if (level === told) continue;
      if (level > told) tell(status, level, row.owner_user_id);
      dbApi.setProjectBudgetAlert(row.slug, level);
    } catch (err) {
      console.error(`[budget] project ${row.slug}: ${(err as Error).message}`);
    }
  }
  return reached;
}
