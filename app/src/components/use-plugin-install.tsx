'use client';

/**
 * The one way a plugin picked or dropped on screen gets installed: read it,
 * show its sheet (`PluginInstallDialog`), install on that sheet's click only,
 * read it again when the daemon finds the sheet stale. Held by the "Install a
 * file" window and by the drop zone of the whole Marketplace.
 */
import { useCallback, useRef, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { ErrorToAgentDialog } from '@/components/error-to-agent-dialog';
import { PluginInstallDialog } from '@/components/plugin-install-dialog';
import { installErrorReport, type ErrorOperation, type ErrorReport } from '@/lib/error-to-agent';
import { t } from '@/lib/i18n';
import {
  childExecNotices,
  childVaultNotices,
  confirmInstall,
  discardPreview,
  isStalePreview,
  stageUpload,
  type ChildExecConsent,
  type ChildVaultConsent,
  type PluginPreview,
  type VaultConsent,
} from '@/lib/plugin-install';
import { useReturnFocus, type ReturnFocus } from '@/lib/return-focus';
import { openTeamAssistantOnFirstEnable } from '@/lib/team-packs';

type StageContext = { operation: ErrorOperation; inputs: Record<string, string> };

export type PluginInstall = {
  /** What is being read, `null` when nothing is. */
  staging: string | null;
  /** Reads a plugin and opens its sheet. */
  show: (key: string, stage: () => Promise<PluginPreview>, context: StageContext) => Promise<void>;
  /** An archive of this computer: sent to the daemon, then its sheet. */
  stageFile: (file: File) => Promise<void>;
  /** Call `remember` at the gesture that leads to the sheet. */
  returnFocus: ReturnFocus;
  /** The sheet and its error report: render them once. */
  dialogs: ReactElement;
};

export function usePluginInstall({ onInstalled }: { onInstalled: () => Promise<unknown> }): PluginInstall {
  const [preview, setPreview] = useState<PluginPreview | null>(null);
  const [open, setOpen] = useState(false);
  const [staging, setStaging] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorReport, setErrorReport] = useState<ErrorReport | null>(null);
  const returnFocus = useReturnFocus();
  // How the sheet on screen was obtained, to read it again when the daemon finds it stale.
  const lastStage = useRef<(() => Promise<PluginPreview>) | null>(null);

  /** A failure toast with the one-click way to hand the error and its context to an agent (#236). */
  const failToast = useCallback((title: string, err: unknown, operation: ErrorOperation, inputs: Record<string, string> = {}): void => {
    toast.error(title, {
      description: err instanceof Error ? err.message : String(err),
      action: { label: t('errorToAgent.action'), onClick: () => setErrorReport(installErrorReport(err, operation, inputs)) },
    });
  }, []);

  const show = useCallback(async (key: string, stage: () => Promise<PluginPreview>, context: StageContext) => {
    setStaging(key);
    try {
      const next = await stage();
      lastStage.current = stage;
      setNotice(null);
      setPreview(next);
      setOpen(true);
    } catch (err) {
      failToast(t('pluginsPage.install.previewFailed'), err, context.operation, context.inputs);
    } finally {
      setStaging(null);
    }
  }, [failToast]);

  const stageFile = useCallback(
    (file: File) => show('upload', () => stageUpload(file), { operation: 'upload', inputs: { file: file.name } }),
    [show],
  );

  const close = (next: boolean): void => {
    if (next) return;
    setOpen(false);
    setNotice(null);
    // Confirmed or not, the token is spent or useless once the sheet closes.
    if (preview && !installing) discardPreview(preview.token);
  };

  /**
   * A 409 means the sheet no longer matches the daemon (a secret created or
   * granted, a host opened, a program moved, a child of a bundle changed): nothing was installed or granted,
   * so the plugin is read again and the person reviews the fresh sheet.
   */
  const refresh = async (stale: PluginPreview, message: string): Promise<void> => {
    const stage = lastStage.current;
    try {
      if (!stage) throw new Error(message);
      const next = await stage();
      discardPreview(stale.token);
      setPreview(next);
      setNotice(t('pluginsPage.install.refreshed', { reason: message }));
    } catch (err) {
      setOpen(false);
      setPreview(null);
      discardPreview(stale.token);
      failToast(t('pluginsPage.install.failed'), err, 'confirm', { package: stale.pkg, version: stale.version });
    }
  };

  const install = async (
    target: PluginPreview, authorizeExec?: string[], vault?: VaultConsent, execChildren?: ChildExecConsent[], vaultChildren?: ChildVaultConsent[],
    approveSpawn?: boolean,
  ): Promise<void> => {
    setInstalling(true);
    try {
      const outcome = await confirmInstall(target.token, authorizeExec, vault, execChildren, vaultChildren, approveSpawn);
      setOpen(false);
      setPreview(null);
      setNotice(null);
      const name = target.label ?? target.pkg;
      if (outcome.ok) toast.success(t('pluginsPage.install.done', { name }));
      else toast.warning(t('pluginsPage.install.doneRefused', { name, reason: outcome.refused ?? '' }));
      for (const notice of childExecNotices(outcome, target.children ?? [])) toast.warning(notice);
      for (const notice of childVaultNotices(outcome, target.children ?? [])) toast.warning(notice);
      await onInstalled().catch(() => {});
      if (outcome.ok && target.team) void openTeamAssistantOnFirstEnable(outcome.id, name);
    } catch (err) {
      if (isStalePreview(err)) await refresh(target, (err as Error).message);
      else failToast(t('pluginsPage.install.failed'), err, 'confirm', { package: target.pkg, version: target.version });
    } finally {
      setInstalling(false);
    }
  };

  const dialogs = (
    <>
      <PluginInstallDialog
        preview={preview}
        open={open}
        busy={installing}
        notice={notice}
        onOpenChange={close}
        onCloseAutoFocus={returnFocus.restore}
        onInstall={(target, authorizeExec, vault, execChildren, vaultChildren, approveSpawn) => void install(target, authorizeExec, vault, execChildren, vaultChildren, approveSpawn)}
      />

      <ErrorToAgentDialog report={errorReport} onClose={() => setErrorReport(null)} />
    </>
  );

  return { staging, show, stageFile, returnFocus, dialogs };
}
