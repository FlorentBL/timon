'use client';

/** Asked before turning off a plugin whose connectors agents would lose. */
import type { ReactElement } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import { keptSkillsLine, lostConnectorsLine, type PluginLosses } from './plugin-losses';

export function DisableDialog({ name, losses, onCancel, onConfirm }: {
  name: string;
  losses: PluginLosses;
  onCancel: () => void;
  onConfirm: () => void;
}): ReactElement {
  const lines = [
    lostConnectorsLine(losses),
    losses.connectors.some((connector) => connector.removed) ? t('pluginsArea.losses.notRestored') : null,
    keptSkillsLine(losses),
  ].filter((line): line is string => line !== null);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent className="sm:max-w-md" data-testid="plugin-disable">
        <DialogHeader className="text-left">
          <DialogTitle>{t('pluginsArea.losses.disableTitle', { name })}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-2 text-sm text-muted-foreground">
              {lines.map((line) => <p key={line} className="m-0">{line}</p>)}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" onClick={onCancel}>{t('pluginsPage.install.cancel')}</Button>
          <Button type="button" variant="destructive" onClick={onConfirm}>{t('pluginsArea.losses.disable')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
