/**
 * A person's approval of a user pipeline step (`approved_by_human`), or of
 * the publication of a job's pull request (`publication-approval.ts`), under
 * `/api/kanban/approvals`: the caller's pending approvals, and the two
 * decisions.
 *
 * Authentication, declared by every route: an identity first (401), then a
 * browser session of a signed-in person (403 otherwise). The daemon token, a
 * mission's token, a plugin's or a paired device are refused: an agent must
 * never approve work, its own least of all, and no MCP tool or CLI command
 * reaches these routes. Then the approval must be one the person may decide:
 * its chain's root task is theirs, or they are a superadmin; any other
 * answers 404, as an approval they cannot see. The body is checked after the
 * rights, so a refused caller learns nothing of its shape.
 *
 * A decision is taken once: a second one answers 409, whoever sends it.
 */
import type { Request, Response, Router } from 'express';
import { z } from 'zod';
import { apiError } from '../../api-error.js';
import { dbApi, type ChainApprovalRow, type TaskRow } from '../../db.js';
import { APPROVAL_COMMENT_MAX } from '../../chain-approval.js';
import { recordApprovalDecision, type ApprovalDecision } from '../../chain-approval-flow.js';
import { runTaskChain } from '../../task-chain.js';
import { isSessionAuth, requireAuth, viewerFromRequest, type RequestAuth } from '../../users/identity.js';
import { scopedDb } from '../../users/scoped-db.js';

const Params = z.object({ id: z.uuid() });

const ApproveBody = z.strictObject({
  comment: z.string().trim().max(APPROVAL_COMMENT_MAX).optional(),
});

const RequestChangesBody = z.strictObject({
  comment: z.string().trim().min(1, 'say what to change').max(APPROVAL_COMMENT_MAX),
});

export type Person = RequestAuth & { kind: 'session'; user: NonNullable<RequestAuth['user']> };

/** Identity, then a signed-in browser session; answers the refusal itself.
 *  Shared with the routes of a person's step (`human-step-routes.ts`). */
export function person(req: Request, res: Response, what = 'an approval is decided'): Person | null {
  const auth = requireAuth(req, res);
  if (!auth) return null;
  if (!isSessionAuth(auth) || !auth.user) {
    res.status(403).json(apiError('person_required', `${what} by a person signed in to the app, never by an agent or a token`));
    return null;
  }
  return auth as Person;
}

/** May this person decide approvals of chains rooted at `root`? */
function mayResolve(user: { id: string; isSuperadmin: boolean }, root: Pick<TaskRow, 'owner_user_id'> | undefined): boolean {
  if (!root) return false;
  return user.isSuperadmin || (root.owner_user_id != null && root.owner_user_id === user.id);
}

/** What the board reads of a pending approval on a task. */
export type ApprovalView = {
  id: string;
  step_id: string;
  iteration: number;
  status: ChainApprovalRow['status'];
  /** `step`: a closed step's chain waits; `publish`: nothing of the job is pushed before the decision. */
  kind: 'step' | 'publish';
  requested_at: number;
  owner_user_id: string | null;
  owner_name: string | null;
  /** The viewer may approve or request changes (a session that owns the chain, or a superadmin). */
  can_resolve: boolean;
  /** The job the step belongs to, which names its card; null when the viewer cannot read its root. */
  root_title: string | null;
};

/** The pending approvals by task id, read once for a whole board. */
export function pendingApprovalsByTask(): Map<string, ChainApprovalRow> {
  return new Map(dbApi.listPendingChainApprovals().map((row) => [row.task_id, row]));
}

/** The view of `row` for the request's viewer. */
export function approvalView(req: Request, row: ChainApprovalRow): ApprovalView {
  const root = scopedDb(viewerFromRequest(req)).getTask(row.root_task_id);
  const ownerId = root?.owner_user_id ?? null;
  const auth = req.auth;
  const viewer = isSessionAuth(auth) && auth.user ? { id: auth.user.id, isSuperadmin: auth.isSuperadmin } : null;
  return {
    id: row.id,
    step_id: row.step_id,
    iteration: row.iteration,
    status: row.status,
    kind: row.kind === 'publish' ? 'publish' : 'step',
    requested_at: row.requested_at,
    owner_user_id: ownerId,
    owner_name: ownerId ? dbApi.getUserById(ownerId)?.name ?? null : null,
    can_resolve: !!viewer && mayResolve(viewer, root),
    root_title: root?.title ?? null,
  };
}

