/**
 * A plugin's operator grants, from the app (bell, request dialog, plugin sheet):
 *
 *   GET  /api/plugins/-/rights/:id                  → what it declares and where each right stands
 *   POST /api/plugins/-/rights/:id/withdraw         { scope } → withdrawn, the rights again
 *   POST /api/plugins/-/rights/:id/spawn-approver   { approver? } → whose subscription its missions use, the rights again
 *   POST /api/plugins/-/policy/:id                  { scope } → allowed, without a pending request
 *   GET  /api/plugins/-/permission-requests         → the requests waiting for a decision
 *   POST /api/plugins/-/permission-requests/:id     { decision } → approved or refused
 *
 * `pluginPolicy.spawn.approved`, `pluginPolicy.http.byPlugin` and
 * `pluginPolicy.kanban.projects` are written by
 * `policy-grants.ts` alone, here and from the install sheet. A superadmin
 * SIGNED IN TO THE APP only: not the daemon token, not a mission token even
 * when its launcher is a superadmin, not a plugin's own token, so a plugin never
 * approves itself. Anonymous is 401. `spawn.denied` wins (409 `spawn-denied`).
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { isValidAgentName } from '../../agent-name.js';
import { PluginPolicyGrantError, declaresPluginPolicyScope, grantPluginPolicyScope, withdrawPluginPolicyScope } from '../../plugins/policy-grants.js';
import { listPluginPolicyRights } from '../../plugins/policy-rights.js';
import {
  denyPluginPermissionRequest, pendingPluginPermissionRequests, type PluginPermissionRequest,
  type PluginPolicyScope,
} from '../../plugins/permission-requests.js';
import {
  PluginMcpAttachError, answerPermissionRequestCard, currentPluginMcpAttach, grantPluginMcpAttach, withdrawPluginMcpAttachment,
} from '../../plugins/mcp-attach.js';
import { answerPluginSpawnCard } from '../../plugins/policy.js';
import {
  forgetPluginSpawnApprover, operatorSpawnApprover, recordPluginSpawnApprover, spawnApproverBasis,
} from '../../plugins/spawn-approver.js';
import { listProjects } from '../../projects.js';
import { loaderFromApp } from '../../plugins/runtime.js';
import { PLUGIN_MCP_SERVER_ID_RE, type PluginManifest } from '../../plugins/manifest.js';
import { auditRequest } from '../../users/audit-actor.js';
import { forbidden, isSessionAuth } from '../../users/identity.js';

const REQUESTS = '/api/plugins/-/permission-requests';
const POLICY = '/api/plugins/-/policy/:id';
const RIGHTS = '/api/plugins/-/rights/:id';
// The slug alphabet of `projects.ts`: what a grant names must be spellable as a project.
const PROJECT_SLUG_RE = /^[A-Za-z0-9._-]{1,64}$/;
const scopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('missions:spawn') }).strict(),
  z.object({ kind: z.literal('http:outbound'), host: z.string().min(1).max(255) }).strict(),
  z.object({ kind: z.literal('kanban:read:project'), project: z.string().regex(PROJECT_SLUG_RE) }).strict(),
]);
// Absent: the caller. Present: the id or email of another active superadmin.
const spawnApproverSchema = z.strictObject({ approver: z.string().trim().min(1).max(320).optional() });
const decisionSchema = z.object({ decision: z.enum(['approve', 'deny']) }).strict();
const pluginIdSchema = z.string().regex(/^[a-z0-9-]{3,40}$/);
const requestIdSchema = z.uuid();
const withdrawSchema = z.union([
  scopeSchema,
  z.strictObject({
    kind: z.literal('mcp:attach'),
    server: z.string().regex(PLUGIN_MCP_SERVER_ID_RE),
    agent: z.string().refine(isValidAgentName),
    attachmentId: z.string().regex(/^[a-z0-9-]+\.[a-z0-9-]+\.[a-f0-9-]{36}$/).max(118),
  }),
]);

/** Agent configurations and plugin policy are instance-wide. Consent requires a superadmin session. */
function requireSuperadminSession(req: Request, res: Response): boolean {
  res.setHeader('Cache-Control', 'no-store');
  if (!req.auth) {
    res.status(401).json({ error: 'unauthorized' });
    return false;
  }
  if (isSessionAuth(req.auth) && req.auth.isSuperadmin) return true;
  forbidden(req, res, { kind: 'operator', reason: 'plugin policy decisions require a signed-in superadmin session' });
  return false;
}

