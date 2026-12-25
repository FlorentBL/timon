/**
 * Module `@timon/projects` — projects: list, meta, activity, roles per task
 * type, and the uploaded images that illustrate them. Tier `std`: the module
 * switches off, the helpers of `projects.ts` stay readable by the others.
 *
 * Routes extracted verbatim from `index.ts` (step 1.4).
 */
import type { Router } from 'express';
import { listAgents, loadConfig } from '../../agent.js';
import { db, dbApi } from '../../db.js';
import { autoColorFor, listProjects, readMeta, readRoles, type RoleSpec, writeRoles } from '../../projects.js';
import { ProjectHasAgentsError, removeProject, type AgentsFate } from '../../project-removal.js';
import { ensureProjectOrchestrator, inheritedLlm, previewRoleAgent, roleForTaskType } from '../../agent-seed.js';
import { readProjectIcon, saveProjectIcon } from '../../uploads.js';
import { librarianFor } from '../../doc-task.js';
import { createDemoProject } from '../../project-demo.js';
import { rejectIfDenied, rejectIfProjectDenied, requireAuth, viewerFromRequest } from '../../users/identity.js';
import { visibleProjectSlugs } from '../../users/project-access.js';
import { agentVisibleTo } from '../../users/agent-access.js';
import { rejectIfAgentDenied, rejectIfFolderOutOfReach } from '../../users/sharing-gate.js';
import { agentConfigRefusal, agentWideningDenied, isPrivilegedCaller, overrideAuthority, rejectOverride } from '../../users/privileged-overrides.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  announceProjectUpdated, createProjectFromBody, parseRoleSpecInput, ProjectServiceError, roleAgentCwdError,
  setProjectRoleFromInput, TASK_ROLES, updateProjectFromBody,
} from '../../project-service.js';
import { todoOriginFromRequest } from '../../todo-origin.js';
import { createWorkspace, deleteWorkspace, getWorkspace, listWorkspaceRecords, updateWorkspace } from '../../workspaces.js';
import { apiError } from '../../api-error.js';
import { agentsInMission, projectsActivityResponseSchema, workspaceMissionsPerDay } from './activity.js';
import { delegatingAgent, UNKNOWN_CALLER } from '../../delegation-guard.js';
import { mainAgentName } from '../../main-agent.js';
import { auditRequest } from '../../users/audit-actor.js';
import { defaultPipelineWriteRefusal, storedDefaultPipeline, viewerPipelineLookup, writeDefaultPipeline } from '../../project-default-pipeline.js';
import { agentProject } from '../kanban/project-fence.js';

const HEX_COLOR = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const AGENT_NAME = z.string().trim().min(1).max(120);
/** An address the daemon serves; the picture behind it is checked by `workspaces.ts`. */
const WORKSPACE_LOGO = z.string().max(500);
const WorkspaceCreate = z.object({
  name: z.string().trim().min(1).max(60),
  color: HEX_COLOR.nullable().optional(),
  lead_agent: AGENT_NAME.nullable().optional(),
  logo: WORKSPACE_LOGO.nullable().optional(),
}).strict();
const WorkspacePatch = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  color: HEX_COLOR.nullable().optional(),
  lead_agent: AGENT_NAME.nullable().optional(),
  logo: WORKSPACE_LOGO.nullable().optional(),
}).strict();

/** The service's refusal as the route answers it; a cwd refusal also leaves its audit trail. */
function answerProjectError(req: Request, res: Response, err: unknown): void {
  if (!(err instanceof ProjectServiceError)) {
    res.status(500).json(apiError('project_request_failed', (err as Error).message, { detail: (err as Error).message }));
    return;
  }
  if (err.audit) {
    rejectOverride(req, res, err.audit.action, err.audit.target, err.message);
    return;
  }
  if (err.code === 'not_found') { res.status(404).json(apiError('project_not_found', err.message)); return; }
  res.status(err.code === 'forbidden' ? 403 : 400).json(apiError('project_refused', err.message, { detail: err.message }));
}

/**
 * A role pin runs over the agent's own config at dispatch: a non-privileged
 * caller may not pin more than it could give an agent itself (the plugin
 * facade already held to this). Judged on the spec as it will be stored, and
 * against the pin already there, so an unchanged admin pin re-sent with the
 * others is not refused.
 */
