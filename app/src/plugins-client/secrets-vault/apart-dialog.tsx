'use client';

/** A value of its own for a project, an agent or a plugin: the same name, a different value. */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import { buildApartPayload, recipientKindsFor, type SecretGroup } from '@/lib/secrets';
import { createSecretRow } from './api';
import type { VaultEnv } from './env';
import { RecipientPicker, type Recipient } from './recipient-picker';
import type { useRun } from './use-run';

export function ApartDialog({
  group,
  env,
  run,
  onClose,
}: {
  group: SecretGroup | null;
  env: VaultEnv;
  run: ReturnType<typeof useRun>;
  onClose: () => void;
}): React.ReactElement {
  const [recipient, setRecipient] = useState<Recipient>({ kind: 'project', ref: '' });
  const [value, setValue] = useState('');

  function close(): void {
    setValue('');
    onClose();
  }

  async function submit(): Promise<void> {
    if (!group || !value || (recipient.kind !== 'everyone' && !recipient.ref)) return;
    if (await run.run(() => createSecretRow(buildApartPayload(group, recipient, value)), t('secretsPage.saved'))) close();
  }

  return (
    <Dialog open={group !== null} onOpenChange={(open) => { if (!open && !run.busy) close(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('secretsPage.apart.title')}</DialogTitle>
          <DialogDescription>{t('secretsPage.apart.hint', { name: group?.name ?? '' })}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <RecipientPicker
            env={env}
            kinds={group ? recipientKindsFor(group) : []}
            value={recipient}
            onChange={setRecipient}
          />
          <Input
            type="password"
            autoComplete="new-password"
            value={value}
            placeholder={t('secretsPage.field.valuePlaceholder')}
            onChange={(e) => setValue(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={run.busy} onClick={close}>{t('common.cancel')}</Button>
          <Button
            disabled={run.busy || !value || (recipient.kind !== 'everyone' && !recipient.ref)}
            onClick={() => void submit()}
          >
            {t('secretsPage.apart.add')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
