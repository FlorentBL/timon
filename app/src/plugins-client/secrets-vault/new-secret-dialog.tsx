'use client';

/**
 * A new secret: a name, a value, a note. Nobody receives it until the operator
 * opens it from its sheet, which this dialog hands over to on success.
 */
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import { blankDraft, buildCreatePayload, draftErrorKey, type NewSecretDraft } from '@/lib/secrets';
import { createSecretRow } from './api';
import type { useRun } from './use-run';

export function NewSecretDialog({
  open,
  run,
  onClose,
  onCreated,
}: {
  open: boolean;
  run: ReturnType<typeof useRun>;
  onClose: () => void;
  onCreated: (name: string) => void;
}): React.ReactElement {
  const [draft, setDraft] = useState<NewSecretDraft>(blankDraft());

  function close(): void {
    setDraft(blankDraft());
    onClose();
  }

  async function submit(): Promise<void> {
    const error = draftErrorKey(draft);
    if (error) {
      toast.error(t(error));
      return;
    }
    const name = draft.name;
    if (await run.run(() => createSecretRow(buildCreatePayload(draft)), t('secretsPage.saved'))) {
      setDraft(blankDraft());
      onCreated(name);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next && !run.busy) close(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('secretsPage.newTitle')}</DialogTitle>
          <DialogDescription>{t('secretsPage.newHint')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium">{t('secretsPage.field.name')}</span>
            <Input
              value={draft.name}
              placeholder="GITHUB_TOKEN" // i18n-exempt: sample variable name
              onChange={(e) => setDraft({ ...draft, name: e.target.value.toUpperCase() })}
              // code-font: an environment variable name
              className="font-mono"
            />
            <span className="text-[11px] text-muted-foreground">{t('secretsPage.field.nameHint')}</span>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium">{t('secretsPage.field.value')}</span>
            <Input
              type="password"
              autoComplete="new-password"
              value={draft.value}
              placeholder={t('secretsPage.field.valuePlaceholder')}
              onChange={(e) => setDraft({ ...draft, value: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[12px] font-medium">{t('secretsPage.field.note')}</span>
            <Textarea rows={2} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          </label>
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={run.busy} onClick={close}>{t('common.cancel')}</Button>
          <Button disabled={run.busy} onClick={() => void submit()}>{t('secretsPage.create')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
