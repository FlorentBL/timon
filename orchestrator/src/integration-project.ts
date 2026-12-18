import { loadConfig } from './agent-config.js';
import { dbApi, type IntegrationRow, type TaskRow } from './db.js';
import { taskProjectSlug } from './task-project.js';

/** Branch names are shared across repositories. Only the checkout used at
 *  dispatch can identify a task's project for this integration. */
export function integrationTaskProject(row: IntegrationRow, task: TaskRow): string | null {
  if (row.mode !== 'pr' || task.integration_mode !== 'pr' || task.base_branch !== row.branch) return null;
  try {
    const cfg = loadConfig(task.agent_name);
    return cfg.cwd === row.repo ? taskProjectSlug(task, cfg) : null;
  } catch {
    return null;
  }
}

/** Older jobs could be dispatched in PR mode without recording the agent's
 *  project. Without a specific task, never guess between different projects. */
export function integrationProject(row: IntegrationRow): string | null {
  if (row.project !== null || row.mode !== 'pr') return row.project;
  let project: string | null = null;
  const tasks = row.series_id ? dbApi.listTasksBySeries(row.series_id) : dbApi.listTasksByBaseBranch(row.branch);
  for (const task of tasks) {
    const slug = integrationTaskProject(row, task);
    if (!slug) continue;
    if (project && project !== slug) return null;
    project = slug;
  }
  return project;
}