function scopeTarget(scope: PluginPolicyScope): string {
  if (scope.kind === 'http:outbound') return `${scope.kind}:${scope.host}`;
  return scope.kind === 'kanban:read:project' ? `${scope.kind}:${scope.project}` : scope.kind;
}

function declaredPlugins(req: Request) {
  const plugins = loaderFromApp(req.app)?.list() ?? [];
  return new Map(plugins.flatMap((plugin) => plugin.state !== 'skipped' && plugin.manifest
    ? [[plugin.id, plugin.manifest] as const] : []));
}

function available(manifest: PluginManifest, { pluginId, scope }: PluginPermissionRequest): boolean {
  return scope.kind === 'mcp:attach'
    ? currentPluginMcpAttach(pluginId, scope) !== undefined
    : declaresPluginPolicyScope(manifest, scope);
}

function presentRequest(request: PluginPermissionRequest) {
  const { scope } = request;
  if (scope.kind !== 'mcp:attach') return request;
  const { kind, server, agent, url } = scope;
  return { ...request, scope: { kind, server, agent, url } };
}

function grant(req: Request, res: Response, manifest: Parameters<typeof grantPluginPolicyScope>[0], scope: PluginPolicyScope): boolean {
  try {
    grantPluginPolicyScope(manifest, scope);
  } catch (error) {
    if (!(error instanceof PluginPolicyGrantError)) throw error;
    res.status(error.status).json({ error: error.code, message: error.message });
    return false;
  }
  // Its missions run on this person's subscription from now on (`spawn-approver.ts`).
  if (scope.kind === 'missions:spawn' && req.auth?.user) recordPluginSpawnApprover(manifest.id, req.auth.user.id);
  auditRequest(req, 'plugins.policy.grant', `${manifest.id}:${scopeTarget(scope)}`);
  return true;
}

async function approve(req: Request, res: Response, manifest: PluginManifest, request: PluginPermissionRequest): Promise<void> {
  const { scope } = request;
  if (scope.kind !== 'mcp:attach') {
    if (grant(req, res, manifest, scope)) res.json({ status: 'approved', request });
    return;
  }
  try {
    const { serverId, agent } = await grantPluginMcpAttach({ ...request, scope });
    // Tagged apart from `agents.update`: a consent to one plugin's server, not a privileged write.
    auditRequest(req, 'plugins.mcp.attach', `${manifest.id}:${serverId}:${agent}`);
  } catch (error) {
    if (!(error instanceof PluginMcpAttachError)) throw error;
    res.status(error.status).json({ error: error.code, message: error.message });
    return;
  }
  answerPermissionRequestCard(request.id);
  res.json({ status: 'approved', request: presentRequest(request) });
}

