'use client';

import { useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Check, MessageSquareWarning } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { APPROVAL_COMMENT_MAX, decideApproval, type TaskApproval } from '@/lib/task-approval';

/**
 * Shown in the editor of a task whose chain waits for a person's approval
 * (`approved_by_human`): what the step handed over, shown as data, then
 * Approve and Request changes for whoever may decide (the chain's owner or an
 * administrator, as the daemon says with `can_resolve`). Anyone else reads
 * whose approval it waits for. An agent never sees buttons: the daemon
 * refuses its token on these routes whatever this screen shows.
 */
export function TaskApprovalSection({ approval, output, onDecided }: {
  approval: TaskApproval;
  /** What the step handed over through its contract, when it handed anything. */
  output?: Record<string, unknown> | null;
  onDecided: () => void;
}): ReactElement {
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  async function decide(decision: 'approve' | 'request-changes') {
    if (busy) return;
    setBusy(true);
    const result = await decideApproval(approval.id, decision, decision === 'request-changes' ? comment : undefined);
    setBusy(false);
    if (result.ok) {
      toast.success(t(decision === 'approve' ? 'taskForm.approval.approved' : 'taskForm.approval.changesRequested'));
      onDecided();
      return;
    }
    if (result.conflict) {
      toast.error(t('taskForm.approval.alreadyDecided'));
      onDecided();
      return;
    }
    toast.error(t('taskForm.approval.failed', { error: result.error }));
  }

  const entries = Object.entries(output ?? {});
  return (
    <div data-task-approval={approval.id} className="space-y-3 rounded-lg bg-warning/10 p-3">
      <div className="space-y-1">
        <div className="text-xs font-medium">
          {approval.can_resolve
            ? t('taskForm.approval.title')
            : approval.owner_name
              ? t('taskForm.approval.waitingFor', { owner: approval.owner_name, step: approval.step_id })
              : t('taskForm.approval.waitingForSomeone', { step: approval.step_id })}
        </div>
        {approval.can_resolve && (
          <p className="text-[11.5px] text-muted-foreground">
            {approval.kind === 'publish' ? t('taskForm.approval.publishHint') : t('taskForm.approval.hint', { step: approval.step_id })}
          </p>
        )}
      </div>

      {approval.kind !== 'publish' && <div data-approval-output className="space-y-1.5 rounded-md bg-background/70 px-3 py-2">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t('taskForm.approval.output')}</div>
        {entries.length ? (
          <dl className="space-y-1.5 text-[12.5px]">
            {entries.map(([key, value]) => (
              <div key={key} data-approval-field={key} className="flex flex-col gap-0.5">
                <dt className="text-[11.5px] font-medium text-muted-foreground">{key}</dt>
                <dd className="m-0 whitespace-pre-wrap break-words text-foreground/90">{dataText(value)}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-[11.5px] text-muted-foreground">{t('taskForm.approval.outputEmpty')}</p>
        )}
      </div>}

      {approval.can_resolve && !asking && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" data-approval-approve disabled={busy} onClick={() => void decide('approve')}>
            <Check aria-hidden />{t('taskForm.approval.approve')}
          </Button>
          <Button type="button" size="sm" variant="secondary" data-approval-request-changes disabled={busy} onClick={() => setAsking(true)}>
            <MessageSquareWarning aria-hidden />{t('taskForm.approval.requestChanges')}
          </Button>
        </div>
      )}
      {approval.can_resolve && asking && (
        <div className="space-y-2">
          <label className="flex flex-col gap-1 text-[11.5px] font-medium">
            {t('taskForm.approval.commentLabel')}
            <textarea
              data-approval-comment
              value={comment}
              maxLength={APPROVAL_COMMENT_MAX}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t('taskForm.approval.commentPlaceholder')}
              rows={4}
              className="w-full resize-y rounded-md border border-border bg-background px-3 py-2 text-[13px] [@media_(pointer:coarse)]:text-[16px] font-normal focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" data-approval-send disabled={busy || !comment.trim()} onClick={() => void decide('request-changes')}>
              {busy ? t('taskForm.approval.sending') : t('taskForm.approval.send')}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
              {t('taskForm.approval.cancel')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** A handed-over value as text: never interpreted as markup. */
function dataText(value: unknown): string {
  if (Array.isArray(value)) return value.map((v) => `• ${dataText(v)}`).join('\n');
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value, null, 2);
  return String(value);
}
