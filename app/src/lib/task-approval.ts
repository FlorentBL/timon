/**
 * A person's approval a task's chain waits for (`approved_by_human` on a step
 * of a user pipeline), as the daemon's task routes carry it, and the two
 * decisions sent through the same-origin proxy (`app/api/ui/kanban/approvals`),
 * which forwards the session cookie: the daemon decides who may resolve.
 */
import { responseErrorMessage } from '@/lib/api-error';
import { t } from '@/lib/i18n';

/** Mirror of `ApprovalView` (`plugins-bundled/kanban/approval-routes.ts`). */
export type TaskApproval = {
  id: string;
  step_id: string;
  iteration: number;
  status: 'pending' | 'approved' | 'changes_requested';
  /** `publish`: the job's pull request waits for it, and nothing is pushed before. Absent from an older daemon: a step. */
  kind?: 'step' | 'publish';
  requested_at: number;
  owner_user_id: string | null;
  owner_name: string | null;
  /** The viewer may approve or request changes: the buttons show only then. */
  can_resolve: boolean;
  /** The job's title, which names its card. Absent from an older daemon. */
  root_title?: string | null;
};

/** The longest comment the daemon keeps with a decision. */
export const APPROVAL_COMMENT_MAX = 4000;

/** The card's pill: "your approval" for whoever may decide, the owner's name otherwise. */
export function approvalPill(approval: TaskApproval): string {
  if (approval.can_resolve) return t('taskForm.approval.pill');
  return approval.owner_name
    ? t('taskForm.approval.pillOwner', { owner: approval.owner_name })
    : t('taskForm.approval.pillSomeone');
}

export type ApprovalDecision = 'approve' | 'request-changes';

export type DecisionResult = { ok: true } | { ok: false; conflict: boolean; error: string };

/** Sends a decision; a 409 means someone decided first. */
export async function decideApproval(id: string, decision: ApprovalDecision, comment?: string): Promise<DecisionResult> {
  try {
    const res = await fetch(`/api/ui/kanban/approvals/${encodeURIComponent(id)}/${decision}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(comment?.trim() ? { comment: comment.trim() } : {}),
    });
    if (res.ok) return { ok: true };
    return { ok: false, conflict: res.status === 409, error: await responseErrorMessage(res) };
  } catch (err) {
    return { ok: false, conflict: false, error: err instanceof Error ? err.message : String(err) };
  }
}