function roleLlmRefusal(req: Request, slug: string, role: string, spec: RoleSpec | null): string | null {
  if (!spec) return null;
  let current: RoleSpec | undefined;
  try { current = readRoles(slug)[role as keyof ReturnType<typeof readRoles>]; } catch { current = undefined; }
  // A role's MCP servers replace its agent's at dispatch: attaching a stdio one
  // there needs a person, whatever an agent's token holds (same rule as the
  // agent's own `mcp_servers`). What the pin or the agent already holds passes.
  if (spec.mcp_servers) {
    let agentServers: string[] = [];
    try { agentServers = loadConfig(spec.agent).mcp_servers ?? []; } catch { /* unknown agent: holds none */ }
    const widening = agentWideningDenied(
      req,
      { mcp_servers: spec.mcp_servers },
      { mcp_servers: [...(current?.mcp_servers ?? []), ...agentServers] },
      { mcp_servers: `role ${role} mcp_servers` },
    );
    if (widening) return widening;
  }
  if (isPrivilegedCaller(req)) return null;
  const llm: Record<string, unknown> = {};
  if (spec.backend !== undefined) llm.backend = spec.backend;
  if (spec.model !== undefined) llm.model = spec.model;
  if (spec.permission_mode !== undefined) llm.permission_mode = spec.permission_mode;
  if (!Object.keys(llm).length) return null;
  const pinned = current
    ? { backend: current.backend ?? undefined, model: current.model ?? undefined, permission_mode: current.permission_mode ?? undefined }
    : null;
  return agentConfigRefusal(llm, pinned, overrideAuthority(req));
}

/**
 * Sends a 403 when the caller is a mission of an agent attached to another
 * project than `slug`: the rule Kanban writes keep (`kanban/project-fence.ts`).
 * A person, an operator, the main agent and an unattached agent pass.
 */
function rejectForeignProject(req: Request, res: Response, slug: string): boolean {
  const caller = delegatingAgent(req);
  if (caller === null || caller === mainAgentName()) return false;
  const own = caller === UNKNOWN_CALLER ? 'unknown' : agentProject(caller);
  if (own === null || own.toLowerCase() === slug.toLowerCase()) return false;
  const detail = own === 'unknown'
    ? 'this mission no longer exists, so it may not change a project\'s default pipeline'
    : `agent "${caller}" belongs to project "${own}" and may not change the default pipeline of project "${slug}"`;
  auditRequest(req, 'project.cross_project_denied', `${caller} (${own}) → ${slug}`);
  res.status(403).json(apiError('project_refused', `refused: ${detail}`, { detail }));
  return true;
}

/** Who writes, as the shared operations need it. */
const writerOf = (req: Request) => ({ privileged: isPrivilegedCaller(req), origin: todoOriginFromRequest(req) });