export function registerPluginPermissionRoutes(router: Router): void {
  router.get(RIGHTS, (req, res) => {
    if (!requireSuperadminSession(req, res)) return;
    const id = pluginIdSchema.safeParse(req.params.id);
    if (!id.success) return void res.status(400).json({ error: 'invalid-plugin-id' });
    const manifest = declaredPlugins(req).get(id.data);
    if (!manifest) return void res.status(404).json({ error: 'plugin-not-found' });
    res.json({ rights: listPluginPolicyRights(manifest) });
  });

  router.post(`${RIGHTS}/withdraw`, (req, res, next) => {
    if (!requireSuperadminSession(req, res)) return;
    const id = pluginIdSchema.safeParse(req.params.id);
    const body = withdrawSchema.safeParse(req.body);
    if (!id.success || !body.success) return void res.status(400).json({ error: 'invalid-policy-withdrawal' });
    const manifest = declaredPlugins(req).get(id.data);
    if (!manifest) return void res.status(404).json({ error: 'plugin-not-found' });
    const scope = body.data;
    const withdraw = async () => {
      try {
        if (scope.kind === 'mcp:attach') {
          await withdrawPluginMcpAttachment(manifest, scope);
          auditRequest(req, 'plugins.mcp.detach', `${manifest.id}:${scope.attachmentId}:${scope.agent}`);
        } else {
          withdrawPluginPolicyScope(manifest, scope);
          if (scope.kind === 'missions:spawn') forgetPluginSpawnApprover(manifest.id);
          auditRequest(req, 'plugins.policy.withdraw', `${manifest.id}:${scopeTarget(scope)}`);
        }
      } catch (error) {
        if (!(error instanceof PluginPolicyGrantError || error instanceof PluginMcpAttachError)) throw error;
        return void res.status(error.status).json({ error: error.code, message: error.message });
      }
      res.json({ rights: listPluginPolicyRights(manifest) });
    };
    void withdraw().catch(next);
  });

  // Names who pays for a plugin that may already start missions, without writing
  // anything into `spawn.approved`: the only gesture for one allowed by its signature.
  router.post(`${RIGHTS}/spawn-approver`, (req, res) => {
    if (!requireSuperadminSession(req, res)) return;
    const id = pluginIdSchema.safeParse(req.params.id);
    const body = spawnApproverSchema.safeParse(req.body ?? {});
    if (!id.success || !body.success) return void res.status(400).json({ error: 'invalid-spawn-approver' });
    const manifest = declaredPlugins(req).get(id.data);
    if (!manifest) return void res.status(404).json({ error: 'plugin-not-found' });
    if (!declaresPluginPolicyScope(manifest, { kind: 'missions:spawn' })) {
      return void res.status(400).json({ error: 'not-declared', message: 'the plugin does not declare this permission and scope' });
    }
    const basis = spawnApproverBasis(manifest.id);
    if (!basis) {
      return void res.status(409).json({ error: 'spawn-not-allowed', message: 'the plugin may not start missions: allow it first' });
    }
    const who = body.data.approver === undefined ? undefined : operatorSpawnApprover(body.data.approver);
    if (who && who.kind !== 'named') {
      return void res.status(400).json({ error: 'unknown-approver', message: 'the approver is not an active superadmin of this instance' });
    }
    const userId = who?.kind === 'named' ? who.userId : req.auth?.user?.id;
    if (!userId) return void res.status(400).json({ error: 'invalid-spawn-approver' });
    recordPluginSpawnApprover(manifest.id, userId, basis);
    auditRequest(req, 'plugins.spawn.approver', `${manifest.id}:${userId}`);
    res.json({ rights: listPluginPolicyRights(manifest) });
  });

  router.get(REQUESTS, (req, res) => {
    if (!requireSuperadminSession(req, res)) return;
    const plugins = declaredPlugins(req);
    const requests = pendingPluginPermissionRequests().filter((request) => {
      const manifest = plugins.get(request.pluginId);
      return manifest && available(manifest, request);
    }).map(presentRequest);
    res.json({ requests });
  });

  router.post(`${REQUESTS}/:requestId`, (req, res, next) => {
    if (!requireSuperadminSession(req, res)) return;
    const id = requestIdSchema.safeParse(req.params.requestId);
    const body = decisionSchema.safeParse(req.body);
    if (!id.success || !body.success) return void res.status(400).json({ error: 'invalid-request' });
    const request = pendingPluginPermissionRequests().find((candidate) => candidate.id === id.data);
    const manifest = request && declaredPlugins(req).get(request.pluginId);
    if (!request || !manifest || !available(manifest, request)) {
      return void res.status(404).json({ error: 'permission-request-not-found' });
    }
    // Express 4 does not catch a rejected handler.
    if (body.data.decision === 'approve') return void approve(req, res, manifest, request).catch(next);
    denyPluginPermissionRequest(request);
    if (request.scope.kind === 'missions:spawn') {
      forgetPluginSpawnApprover(request.pluginId);
      answerPluginSpawnCard(request.pluginId);
    }
    if (request.scope.kind === 'mcp:attach') answerPermissionRequestCard(request.id);
    auditRequest(req, 'plugins.permission-request.deny', request.id);
    res.json({ status: 'denied', request: presentRequest(request) });
  });

  router.post(POLICY, (req, res) => {
    if (!requireSuperadminSession(req, res)) return;
    const id = pluginIdSchema.safeParse(req.params.id);
    const body = scopeSchema.safeParse(req.body);
    if (!id.success || !body.success) return void res.status(400).json({ error: 'invalid-policy-grant' });
    const manifest = declaredPlugins(req).get(id.data);
    if (!manifest) return void res.status(404).json({ error: 'plugin-not-found' });
    // A grant names a project that exists: a typo would otherwise sit in the file as consent to nothing.
    if (body.data.kind === 'kanban:read:project' && !listProjects().includes(body.data.project)) {
      return void res.status(400).json({ error: 'unknown-project', message: 'no such project' });
    }
    if (grant(req, res, manifest, body.data)) res.json({ status: 'approved', pluginId: id.data, scope: body.data });
  });
}
