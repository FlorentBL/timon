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
  stagedCatalogChildren,
  type ChildExecConsent,
  type ChildVaultConsent,
  type PluginPreview,
  type VaultConsent,
} from '@/lib/plugin-install';
import { t } from '@/lib/i18n';
import { openTeamAssistantOnFirstEnable } from '@/lib/team-packs';

export type CatalogInstallOptions = { version?: string; channel?: 'stable' | 'beta' };

export function useCatalogInstall({ onInstalled }: { onInstalled?: () => Promise<void> | void } = {}): {
  /** Stages `id` and opens the sheet; a refusal (revoked, incompatible, off…) is a toast. */
  start: (id: string, opts?: CatalogInstallOptions) => Promise<void>;
  /** The id being read from the catalog, to show on its button. */
  staging: string | null;
  dialog: React.ReactElement;
} {
  const [preview, setPreview] = useState<PluginPreview | null>(null);
  const [open, setOpen] = useState(false);
  const [staging, setStaging] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const last = useRef<{ id: string; opts: CatalogInstallOptions } | null>(null);

  const start = useCallback(async (id: string, opts: CatalogInstallOptions = {}): Promise<void> => {
    setStaging(id);
    try {
      const next = await stageFromCatalog(id, opts);
      last.current = { id, opts };
      setNotice(null);
      setPreview(next);
      setOpen(true);
    } catch (err) {
      toast.error(t('pluginsPage.install.previewFailed'), { description: err instanceof Error ? err.message : String(err) });
    } finally {
      setStaging(null);
    }
  }, []);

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
      setPreview(await stageFromCatalog(last.current.id, last.current.opts));
      setNotice(t('pluginsPage.install.refreshed', { reason: message }));
    } catch (err) {
      setOpen(false);
      setPreview(null);
      toast.error(t('pluginsPage.install.failed'), { description: err instanceof Error ? err.message : String(err) });
    }
  };

  const install = async (target: PluginPreview, authorizeExec?: string[], vault?: VaultConsent, execChildren?: ChildExecConsent[], vaultChildren?: ChildVaultConsent[]): Promise<void> => {
    setInstalling(true);
    const pending = stagedCatalogChildren(target);
    try {
      // The children first: the bundle then finds them installed and keeps them.
      while (pending.length > 0) {
        const child = pending[0]!;
        const outcome = await confirmInstall(child.preview.token);
        pending.shift();
        if (!outcome.ok) toast.warning(t('pluginsPage.install.doneRefused', { name: child.preview.label ?? child.id, reason: outcome.refused ?? '' }));
      }
      const outcome = await confirmInstall(target.token, authorizeExec, vault, execChildren, vaultChildren);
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
      onInstall={(target, authorizeExec, vault, execChildren, vaultChildren) => void install(target, authorizeExec, vault, execChildren, vaultChildren)}
    />
  );
  return { start, staging, dialog };
}
