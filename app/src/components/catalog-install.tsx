'use client';

/**
 * Installing a plugin of the catalog from any screen (CDC F-INST-1 to
 * F-INST-4): `start(id)` asks the daemon to download, check and stage it,
 * opens the gallery's consent sheet on the answer, and only the sheet's
 * Install button installs, through the gallery's confirmation route. The
 * Discover tab, the plugin page and a deep link all start here, so there is
 * one catalog install in the interface as there is one in the daemon.
 *
 * A bundle's children resolved from the catalog are confirmed first, each
 * with its own token, then the bundle: it then finds them installed. Nothing
 * is granted to a child on this click (no secret, no host, no program): what
 * it names is asked for on its own page afterwards, as the sheet says.
 *
 * The daemon refuses anyone but a superadmin signed in to the app; an agent
 * never reaches this: it sends the person to the plugin's page instead.
 */
import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { PluginInstallDialog } from '@/components/plugin-install-dialog';
import {
  childExecNotices,
  childVaultNotices,
  confirmInstall,
  discardPreview,
  discardPreviewGroup,
  isStalePreview,
  stageFromCatalog,
  PluginInstallError,
  stagedCatalogChildren,
  type ChildExecConsent,
  type ChildVaultConsent,
  type PluginPreview,
  type VaultConsent,
} from '@/lib/plugin-install';
import { t } from '@/lib/i18n';
import { addedByUpdate, CatalogReadError, prepareUpdate } from '@/lib/marketplace';
import { proGesture, shippedWords } from '@/lib/plugin-pro';
import { useReturnFocus } from '@/lib/return-focus';
import { openTeamAssistantOnFirstEnable } from '@/lib/team-packs';

export type CatalogInstallOptions = { version?: string; channel?: 'stable' | 'beta' };

/** The sheet of a plugin Timon presents names it as every other screen does. */
function worded(preview: PluginPreview): PluginPreview {
  const shipped = preview.id ? shippedWords(preview.id) : null;
  return shipped ? { ...preview, label: shipped.name, description: shipped.description } : preview;
}

/** The toast of a plugin that was not staged; a licence refusal carries what to do about it. */
function refusalToast(error: unknown): void {
  const description = error instanceof Error ? error.message : String(error);
  const code = error instanceof PluginInstallError || error instanceof CatalogReadError ? error.code : null;
  const gesture = proGesture(code);
  toast.error(t('pluginsPage.install.previewFailed'), {
    description,
    ...(gesture ? {
      action: {
        label: t(`pluginsPro.gesture.${gesture.kind}`),
        onClick: () => {
          if (gesture.external) window.open(gesture.href, '_blank', 'noopener,noreferrer');
          else window.location.assign(gesture.href);
        },
      },
    } : {}),
  });
}

