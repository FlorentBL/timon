'use client';

/** The new value of a stored secret. Typed here, sent once, never shown back. */
import { useEffect, useState } from 'react';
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
import { replaceValue } from './api';
import type { useRun } from './use-run';

export function ReplaceDialog({
  target,
  run,
  onClose,
}: {
  target: { id: string; name: string; label: string } | null;
  run: ReturnType<typeof useRun>;
  onClose: () => void;
}): React.ReactElement {
  const [value, setValue] = useState('');
  useEffect(() => setValue(''), [target?.id]);

  function close(): void {
    setValue('');
    onClose();
  }

  async function submit(): Promise<void> {
    if (!target || value.length === 0) return;
    if (await run.run(() => replaceValue(target.id, value), t('secretsPage.saved'))) close();
  }

  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open && !run.busy) close(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('secretsPage.replaceTitle', { name: target?.name ?? '' })}</DialogTitle>
          <DialogDescription>{target?.label ?? ''}</DialogDescription>
        </DialogHeader>
        <Input
          type="password"
          autoComplete="new-password"
          autoFocus
          value={value}
          placeholder={t('secretsPage.field.valuePlaceholder')}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
        />
        <DialogFooter>
          <Button variant="ghost" disabled={run.busy} onClick={close}>{t('common.cancel')}</Button>
          <Button disabled={run.busy || value.length === 0} onClick={() => void submit()}>{t('secretsPage.replace')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
