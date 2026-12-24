'use client';

/**
 * One plugin read and shown before it is installed: its preview, the click that
 * installs it, and what becomes of its token. The page of a file and the window
 * of any other place hold it the same way (`use-plugin-install.tsx`).
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { ErrorToAgentDialog } from '@/components/error-to-agent-dialog';
import type { InstallClick } from '@/components/plugin-install-consents';
import { installErrorReport, type ErrorOperation, type ErrorReport } from '@/lib/error-to-agent';
import { t } from '@/lib/i18n';
import {
  childExecNotices,
  childVaultNotices,
  confirmInstall,
  discardPreview,
  isStalePreview,
  type InstallOutcome,
  type PluginPreview,
} from '@/lib/plugin-install';
import { openTeamAssistantOnFirstEnable } from '@/lib/team-packs';

export type InstallOffer = {
  preview: PluginPreview;
  /** How it was obtained, to read it again when the daemon finds it stale. */
  stage: () => Promise<PluginPreview>;
  onInstalled: () => Promise<unknown>;
};

export type InstallSession = {
  preview: PluginPreview | null;
  /** Shown, and not put away: the preview outlives it for the time of a closing animation. */
  open: boolean;
  installing: boolean;
  notice: string | null;
  begin: (offer: InstallOffer) => void;
  /** Put away without installing: the daemon forgets the preview, unless it is being installed. */
  dismiss: () => void;
  install: InstallClick;
  /** A failure toast with the one-click way to hand the error and its context to an agent (#236). */
  failToast: (title: string, err: unknown, operation: ErrorOperation, inputs?: Record<string, string>) => void;
  errorDialog: ReactElement;
};

type Shown = InstallOffer & { notice: string | null };

/** `onLanded`: installed while still shown, called once every list has been read again. */
export function useInstallSession({ onLanded }: { onLanded?: (outcome: InstallOutcome) => void } = {}): InstallSession {
  const [shown, setShown] = useState<Shown | null>(null);
  const [open, setOpen] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [errorReport, setErrorReport] = useState<ErrorReport | null>(null);
  // Read by what outlives a render: an install in flight, the screen going away.
  const live = useRef({ token: null as string | null, open: false, installing: false });
  const landed = useRef(onLanded);
  landed.current = onLanded;

  const failToast = useCallback((title: string, err: unknown, operation: ErrorOperation, inputs: Record<string, string> = {}): void => {
    toast.error(title, {
      description: err instanceof Error ? err.message : String(err),
      action: { label: t('errorToAgent.action'), onClick: () => setErrorReport(installErrorReport(err, operation, inputs)) },
    });
  }, []);

  const forget = useCallback((): void => {
    const { token } = live.current;
    live.current.token = null;
    if (token) discardPreview(token);
  }, []);

  const begin = useCallback((offer: InstallOffer): void => {
    // The one on screen gives way, but never while the daemon installs it.
    if (live.current.installing) {
      discardPreview(offer.preview.token);
      toast.info(t('pluginsPage.install.running'));
      return;
    }
    forget();
    live.current = { token: offer.preview.token, open: true, installing: false };
    setShown({ ...offer, notice: null });
    setInstalling(false);
    setOpen(true);
  }, [forget]);

  const dismiss = useCallback((): void => {
    live.current.open = false;
    setOpen(false);
    if (!live.current.installing) forget();
  }, [forget]);

  useEffect(() => () => {
    live.current.open = false;
    if (!live.current.installing) forget();
  }, [forget]);

  /**
   * A 409 means the page no longer matches the daemon (a secret created or
   * granted, a host opened, a program moved, a child of a bundle changed): nothing was installed or granted,
   * so the plugin is read again and the person reviews the fresh page.
   */
  const refresh = async (stale: Shown, message: string): Promise<void> => {
    const { preview } = stale;
    try {
      // Left meanwhile: nobody would review a fresh one.
      if (!live.current.open) throw new Error(message);
      const next = await stale.stage();
      forget();
      live.current.token = next.token;
      if (!live.current.open) {
        forget();
        throw new Error(message);
      }
      setShown({ ...stale, preview: next, notice: t('pluginsPage.install.refreshed', { reason: message }) });
    } catch (err) {
      forget();
      live.current.open = false;
      setOpen(false);
      setShown(null);
      failToast(t('pluginsPage.install.failed'), err, 'confirm', { package: preview.pkg, version: preview.version });
    }
  };

  const run = async (target: PluginPreview, agreements: Parameters<InstallClick>): Promise<void> => {
    if (!shown || live.current.installing) return;
    live.current.installing = true;
    setInstalling(true);
    let leaving = false;
    try {
      const [, authorizeExec, vault, execChildren, vaultChildren, approveSpawn, acknowledgeUnreviewed] = agreements;
      const outcome = await confirmInstall(target.token, authorizeExec, vault, execChildren, vaultChildren, approveSpawn, acknowledgeUnreviewed);
      // Spent: nothing to forget any more.
      live.current.token = null;
      const name = target.label ?? target.pkg;
      // A window goes at once; a page stays until there is another to show.
      if (!landed.current) { live.current.open = false; setOpen(false); setShown(null); }
      if (outcome.ok) toast.success(t('pluginsPage.install.done', { name }));
      else toast.warning(t('pluginsPage.install.doneRefused', { name, reason: outcome.refused ?? '' }));
      for (const line of childExecNotices(outcome, target.children ?? [])) toast.warning(line);
      for (const line of childVaultNotices(outcome, target.children ?? [])) toast.warning(line);
      await shown.onInstalled().catch(() => {});
      if (live.current.open && landed.current) {
        leaving = true;
        landed.current(outcome);
      }
      if (outcome.ok && target.team) void openTeamAssistantOnFirstEnable(outcome.id, name);
    } catch (err) {
      if (isStalePreview(err)) {
        await refresh(shown, (err as Error).message);
      } else {
        if (!live.current.open) forget();
        failToast(t('pluginsPage.install.failed'), err, 'confirm', { package: target.pkg, version: target.version });
      }
    } finally {
      live.current.installing = false;
      // The page on its way out keeps its action off: its token is spent.
      if (!leaving) setInstalling(false);
    }
  };

  return {
    preview: shown?.preview ?? null,
    open,
    installing,
    notice: shown?.notice ?? null,
    begin,
    dismiss,
    install: (...agreements) => { void run(agreements[0], agreements); },
    failToast,
    errorDialog: <ErrorToAgentDialog report={errorReport} onClose={() => setErrorReport(null)} />,
  };
}