/**
 * What the task detail adds for a task whose chain waits for a person: the
 * approval, and what the step handed over through its contract, shown as
 * data. Nothing for any other task.
 */
export function approvalDetail(req: Request, taskId: string): { awaiting_approval?: ApprovalView; step_output?: Record<string, unknown> } {
  const row = dbApi.chainApprovalOfTask(taskId) ?? dbApi.publicationApprovalOfTask(taskId);
  if (!row || row.status !== 'pending') return {};
  const output = dbApi.getTaskStepOutput(taskId)?.output;
  return { awaiting_approval: approvalView(req, row), ...(output ? { step_output: output } : {}) };
}

function listed(scope: ReturnType<typeof scopedDb>, row: ChainApprovalRow): Record<string, unknown> {
  const task = scope.getTask(row.task_id);
  const root = scope.getTask(row.root_task_id);
  return {
    id: row.id, task_id: row.task_id, root_task_id: row.root_task_id, step_id: row.step_id,
    iteration: row.iteration, status: row.status, kind: row.kind === 'publish' ? 'publish' : 'step', requested_at: row.requested_at,
    task_title: task?.title ?? null, root_title: root?.title ?? null,
  };
}

async function decide(req: Request, res: Response, decision: ApprovalDecision): Promise<void> {
  const auth = person(req, res);
  if (!auth) return;
  const params = Params.safeParse(req.params);
  const row = params.success ? dbApi.getChainApproval(params.data.id) : undefined;
  if (!row || !mayResolve({ id: auth.user.id, isSuperadmin: auth.isSuperadmin }, scopedDb(viewerFromRequest(req)).getTask(row.root_task_id))) {
    res.status(404).json(apiError('not_found', 'no such approval'));
    return;
  }
  const body = (decision === 'approved' ? ApproveBody : RequestChangesBody).safeParse(req.body ?? {});
  if (!body.success) {
    // The issues name their field; no value the caller sent is repeated.
    const detail = body.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    res.status(400).json(apiError('approval_body_invalid', detail, { detail }));
    return;
  }
  if (row.status !== 'pending' || !recordApprovalDecision(row, decision, auth.user.id, body.data.comment || null)) {
    res.status(409).json(apiError('approval_resolved', 'this approval was already decided'));
    return;
  }
  // The decision stands whatever the chain does next: a failure is logged,
  // and the reconcile sweep replays the chain (`reconcileUnchainedTasks`).
  try {
    await runTaskChain(row.task_id);
  } catch (err) {
    console.error(`[approval] chain after ${row.id} failed: ${(err as Error).message}`);
  }
  const after = dbApi.getChainApproval(row.id) ?? row;
  res.json({ approval: approvalView(req, after) });
}

export function registerApprovalRoutes(app: Router): void {
  // Auth: a signed-in browser session; the approvals of chains it owns, every
  // pending one for a superadmin.
  app.get('/api/kanban/approvals', (req, res) => {
    const auth = person(req, res);
    if (!auth) return;
    const user = { id: auth.user.id, isSuperadmin: auth.isSuperadmin };
    const scope = scopedDb(viewerFromRequest(req));
    const approvals = dbApi.listPendingChainApprovals()
      .filter((row) => mayResolve(user, scope.getTask(row.root_task_id)))
      .map((row) => listed(scope, row));
    res.json({ approvals });
  });

  // Auth: a signed-in browser session that owns the chain's root, or a superadmin.
  app.post('/api/kanban/approvals/:id/approve', (req, res) => {
    void decide(req, res, 'approved');
  });

  // Auth: same as approve; the comment is required and reaches the next round as data.
  app.post('/api/kanban/approvals/:id/request-changes', (req, res) => {
    void decide(req, res, 'changes_requested');
  });
}
