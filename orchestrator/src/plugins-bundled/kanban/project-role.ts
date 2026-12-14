/**
 * The project role behind a Kanban write (`docs/PROJECT-SHARING.md`).
 *
 * Once a project's board is shared, seeing a card no longer means owning it:
 * every write also asks the caller's role on the card's project, after the
 * account right of the route (`kanban:write`), which still applies.
 *
 *  - `edit`: change, close, delete a card or an idea, attach files, link an idea;
 *  - `launch`: create a card (the dispatcher runs it), retry it, promote an
 *    idea, run a pipeline;
 *  - `approve`: record that a card's work has merged.
 *
 * A card with no project, or one naming a slug nobody registered, has no role
 * to ask: the owner rule that made it visible decides alone, as before. So does
 * an install that never went members-only (`projectAccess` answers `open`).
 *
 * A project the caller may not see answers 404 without its slug: the slug of a
 * card's project often comes from its agent, which the caller named, and must
 * not tell them which project that agent works for.
 */
import type { Request, Response } from 'express';
import { apiError, type ApiErrorBody } from '../../api-error.js';
import { dbApi, taskProjectOf, type DbViewer, type TaskRow } from '../../db.js';
import { auditRequest } from '../../users/audit-actor.js';
import { forbiddenBody, viewerFromRequest, type ForbiddenBody } from '../../users/identity.js';
import { projectAccess, type ProjectAction } from '../../users/project-access.js';
import { agentProject } from './project-fence.js';

export type ProjectRoleRefusal = { status: 403 | 404; json: ApiErrorBody | ForbiddenBody };

/**
 * The rule without a request, for the plugin façades: `not_found` when the
 * viewer may not see the project, `forbidden` when its role there is too low,
 * null when it may (or when the slug names no registered project). A `null`
 * viewer is a plugin job, which `projectAccess` does not bound.
 */
export function projectRoleDenial(
  viewer: DbViewer | null | undefined, slug: string | null | undefined, action: ProjectAction,
): 'not_found' | 'forbidden' | null {
  if (!slug || !dbApi.getProjectRow(slug)) return null;
  const access = projectAccess(viewer, slug);
  if (access.actions.includes(action)) return null;
  return access.role === null ? 'not_found' : 'forbidden';
}

/** Why the caller may not do `action` on project `slug`, or null when it may. */
export function projectRoleRefusal(req: Request, slug: string | null, action: ProjectAction): ProjectRoleRefusal | null {
  if (!req.auth) return null;
  const denial = projectRoleDenial(viewerFromRequest(req), slug, action);
  if (!denial) return null;
  auditRequest(req, 'authz.denied', `project:${slug}:${action}`);
  if (denial === 'not_found') return { status: 404, json: apiError('project_not_found', 'project not found') };
  return { status: 403, json: forbiddenBody(req, { kind: 'project_role' }) };
}

/** Sends the refusal of `projectRoleRefusal`; true when the request stops there. */
export function rejectProjectRole(req: Request, res: Response, slug: string | null, action: ProjectAction): boolean {
  const refusal = projectRoleRefusal(req, slug, action);
  if (!refusal) return false;
  res.status(refusal.status).json(refusal.json);
  return true;
}

/** The same, for a card: its own project, else its agent's. */
export function rejectTaskProjectRole(
  req: Request, res: Response, task: Pick<TaskRow, 'project' | 'agent_name'>, action: ProjectAction,
): boolean {
  return rejectProjectRole(req, res, taskProjectOf(task), action);
}

/**
 * The projects a card puts to work when it starts: the one it names AND its
 * agent's. `taskProjectOf` stops at the card's own project, which is right for
 * reading it, but a card of X handed to an agent of Y runs in Y (its cwd, its
 * code): starting it must be allowed in both, or X's members would drive Y
 * through X. The card's project comes first, so its refusal wins.
 */
export function taskLaunchSlugs(project: string | null | undefined, agentName: string | null | undefined): string[] {
  const slugs: string[] = [];
  if (project) slugs.push(project);
  // Read fresh, not through the cached resolver of the board reads: a write
  // must see an agent moved a second ago.
  const agentSlug = agentName ? agentProject(agentName) : null;
  if (agentSlug && !slugs.includes(agentSlug)) slugs.push(agentSlug);
  return slugs;
}

/** Why the caller may not start a card of `project` on `agentName`, or null when it may. */
export function taskLaunchRefusal(
  req: Request, project: string | null | undefined, agentName: string | null | undefined,
): ProjectRoleRefusal | null {
  for (const slug of taskLaunchSlugs(project, agentName)) {
    const refusal = projectRoleRefusal(req, slug, 'launch');
    if (refusal) return refusal;
  }
  return null;
}

/** Sends the refusal of `taskLaunchRefusal`; true when the request stops there. */
export function rejectTaskLaunch(
  req: Request, res: Response, project: string | null | undefined, agentName: string | null | undefined,
): boolean {
  const refusal = taskLaunchRefusal(req, project, agentName);
  if (!refusal) return false;
  res.status(refusal.status).json(refusal.json);
  return true;
}
