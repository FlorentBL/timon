/**
 * Work an account runs on a project after its membership changed
 * (`users/project-access.ts`, audit of 13/12/2026 § 4: "after Bob is removed
 * from X, his open and deferred accesses to X end").
 *
 * A mission, a queued task, a routine or a trigger acts in its account's name
 * long after it was started or saved. Each one asks here, at the moment it
 * would act, whether that account may still launch work on the project it
 * acts on:
 *  - `null`: it may (an install that is not members-only, no account behind
 *    the work, a superadmin, an owner, a contributor, an unregistered project);
 *  - `left`: it may not, and the membership source answers: the account was
 *    removed from the project, or lowered to reader;
 *  - `wait`: it may not, but no plugin names the members right now (the
 *    Multi-user plugin reloading, or switched off): nothing was withdrawn, so
 *    the work waits rather than being blocked or stopped for good.
 */
import { dbApi } from '../db.js';
import { isPluginOwner } from './api-tokens.js';
import { projectAllows, projectMembershipSourceHolder, projectSharingEnforced } from './project-access.js';

export type ProjectWorkRefusal = 'left' | 'wait';

export function projectWorkRefusal(ownerUserId: string | null | undefined, project: string | null | undefined): ProjectWorkRefusal | null {
  if (!projectSharingEnforced() || !ownerUserId || !project || isPluginOwner(ownerUserId)) return null;
  const account = dbApi.getUserById(ownerUserId);
  if (!account || account.is_superadmin) return null;
  if (!dbApi.getProjectRow(project)) return null;
  if (projectAllows({ id: account.id, isSuperadmin: false }, project, 'launch')) return null;
  return projectMembershipSourceHolder() === null ? 'wait' : 'left';
}

/** The account a mission runs for may no longer launch work on its project. */
export class ProjectAccessEndedError extends Error {
  readonly code = 'project_access_ended';
  constructor() {
    super('The account this mission runs for may no longer launch work on its project: nothing runs in its name there until a manager gives the access back.');
    this.name = 'ProjectAccessEndedError';
  }
}

/**
 * Throws when a mission's account was removed from the mission's project
 * (`left`). A `wait` lets the turn go: a plugin reload must not refuse every
 * member's turn, the sweep of running missions applies the grace.
 */
export function assertMissionProjectOpen(
  mission: { owner_user_id: string | null; task_id?: string | null; cwd_override?: string | null; agent_name: string } | undefined,
): void {
  if (!mission?.owner_user_id || !projectSharingEnforced()) return;
  if (projectWorkRefusal(mission.owner_user_id, dbApi.missionProjectOf(mission)) === 'left') throw new ProjectAccessEndedError();
}
