'use client';

/**
 * The one way a plugin picked or dropped on screen gets installed: read it,
 * show it, install on that click only, read it again when the daemon finds what
 * was shown stale. Held by the "Install a file" window and by the drop zone of
 * the whole Marketplace: there, the plugin gets a page (`plugins-area/install-page.tsx`);
 * anywhere else, a window over the screen.
 */
import { useCallback, useState, type ReactElement } from 'react';
import { PluginInstallDialog } from '@/components/plugin-install-dialog';
import { useInstallPage } from '@/components/plugins-area/install-page';
import { useInstallSession } from '@/components/use-install-session';
import type { ErrorOperation } from '@/lib/error-to-agent';
import { t } from '@/lib/i18n';
import { stageUpload, type PluginPreview } from '@/lib/plugin-install';
import { useReturnFocus, type ReturnFocus } from '@/lib/return-focus';

type StageContext = { operation: ErrorOperation; inputs: Record<string, string> };

export type PluginInstall = {
  /** What is being read, `null` when nothing is. */
  staging: string | null;
  /** Reads a plugin and shows it. */
  show: (key: string, stage: () => Promise<PluginPreview>, context: StageContext) => Promise<void>;
  /** An archive of this computer: sent to the daemon, then shown. */
  stageFile: (file: File) => Promise<void>;
  /** Call `remember` at the gesture that leads to the window. */
  returnFocus: ReturnFocus;
  /** The window and its error report: render them once. */
  dialogs: ReactElement;
};

export function usePluginInstall({ onInstalled }: { onInstalled: () => Promise<unknown> }): PluginInstall {
  const page = useInstallPage();
  const own = useInstallSession();
  const [staging, setStaging] = useState<string | null>(null);
  const returnFocus = useReturnFocus();
  const { begin, failToast } = own;
  const present = page?.open ?? begin;

  const show = useCallback(async (key: string, stage: () => Promise<PluginPreview>, context: StageContext) => {
    setStaging(key);
    try {
      present({ preview: await stage(), stage, onInstalled });
    } catch (err) {
      failToast(t('pluginsPage.install.previewFailed'), err, context.operation, context.inputs);
    } finally {
      setStaging(null);
    }
  }, [present, onInstalled, failToast]);

  const stageFile = useCallback(
    (file: File) => show('upload', () => stageUpload(file), { operation: 'upload', inputs: { file: file.name } }),
    [show],
  );

  const dialogs = (
    <>
      <PluginInstallDialog
        preview={own.preview}
        open={own.open}
        busy={own.installing}
        notice={own.notice}
        onOpenChange={(next) => { if (!next) own.dismiss(); }}
        onCloseAutoFocus={returnFocus.restore}
        onInstall={own.install}
      />

      {own.errorDialog}
    </>
  );

  return { staging, show, stageFile, returnFocus, dialogs };
}
