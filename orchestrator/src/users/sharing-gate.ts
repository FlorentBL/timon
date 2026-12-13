/**
 * Project sharing at the door of every route keyed by a project or an agent
 * (`users/project-access.ts`, `users/agent-access.ts`, TODO #1119).
 *
 * Several modules serve routes about ONE project (`/api/projects/:slug/…`,
 * its memory, its index watcher, its containers, its git remote) or about ONE
 * agent (`/api/agents/:name/…`: config, identity docs, memory, files, git,
 * skills). Gating each handler leaves the next route written without it; this
 * middleware, mounted after authentication and before any module, answers for
 * all of them, the third-party ones included:
 *
 *  - a project or an agent of a project the caller may not see gets the 404 a
 *    missing one gets, the same code the module itself answers: a member of X
 *    never learns that Y, or one of Y's agents, exists;
 *  - a member whose role is too low for the method gets a 403
 *    `project_role_denied`: a read needs `view`, a write `edit`, deleting or
 *    renaming an agent `administer` (the routes that need more still check it).
 *
 * It decides nothing else: an unknown project or agent, an agent attached to no
 * project, an install that never went members-only and a caller with no account
 * behind it (the operator, a plugin job) pass through to the route, which keeps
 * every check it had.
 */
import type { NextFunction, Request, Response } from 'express';
import { apiError } from '../api-error.js';
import { agentProjectAccess } from './agent-access.js';
import { auditRequest } from './audit-actor.js';
import { forbidden, viewerFromRequest } from './identity.js';
import { projectAccess, projectSharingEnforced, type ProjectAccess, type ProjectAction } from './project-access.js';

/** Path prefixes whose next segment is a project slug. */
const PROJECT_PREFIXES: readonly (readonly string[])[] = [
  ['api', 'projects'],
  ['api', 'memory', 'projects'],
  ['api', 'grepai'],
  ['api', 'docker'],
  ['api', 'git-remote'],
];

/** Fixed segments of those prefixes that name a collection, not a project. */
const PROJECT_COLLECTION_SEGMENTS = new Set(['activity', 'scores', 'score', 'demo']);

/** Path prefixes whose next segment is an agent name. */
const AGENT_PREFIX = ['api', 'agents'] as const;

/** Reads an agent into a workflow of the caller's own: a read of the agent. */
const AGENT_IMPORT_PREFIX = ['api', 'workflows', 'import', 'agent'] as const;

/** Fixed segments of `/api/agents/…` that name a collection or a verb, not an agent. */
const AGENT_COLLECTION_SEGMENTS = new Set(['spawn', 'active', 'main', 'ephemeral']);

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

type Target = { kind: 'project' | 'agent'; key: string; rest: string[]; read?: true };

function segmentsOf(path: string): string[] | null {
  try {
    return path.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  } catch {
    return null; // a malformed escape: the route refuses it as it always did
  }
}

function startsWith(segments: readonly string[], prefix: readonly string[]): boolean {
  return prefix.every((part, i) => segments[i] === part);
}

/** The project or the agent a path is about, or null for any other path. */
export function sharingTargetOf(path: string): Target | null {
  const segments = segmentsOf(path);
  if (!segments) return null;
  for (const prefix of PROJECT_PREFIXES) {
    const key = segments[prefix.length];
    if (startsWith(segments, prefix) && key && !PROJECT_COLLECTION_SEGMENTS.has(key)) {
      return { kind: 'project', key, rest: segments.slice(prefix.length + 1) };
    }
  }
  const key = segments[AGENT_PREFIX.length];
  if (startsWith(segments, AGENT_PREFIX) && key && !AGENT_COLLECTION_SEGMENTS.has(key)) {
    return { kind: 'agent', key, rest: segments.slice(AGENT_PREFIX.length + 1) };
  }
  const imported = segments[AGENT_IMPORT_PREFIX.length];
  if (startsWith(segments, AGENT_IMPORT_PREFIX) && imported) {
    return { kind: 'agent', key: imported, rest: segments.slice(AGENT_IMPORT_PREFIX.length + 1), read: true };
  }
  return null;
}

/** What `method` on the target asks of the caller's role on the project. */
export function sharingActionOf(method: string, target: Target): ProjectAction {
  const verb = method.toUpperCase();
  if (target.read) return 'view';
  if (target.kind === 'agent') {
    const [sub] = target.rest;
    // Opening its folder on this machine, taking back one's own approvals:
    // reads of the agent.
    if (sub === 'files' && target.rest[1] === 'reveal') return 'view';
    if (sub === 'approvals' && verb === 'DELETE') return 'view';
    if (sub === undefined && verb === 'DELETE') return 'administer';
    if (sub === 'rename') return 'administer';
  }
  return READ_METHODS.has(verb) ? 'view' : 'edit';
}

/** A project named in the query (`?slug=`, `?project=`) of a gated route: it must be visible too. */
function queriedProjects(req: Request): string[] {
  const out: string[] = [];
  for (const key of ['slug', 'project']) {
    const value = req.query?.[key];
    if (typeof value === 'string' && value && value !== '*') out.push(value);
  }
  return out;
}

function hidden(req: Request, res: Response, target: Target): void {
  auditRequest(req, 'authz.denied', `${target.kind}:${target.key}`);
  if (target.kind === 'agent') res.status(404).json(apiError('agent_not_found', 'agent not found'));
  else res.status(404).json(apiError('project_not_found', `project not found: ${target.key}`));
}

/** True when the answer is sent. */
function refuse(req: Request, res: Response, target: Target, access: ProjectAccess, action: ProjectAction): boolean {
  if (access.actions.includes(action)) return false;
  if (access.role === null) hidden(req, res, target);
  else forbidden(req, res, { kind: 'project_role' });
  return true;
}

export function createProjectSharingGate() {
  return function projectSharingGate(req: Request, res: Response, next: NextFunction): void {
    // Cheap exits first: this runs on every request.
    if (!req.auth || !projectSharingEnforced()) { next(); return; }
    const target = sharingTargetOf(req.path);
    if (!target) { next(); return; }
    const viewer = viewerFromRequest(req);
    const action = sharingActionOf(req.method, target);
    if (target.kind === 'project') {
      if (refuse(req, res, target, projectAccess(viewer, target.key), action)) return;
    } else {
      const reach = agentProjectAccess(viewer, target.key);
      if (reach && refuse(req, res, target, reach.access, action)) return;
    }
    for (const slug of queriedProjects(req)) {
      const access = projectAccess(viewer, slug);
      // A project named only to read from it: being able to see it is enough.
      if (access.role === null) { hidden(req, res, { kind: 'project', key: slug, rest: [] }); return; }
    }
    next();
  };
}