export function useCatalogInstall({ onInstalled }: { onInstalled?: () => Promise<void> | void } = {}): {
  /** Stages `id` and opens the sheet; a refusal (revoked, incompatible, off…) is a toast. */
  start: (id: string, opts?: CatalogInstallOptions) => Promise<void>;
  /**
   * Stages the update of an installed `id` and opens the same sheet, saying
   * first what the version adds to what was granted (CDC F-UPD-2).
   */
  startUpdate: (id: string) => Promise<void>;
  /** The id being read from the catalog, to show on its button. */
  staging: string | null;
  dialog: React.ReactElement;
} {
  const [preview, setPreview] = useState<PluginPreview | null>(null);
  const [open, setOpen] = useState(false);
  const [staging, setStaging] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const last = useRef<{ stage: () => Promise<PluginPreview> } | null>(null);
  const returnFocus = useReturnFocus();

  /** Runs `stage`, opens the sheet on its preview with `notice` above it. */
  const open_ = useCallback(async (id: string, stage: () => Promise<{ preview: PluginPreview; notice: string | null }>): Promise<void> => {
    returnFocus.remember();
    setStaging(id);
    try {
      const next = await stage();
      last.current = { stage: async () => (await stage()).preview };
      setNotice(next.notice);
      setPreview(worded(next.preview));
      setOpen(true);
    } catch (err) {
      refusalToast(err);
    } finally {
      setStaging(null);
    }
  }, [returnFocus]);

  const start = useCallback(
    (id: string, opts: CatalogInstallOptions = {}): Promise<void> => open_(id, async () => ({ preview: await stageFromCatalog(id, opts), notice: null })),
    [open_],
  );

  const startUpdate = useCallback((id: string): Promise<void> => open_(id, async () => {
    const prepared = await prepareUpdate(id);
    const added = addedByUpdate(prepared.diff);
    return {
      preview: { ...prepared.preview, standing: prepared.standing },
      notice: added.length > 0
        ? t('pluginsPage.discover.updateAdds', { from: prepared.from, to: prepared.to, list: added.join('; ') })
        : t('pluginsPage.discover.updateAddsNothing', { from: prepared.from, to: prepared.to }),
    };
  }), [open_]);

  const close = (next: boolean): void => {
    if (next) return;
    setOpen(false);
    setNotice(null);
    if (preview && !installing) discardPreviewGroup(preview);
  };

  /** A 409: what the sheet showed is no longer true. Read the plugin again from the catalog. */
  const refresh = async (stale: PluginPreview, message: string): Promise<void> => {
    discardPreviewGroup(stale);
    try {
      if (!last.current) throw new Error(message);
      setPreview(worded(await last.current.stage()));
      setNotice(t('pluginsPage.install.refreshed', { reason: message }));
    } catch (err) {
      setOpen(false);
      setPreview(null);
      toast.error(t('pluginsPage.install.failed'), { description: err instanceof Error ? err.message : String(err) });
    }
  };

  const install = async (
    target: PluginPreview,
    authorizeExec?: string[],
    vault?: VaultConsent,
    execChildren?: ChildExecConsent[],
    vaultChildren?: ChildVaultConsent[],
    approveSpawn?: boolean,
    acknowledgeUnreviewed = false,
  ): Promise<void> => {
    setInstalling(true);
    const pending = stagedCatalogChildren(target);
    try {
      // The children first: the bundle then finds them installed and keeps them.
      // The one box on the sheet covers every unreviewed package of the group.
      while (pending.length > 0) {
        const child = pending[0]!;
        const outcome = await confirmInstall(child.preview.token, undefined, undefined, undefined, undefined, undefined, acknowledgeUnreviewed);
        pending.shift();
        if (!outcome.ok) toast.warning(t('pluginsPage.install.doneRefused', { name: child.preview.label ?? child.id, reason: outcome.refused ?? '' }));
      }
      const outcome = await confirmInstall(target.token, authorizeExec, vault, execChildren, vaultChildren, approveSpawn, acknowledgeUnreviewed);
      // Landed, so its Install or Update button is leaving the screen.
      if (outcome.ok) returnFocus.forget();
      setOpen(false);
      setPreview(null);
      setNotice(null);
      const name = target.label ?? target.pkg;
      if (outcome.ok) toast.success(t('pluginsPage.install.done', { name }));
      else toast.warning(t('pluginsPage.install.doneRefused', { name, reason: outcome.refused ?? '' }));
      for (const line of childExecNotices(outcome, target.children ?? [])) toast.warning(line);
      for (const line of childVaultNotices(outcome, target.children ?? [])) toast.warning(line);
      await Promise.resolve(onInstalled?.()).catch(() => {});
      if (outcome.ok && target.team) void openTeamAssistantOnFirstEnable(outcome.id, name);
    } catch (err) {
      if (isStalePreview(err)) {
        await refresh(target, (err as Error).message);
      } else {
        // The children not confirmed yet leave with the bundle's preview.
        for (const child of pending) discardPreview(child.preview.token);
        setOpen(false);
        setPreview(null);
        discardPreview(target.token);
        toast.error(t('pluginsPage.install.failed'), { description: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      setInstalling(false);
    }
  };

  const dialog = (
    <PluginInstallDialog
      preview={preview}
      open={open}
      busy={installing}
      notice={notice}
      onOpenChange={close}
      onCloseAutoFocus={returnFocus.restore}
      onInstall={(target, authorizeExec, vault, execChildren, vaultChildren, approveSpawn, acknowledgeUnreviewed) => void install(target, authorizeExec, vault, execChildren, vaultChildren, approveSpawn, acknowledgeUnreviewed)}
    />
  );
  return { start, startUpdate, staging, dialog };
}
