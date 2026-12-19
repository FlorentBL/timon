/**
 * Who may see a job's integration row: the routes of the Kanban jobs and the
 * browser stream that announces their changes read the same rule.
 */
import { dbApi, taskRowVisible, type IntegrationRow } from './db.js';
import { integrationProject, integrationTaskProject } from './integration-project.js';
import { seriesVisibleTo } from './series-service.js';
import { rowVisible, type DbViewer } from './users/owned.js';

/**
 * Whether a caller may read a job's landing: the same rule as its series (the
 * pilot mission, or one of its tasks), else one of the tasks based on the
 * branch. "Not found" otherwise: a refusal would confirm the job exists.
 * Like the series, a task shared through its project does not open the job.
 */
export function integrationVisibleTo(viewer: DbViewer | null, row: IntegrationRow): boolean {
  if (!viewer) return false;
  if (viewer.isSuperadmin) return true;
  if (row.series_id && seriesVisibleTo(viewer, row.series_id)) return true;
  const project = integrationProject(row);
  // An unresolved PR must not grant access through a namesake branch in another repository.
  if (row.mode === 'pr' && project === null) return false;
  return dbApi.listTasksByBaseBranch(row.branch).some((task) => {
    if (!rowVisible(task, viewer, 'tasks') || !taskRowVisible(task, viewer)) return false;
    if (project === null) return true;
    if (row.project && task.project) return task.project === project;
    return integrationTaskProject(row, task) === project;
  });
}