export function registerRoutes(app: Router): void {
  app.get('/api/projects', (req, res) => {
    // Returns the slugs + their aggregated meta to avoid an N+1 fan-out
    // on the UI side (agents canvas and workspace picker both call it).
    // The returned colour is always defined: meta.color if present,
    // otherwise auto-derived from the name/slug so that consumers have
    // a visual signature even when the user configured nothing.
    // Project sharing: a member lists only its projects, a member of X never
    // learns that Y exists (`users/project-access.ts`).
    const visible = visibleProjectSlugs(viewerFromRequest(req));
    const slugs = visible === null ? listProjects() : listProjects().filter((slug) => visible.has(slug));
    const projects = slugs.map((slug) => {
      const meta = readMeta(slug);
      return {
        slug,
        ...meta,
        color: meta.color || autoColorFor(meta.name || slug),
      };
    });
    // Names of every pole, empty ones included (the table), which also
    // covers every tag a project carries (synced into the table on read).
    res.json({ projects, workspaces: listWorkspaceRecords().map((w) => w.name).sort() });
  });

  // Poles. Reads are open like the project list; writing one is
  // `projects:manage`, the same permission as creating the projects it groups.
  app.get('/api/workspaces', (req, res) => {
    const viewer = viewerFromRequest(req);
    const visible = visibleProjectSlugs(viewer);
    try {
      const workspaces = listWorkspaceRecords();
      if (visible === null) { res.json({ workspaces }); return; }
      // A pole's lead is an agent like any other: one of a project the caller
      // may not see is not named.
      res.json({
        workspaces: workspaces.map((w) => ({
          ...w,
          projects: w.projects.filter((slug) => visible.has(slug)),
          lead_agent: w.lead_agent && agentVisibleTo(viewer, w.lead_agent) ? w.lead_agent : null,
        })),
      });
    }
    catch (err) { res.status(500).json(apiError('project_request_failed', (err as Error).message, { detail: (err as Error).message })); }
  });

  app.post('/api/workspaces', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    const parsed = WorkspaceCreate.safeParse(req.body);
    if (!parsed.success) {
      const detail = parsed.error.issues.map((i) => i.message).join('; ');
      res.status(400).json(apiError('invalid_detail', detail, { detail }));
      return;
    }
    // A pole's lead must be an agent the caller may see.
    if (parsed.data.lead_agent && rejectIfAgentDenied(req, res, parsed.data.lead_agent, 'view')) return;
    try { res.status(201).json({ workspace: createWorkspace(parsed.data) }); }
    catch (err) { res.status(400).json(apiError('workspace_refused', (err as Error).message, { detail: (err as Error).message })); }
  });

  app.patch('/api/workspaces/:slug', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    const parsed = WorkspacePatch.safeParse(req.body);
    if (!parsed.success) {
      const detail = parsed.error.issues.map((i) => i.message).join('; ');
      res.status(400).json(apiError('invalid_detail', detail, { detail }));
      return;
    }
    if (!getWorkspace(req.params.slug)) {
      res.status(404).json(apiError('workspace_unknown', 'unknown workspace'));
      return;
    }
    if (parsed.data.lead_agent && rejectIfAgentDenied(req, res, parsed.data.lead_agent, 'view')) return;
    try { res.json({ workspace: updateWorkspace(req.params.slug, parsed.data) }); }
    catch (err) { res.status(400).json(apiError('workspace_refused', (err as Error).message, { detail: (err as Error).message })); }
  });

  app.delete('/api/workspaces/:slug', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    if (!getWorkspace(req.params.slug)) {
      res.status(404).json(apiError('workspace_unknown', 'unknown workspace'));
      return;
    }
    try { deleteWorkspace(req.params.slug); res.json({ ok: true }); }
    catch (err) { res.status(400).json(apiError('workspace_refused', (err as Error).message, { detail: (err as Error).message })); }
  });

  // Signed-in callers only: the live part names the agents in a mission, and
  // both new parts are scoped to the caller's own missions.
  app.get('/api/projects/activity', (req, res) => {
    if (!requireAuth(req, res)) return;
    try {
      const visible = visibleProjectSlugs(viewerFromRequest(req));
      const seen = visible === null ? null : new Set([...visible].map((slug) => slug.toLowerCase()));
      const byProject = new Map<string, number>();
      const bump = (slug: string | null | undefined, at: number | null | undefined) => {
        if (!slug || !at) return;
        const key = slug.toLowerCase();
        if (seen && !seen.has(key)) return;
        byProject.set(key, Math.max(byProject.get(key) ?? 0, at));
      };

      for (const row of dbApi.listProjectRows()) bump(row.slug, row.last_activity);

      const agents = listAgents();
      const projectOfAgent = new Map<string, string>();
      for (const a of agents) {
        if (a.project) projectOfAgent.set(a.name, a.project);
      }
      for (const r of dbApi.lastActivityByAgent()) {
        bump(projectOfAgent.get(r.agent_name), r.at);
      }

      const viewer = viewerFromRequest(req);
      const now = Date.now();
      // The caller's own missions, still filtered: removed from a project, one
      // no longer learns who works on it.
      const inMission = Object.entries(agentsInMission(agents, viewer, now)).filter(([slug]) => !seen || seen.has(slug));
      res.json(projectsActivityResponseSchema.parse({
        activity: Object.fromEntries(byProject),
        in_mission: Object.fromEntries(inMission),
        ...workspaceMissionsPerDay(listWorkspaceRecords(), agents, viewer, now),
      }));
    } catch (err) {
      res.status(500).json(apiError('project_request_failed', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  // Creating, deleting or reconfiguring a project (its `cwd` widens the set
  // of directories a spawn override may target — `privileged-overrides.ts`)
  // is `projects:manage` (SECU-USERS U-3). Reads stay open: slugs and meta
  // are what every picker needs.
  app.post('/api/projects', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    // Project sharing: registering another project's folder (or one around it)
    // would hand its files to the new project's owner.
    if (rejectIfFolderOutOfReach(req, res, [(req.body as { cwd?: unknown } | undefined)?.cwd])) return;
    try {
      // The account behind the request (a mission's launcher included) owns
      // what it registers; the operator's daemon token is no account.
      const { project, warnings } = createProjectFromBody(req.body, { ...writerOf(req), ownerUserId: req.auth?.user?.id ?? null });
      // The onboarding tour asks for it: a project it creates has its own
      // orchestrator, under the main agent, for its coder to report to. Route
      // only — the plugin facade runs in jobs, which have no cwd to seed from.
      const orchestrator = (req.body as { with_orchestrator?: unknown } | undefined)?.with_orchestrator === true
        ? ensureProjectOrchestrator(project.slug, { cwd: project.cwd ?? null, inherit: inheritedLlm(req.auth?.missionId) })
        : undefined;
      res.json({
        project,
        ...(orchestrator !== undefined ? { orchestrator } : {}),
        ...(warnings.length ? { warnings } : {}),
      });
    } catch (err) { answerProjectError(req, res, err); }
  });

  // The developer tour's sample repository: same right as any project creation.
  app.post('/api/projects/demo', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    try {
      res.json(createDemoProject({
        inherit: inheritedLlm(req.auth?.missionId),
        origin: todoOriginFromRequest(req),
        ownerUserId: req.auth?.user?.id ?? null,
      }));
    } catch (err) {
      res.status(500).json(apiError('demo_project_failed', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.post('/api/uploads/projects', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    const body = (req.body && typeof req.body === 'object') ? req.body as Record<string, unknown> : {};
    try {
      res.json(saveProjectIcon(body));
    } catch (err) {
      res.status(400).json(apiError('icon_invalid', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.get('/api/uploads/projects/:file', (req, res) => {
    try {
      const { bytes, contentType } = readProjectIcon(req.params.file);
      res.setHeader('content-type', contentType);
      res.setHeader('cache-control', 'public, max-age=31536000, immutable');
      res.send(bytes);
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'not found') { res.status(404).json(apiError('not_found', msg)); return; }
      res.status(400).json(apiError('icon_invalid', msg, { detail: msg }));
    }
  });

  // What becomes of the project's agents is the caller's call: `?agents=delete|detach` or
  // `?agents=move&to=<slug>`. Without it, a project that still has agents is refused (409)
  // and the agents are listed, instead of being orphaned behind the user's back.
  const projectRemovalQuery = z.object({
    agents: z.enum(['delete', 'detach', 'move']).optional(),
    to: z.string().min(1).max(100).optional(),
  }).strict().refine((q) => (q.agents === 'move') === (q.to !== undefined), {
    message: '`to` goes with `agents=move`, and only with it',
  });

  app.delete('/api/projects/:slug', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    if (rejectIfProjectDenied(req, res, req.params.slug, 'administer')) return;
    const query = projectRemovalQuery.safeParse(req.query);
    if (!query.success) {
      const detail = query.error.issues[0]?.message ?? 'invalid query';
      res.status(400).json(apiError('invalid_detail', detail, { detail }));
      return;
    }
    const { agents, to } = query.data;
    // Deleting, detaching or moving agents changes agents, not just the project.
    if (agents && rejectIfDenied(req, res, 'agents:manage')) return;
    // The project they move to is written too: the caller must be able to edit it.
    if (to && rejectIfProjectDenied(req, res, to, 'edit')) return;
    try {
      const fate: AgentsFate | undefined = agents === 'move' ? { mode: 'move', to: to! } : agents ? { mode: agents } : undefined;
      res.json({ ok: true, ...removeProject(req.params.slug, fate) });
    } catch (err) {
      if (err instanceof ProjectHasAgentsError) {
        res.status(409).json({ ...apiError('project_has_agents', err.message, { count: err.agents.length }), agents: err.agents });
        return;
      }
      res.status(400).json(apiError('project_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.get('/api/projects/:slug/meta', (req, res) => {
    if (rejectIfProjectDenied(req, res, req.params.slug, 'view')) return;
    try { res.json({ meta: { ...readMeta(req.params.slug), default_pipeline: storedDefaultPipeline(req.params.slug) } }); }
    catch (err) { res.status(400).json(apiError('project_refused', (err as Error).message, { detail: (err as Error).message })); }
  });

  app.put('/api/projects/:slug/meta', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    if (rejectIfProjectDenied(req, res, req.params.slug, 'administer')) return;
    const slug = req.params.slug;
    const body = req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : null;
    const settingDefault = body !== null && 'default_pipeline' in body;
    // The default pipeline is the project's: a mission of another project's agent may not set it.
    if (settingDefault && rejectForeignProject(req, res, slug)) return;
    // Judged before anything is written: a refused default leaves the meta untouched.
    const refusal = settingDefault
      ? defaultPipelineWriteRefusal(slug, body.default_pipeline, viewerPipelineLookup(viewerFromRequest(req)))
      : null;
    if (refusal) {
      res.status(refusal.code === 'not_found' ? 404 : 400).json(refusal.code === 'not_found'
        ? apiError('project_not_found', refusal.message)
        : apiError('project_refused', refusal.message, { detail: refusal.message }));
      return;
    }
    // A new folder must not take in another project's files.
    const cwd = (req.body as { cwd?: unknown } | undefined)?.cwd;
    if (cwd !== dbApi.getProjectRow(slug)?.cwd && rejectIfFolderOutOfReach(req, res, [cwd])) return;
    try {
      const { meta, warnings } = updateProjectFromBody(slug, req.body, writerOf(req));
      if (settingDefault) {
        writeDefaultPipeline(slug, body.default_pipeline as string | null);
        announceProjectUpdated(slug, ['default_pipeline'], writerOf(req).origin);
      }
      res.json({ meta: { ...meta, default_pipeline: storedDefaultPipeline(slug) }, ...(warnings.length ? { warnings } : {}) });
    } catch (err) { answerProjectError(req, res, err); }
  });

  app.get('/api/projects/:slug/roles', (req, res) => {
    if (rejectIfProjectDenied(req, res, req.params.slug, 'view')) return;
    try {
      const roles = readRoles(req.params.slug);
      // `resolved` says WHO would actually run each kind of task — the pin if
      // there is one, else the agent of the project that carries the role,
      // else the name that would be created on the first task. Without it, a
      // screen showing roles.json shows the exception and hides the rule: most
      // projects pin nothing and are dispatched by role.
      const resolved: Record<string, unknown> = {};
      for (const type of TASK_ROLES) {
        const preview = previewRoleAgent(req.params.slug, roleForTaskType(type), roles[type]);
        if (preview) resolved[type] = preview;
      }
      // `doc` is not a convention role: the doc task goes to the librarian,
      // found the way the doc-task creator finds it (pins in roles.json play
      // no part there, so none here either). Nobody: no entry, no doc task.
      const librarian = librarianFor(req.params.slug);
      if (librarian) resolved.doc = { agent: librarian, source: 'role', exists: true };
      res.json({ roles, resolved });
    } catch (err) {
      res.status(400).json(apiError('project_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.put('/api/projects/:slug/roles', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    if (rejectIfProjectDenied(req, res, req.params.slug, 'administer')) return;
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object') {
      res.status(400).json(apiError('invalid_body', 'body must be an object {role: {agent, model?, permission_mode?}}'));
      return;
    }
    const force = body.force === true;
    const roles: Record<string, RoleSpec> = {};
    for (const [k, v] of Object.entries(body)) {
      if (k === 'force') continue; // override flag, not a role
      if (!(TASK_ROLES as string[]).includes(k)) {
        res.status(400).json(apiError('role_invalid', `invalid role "${k}"`, { role: k }));
        return;
      }
      const spec = parseRoleSpecInput(v);
      if (spec) {
        // A pinned agent runs the project's tasks: the caller must be able to launch it.
        if (rejectIfAgentDenied(req, res, spec.agent, 'launch')) return;
        const err = roleAgentCwdError(req.params.slug, k, spec.agent, force);
        if (err) { res.status(400).json(apiError('role_agent_refused', err, { detail: err })); return; }
        const refusal = roleLlmRefusal(req, req.params.slug, k, spec);
        if (refusal) { rejectOverride(req, res, 'project.role_denied', `${req.params.slug}/${k}`, refusal); return; }
        roles[k] = spec;
      }
    }
    try {
      const written = writeRoles(req.params.slug, roles);
      announceProjectUpdated(req.params.slug, ['roles'], todoOriginFromRequest(req));
      res.json({ roles: written });
    } catch (err) {
      res.status(400).json(apiError('project_refused', (err as Error).message, { detail: (err as Error).message }));
    }
  });

  app.patch('/api/projects/:slug/roles/:role', (req, res) => {
    if (rejectIfDenied(req, res, 'projects:manage')) return;
    if (rejectIfProjectDenied(req, res, req.params.slug, 'administer')) return;
    try {
      const force = (req.body as Record<string, unknown> | undefined)?.force === true;
      const pinned = parseRoleSpecInput(req.body);
      if (pinned && rejectIfAgentDenied(req, res, pinned.agent, 'launch')) return;
      const refusal = roleLlmRefusal(req, req.params.slug, req.params.role, pinned);
      if (refusal) { rejectOverride(req, res, 'project.role_denied', `${req.params.slug}/${req.params.role}`, refusal); return; }
      res.json({ roles: setProjectRoleFromInput(req.params.slug, req.params.role, req.body, { force, origin: todoOriginFromRequest(req) }) });
    } catch (err) { answerProjectError(req, res, err); }
  });
}
