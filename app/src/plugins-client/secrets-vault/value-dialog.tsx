'use client';

/**
 * One value of a name: who receives it, its replacement, its reading, its
 * removal. The sheet shows each value as a line; this is what "Modify" opens.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { t } from '@/lib/i18n';
import {
  RECIPIENT_KINDS,
  recipientLabel,
  recipientsOf,
  type RecipientKind,
  type SecretSummary,
} from '@/lib/secrets';
import { addRecipient, deleteRow, removeRecipient } from './api';
import type { VaultEnv } from './env';
import { RecipientPicker, type Recipient } from './recipient-picker';
import type { useRun } from './use-run';

export function ValueDialog({
  row,
  title,
  env,
  run,
  onClose,
  onReplace,
  onReveal,
  onDeleted,
}: {
  row: SecretSummary | null;
  title: string;
  env: VaultEnv;
  run: ReturnType<typeof useRun>;
  onClose: () => void;
  onReplace: (row: SecretSummary) => void;
  onReveal: (row: SecretSummary) => void;
  onDeleted: (row: SecretSummary) => void;
}): React.ReactElement {
  const [picked, setPicked] = useState<Recipient>({ kind: 'project', ref: '' });
  const recipients = row ? recipientsOf(row) : [];

  async function remove(): Promise<void> {
    if (!row) return;
    const ok = await confirmAction({
      title: t('secretsPage.confirmDeleteValue', { name: row.name }),
      confirmLabel: t('confirmDialog.delete'),
      destructive: true,
    });
    if (ok && (await run.run(() => deleteRow(row.id)))) {
      onClose();
      onDeleted(row);
    }
  }

  return (
    <Dialog open={row !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{row?.name ?? ''}</DialogDescription>
        </DialogHeader>
        {row ? (
          <div className="flex flex-col gap-5 text-[13.5px]">
            <div className="flex flex-col gap-1">
              <span className="text-[12px] text-muted-foreground">{t('secretsPage.access.receivedBy')}</span>
              {recipients.length === 0 ? (
                <span>{t('secretsPage.phrase.daemonOnly')}</span>
              ) : (
                recipients.map((g) => (
                  <div key={`${g.scope_kind}:${g.scope_ref ?? ''}`} className="flex items-center gap-3 py-1">
                    <span>{recipientLabel(g, t)}</span>
                    <button
                      type="button"
                      disabled={run.busy}
                      className="ml-auto text-[13px] text-muted-foreground hover:text-foreground"
                      onClick={() => void run.run(() => removeRecipient(row.id, g.scope_kind as RecipientKind, g.scope_ref ?? ''))}
                    >
                      {t('secretsPage.access.remove')}
                    </button>
                  </div>
                ))
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <RecipientPicker env={env} kinds={RECIPIENT_KINDS} value={picked} onChange={setPicked} />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={run.busy || (picked.kind !== 'everyone' && !picked.ref)}
                  onClick={() => void run.run(() => addRecipient(row.id, picked.kind, picked.ref))}
                >
                  {t('secretsPage.access.addRecipient')}
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => onReplace(row)}>{t('secretsPage.replaceValue')}</Button>
              <Button size="sm" variant="secondary" onClick={() => onReveal(row)}>{t('secretsPage.reveal.button')}</Button>
              <button
                type="button"
                disabled={run.busy}
                className="ml-auto text-[13px] text-muted-foreground hover:text-foreground"
                onClick={() => void remove()}
              >
                {t('secretsPage.access.deleteValue')}
              </button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
