'use client';

/**
 * Uninstall, at the bottom of the settings: the daemon first says what would
 * go, the person confirms on its words, then the same list is sent back.
 */
import { useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { ProviderSettingRow } from '@/components/provider-page/provider-section';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import {
  pluginUninstallConfirmation,
  pluginUninstallWarning,
  previewPluginUninstall,
  uninstallPlugin,
  type PluginUninstallPreview,
} from '@/lib/plugin-uninstall';

export function UninstallRow({ pluginId, name, onRemoved }: {
  pluginId: string;
  name: string;
  onRemoved: () => void;
}): ReactElement {
  const [preview, setPreview] = useState<PluginUninstallPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const words = preview ? pluginUninstallConfirmation(preview) : null;

  const failed = (error: unknown): void => {
    toast.error(error instanceof Error ? error.message : t('apiErrors.plugin_uninstall_failed'));
  };

  const ask = async (): Promise<void> => {
    setBusy(true);
    try {
      setPreview(await previewPluginUninstall(pluginId));
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (): Promise<void> => {
    if (!preview) return;
    setBusy(true);
    try {
      const outcome = await uninstallPlugin(preview);
      toast.success(t('pluginsPage.uninstall.done', { name }));
      const warning = pluginUninstallWarning(outcome);
      if (warning) toast.warning(warning);
      setPreview(null);
      onRemoved();
    } catch (error) {
      // What would go has changed since it was shown: read it again before anything.
      setPreview(null);
      failed(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl bg-panel p-1" data-testid="page-uninstall">
      <ProviderSettingRow
        title={t('pluginsPlugin.uninstall.title', { name })}
        status={t('pluginsPlugin.uninstall.hint')}
        action={(
          <Button type="button" size="sm" variant="outline" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => void ask()}>
            {t('pluginsPage.uninstall.action')}
          </Button>
        )}
      />
      {words && (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) setPreview(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader className="text-left">
              <DialogTitle>{words.title}</DialogTitle>
              <DialogDescription asChild>
                <div className="flex flex-col gap-2 text-sm text-muted-foreground">
                  {words.lines.map((line) => <p key={line} className="m-0">{line}</p>)}
                </div>
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" disabled={busy} onClick={() => setPreview(null)}>{t('pluginsPage.install.cancel')}</Button>
              <Button type="button" variant="destructive" disabled={busy} onClick={() => void confirm()}>{words.confirm}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
