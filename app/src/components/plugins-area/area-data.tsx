'use client';

/**
 * What every screen of the Plugins area reads: the installed plugins, the
 * catalog while `@timon/marketplace` is on, and the gestures on them. Held by
 * the area's layout, so going from a view to another and back keeps what was
 * read. Off, nothing here asks anything of the catalog.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useCatalogInstall } from '@/components/catalog-install';
import type { PluginCardData } from '@/components/plugin-card';
import { useMe } from '@/hooks/use-me';
import { actingUser } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { useLicense } from '@/lib/license';
import { LOCAL_MACHINE_ID } from '@/lib/machines/machine-id';
import { activeMachineId } from '@/lib/machines/machine-storage';
import {
  CatalogReadError,
  fetchCatalogStatus,
  fetchWholeCatalog,
  MARKETPLACE_MODULE,
  type CatalogEntry,
  type MarketplaceStatus,
} from '@/lib/marketplace';
import { toggleFailureMessage, type PluginPublic } from '@/lib/plugin-gallery';
import { syncClientPlugins } from '@/lib/plugin-host/loader';
import { awaitingLocalApproval } from '@/lib/plugin-host/remote-plugins';
import { pluginViews, type PluginView } from '@/lib/plugin-view';
import { sseOn } from '@/lib/sse-stream';
import { openTeamAssistantOnFirstEnable } from '@/lib/team-packs';
import { DisableDialog } from './disable-dialog';
import { readPluginLosses, type PluginLosses } from './plugin-losses';

export type CatalogData = {
  items: CatalogEntry[];
  status: MarketplaceStatus | null;
  error: CatalogReadError | null;
  loading: boolean;
};

export type PluginsArea = {
  /** `null` until the list is read. */
  installed: PluginPublic[] | null;
  /** The last read of the list failed: the search says so instead of "none". */
  installedFailed?: boolean;
  views: PluginView[];
  /** The cards of every installed plugin, as the detail sheet reads them. */
  cards: PluginCardData[];
  /** `@timon/marketplace` is active: Discover and the catalog exist. */
  catalogOn: boolean;
  catalog: CatalogData;
  retryCatalog: () => void;
  /** A superadmin signed in to the app, with a licence that lets the set of plugins change. */
  canInstall: boolean;
  /** The licence fixes the composition: no switch, no install. */
  fixed: boolean;
  /** No licence in force: a Pro plugin is shown, not installed. */
  proLocked?: boolean;
  busy: string | null;
  /** The last refusal of a toggle. */
  failure: string | null;
  /** `undefined` while the licence fixes the composition. */
  toggle: ((id: string, enabled: boolean) => void) | undefined;
  install: (id: string) => void;
  update: (id: string) => void;
  /** The catalog plugin being downloaded and checked. */
  staging: string | null;
  reload: () => Promise<void>;
};

const AreaContext = createContext<PluginsArea | null>(null);

/** For the area's screens and tests: a value given as is. */
export const PluginsAreaProvider = AreaContext.Provider;

/** `null` outside the area: a page painted without it shows what the catalog alone says. */
export function useOptionalPluginsArea(): PluginsArea | null {
  return useContext(AreaContext);
}

export function usePluginsArea(): PluginsArea {
  const area = useContext(AreaContext);
  if (!area) throw new Error('usePluginsArea() outside the Plugins area');
  return area;
}

const EMPTY_CATALOG: CatalogData = { items: [], status: null, error: null, loading: false };

export function PluginsAreaData({ children }: { children: ReactNode }): ReactElement {
  const licence = useLicense();
  const fixed = licence?.capabilities?.plugins === 'fixed';
  // The daemon only lets a superadmin session install; others never see the button.
  const canInstall = actingUser(useMe())?.is_superadmin === true && !fixed;
  const [installed, setInstalled] = useState<PluginPublic[] | null>(null);
  const [installedFailed, setInstalledFailed] = useState(false);
  // On a remote machine: the third-party plugins whose browser half waits for
  // the same version and signature on this computer.
  const [awaiting, setAwaiting] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CatalogData>(EMPTY_CATALOG);
  const [attempt, setAttempt] = useState(0);

  /**
   * `strict` is for the toggle, and only for it. The boot and SSE paths have
   * nobody to tell — a rejection there would be unhandled — so they keep
   * returning silently on a failed GET. The toggle, on the other hand, must not
   * mistake a gallery that failed to reload for a gallery showing the truth.
   */
  const load = useCallback(async (opts?: { strict?: boolean }) => {
    const response = await fetch('/api/ui/plugins', { cache: 'no-store' }).catch((err: unknown) => {
      setInstalledFailed(true);
      throw err;
    });
    if (!response.ok) {
      setInstalledFailed(true);
      if (opts?.strict) throw new Error(`GET /api/ui/plugins → ${response.status}`);
      return;
    }
    const data = await response.json() as { plugins?: PluginPublic[] };
    const list = data.plugins ?? [];
    setInstalled(list);
    setInstalledFailed(false);
    if (activeMachineId() === LOCAL_MACHINE_ID) return;
    const local = await fetch('/api/ui/plugins/local', { cache: 'no-store' })
      .then(async (r) => (r.ok ? ((await r.json()) as { plugins?: PluginPublic[] }).plugins ?? [] : []))
      .catch(() => [] as PluginPublic[]);
    setAwaiting(awaitingLocalApproval(list, local));
  }, []);

  useEffect(() => {
    void load().catch(() => {});
    return sseOn('plugins_changed', () => { void load().catch(() => {}); });
  }, [load]);

  // Off, the area is the local one and nothing contacts the catalog (CDC F-APP-2).
  const catalogOn = installed?.some((plugin) => plugin.id === MARKETPLACE_MODULE && plugin.state === 'active') === true;

  useEffect(() => {
    if (!catalogOn) {
      setCatalog(EMPTY_CATALOG);
      return;
    }
    let cancelled = false;
    setCatalog((current) => ({ ...current, loading: true }));
    void Promise.all([fetchCatalogStatus(), fetchWholeCatalog()]).then(
      ([status, listing]) => {
        if (!cancelled) setCatalog({ items: listing.items, status, error: null, loading: false });
      },
      (err: unknown) => {
        const error = err instanceof CatalogReadError ? err : new CatalogReadError('unavailable', String(err));
        if (!cancelled) setCatalog((current) => ({ ...current, error, loading: false }));
      },
    );
    return () => { cancelled = true; };
  }, [catalogOn, attempt]);

  // A newer index, or pages read in the background since the list was: names,
  // descriptions and categories may have arrived.
  useEffect(() => {
    if (!catalogOn) return undefined;
    return sseOn('marketplace_changed', () => setAttempt((n) => n + 1));
  }, [catalogOn]);

  const reload = useCallback(async () => { await Promise.all([load({ strict: true }), syncClientPlugins()]); }, [load]);
  const { start, startUpdate, staging, dialog } = useCatalogInstall({ onInstalled: reload });

  const toggle = async (id: string, enabled: boolean): Promise<void> => {
    // Read before the first await: the list is replaced while the toggle runs.
    const team = enabled ? installed?.find((p) => p.id === id && p.kind.includes('team')) : undefined;
    setFailure(null);
    setBusy(id);
    try {
      let response: Response;
      try {
        // The id travels in the BODY, not in the path: an id like
        // `@timon/kanban` would put an encoded slash in a path segment, and the
        // ingress answers 400 with an empty body before Next ever sees it.
        response = await fetch('/api/ui/plugins/enabled', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, enabled }),
        });
      } catch {
        // A rejected fetch says the ANSWER was lost, not that the write did not
        // happen: the daemon may have applied the change and the response died
        // on the way back. So the user is told the outcome is unknown and to
        // check after a reload — never that nothing was modified.
        toast.error(t('pluginsPage.toggleFailed', { plugin: id }), {
          description: t('pluginsPage.toggleUnreachable'),
        });
        await load().catch(() => {});
        return;
      }
      if (!response.ok) {
        // A refusal must reach the user. Silently returning here is what made a
        // `core` module (403), an unknown id (404) or an expired session (401)
        // indistinguishable from a dead switch: nothing moved, nothing said why.
        const body: unknown = await response.json().catch(() => null);
        const description = toggleFailureMessage(response.status, body);
        setFailure(description);
        toast.error(t('pluginsPage.toggleFailed', { plugin: id }), { description });
        // The daemon's state is the truth; re-read it so the switch cannot stay
        // on a wish the daemon never granted.
        await load().catch(() => {});
        return;
      }
      // The daemon has already recomposed. load() only refreshes the list; the
      // in-memory slot registry that drives SlotKeyed on the catch-all would
      // otherwise wait for the async plugins_changed SSE echo. Navigating to
      // the just-disabled page before that echo lands flashes the old content.
      // Await the sync on this tab; SSE still covers the others.
      try {
        await reload();
      } catch {
        // The change WAS applied (the daemon answered 2xx) — only this tab
        // failed to catch up, either on the list GET (`strict`, so a 500 is
        // no longer mistaken for a refresh) or on the client registry. A
        // different sentence on purpose: telling the user the toggle failed
        // would send them to undo something that already happened.
        toast.warning(t('pluginsPage.toggleApplied', { plugin: id }), {
          description: t('pluginsPage.toggleSyncFailed'),
        });
      }
      if (team) void openTeamAssistantOnFirstEnable(id, team.label ?? id);
    } finally {
      setBusy(null);
    }
  };

  // A plugin whose connectors agents would lose is asked about first.
  const [losing, setLosing] = useState<{ id: string; losses: PluginLosses } | null>(null);
  const ask = async (id: string, enabled: boolean): Promise<void> => {
    if (!enabled) {
      setBusy(id);
      const losses = await readPluginLosses([id]);
      if (losses.connectors.length > 0) {
        setBusy(null);
        setLosing({ id, losses });
        return;
      }
    }
    await toggle(id, enabled);
  };

  const views = useMemo(() => pluginViews(installed ?? [], catalog.items).map((view) => (
    awaiting.has(view.id) ? { ...view, card: { ...view.card, awaitingApproval: true } } : view
  )), [installed, catalog.items, awaiting]);
  const cards = useMemo(() => views.filter((view) => view.installed !== null).map((view) => view.card), [views]);

  const value: PluginsArea = {
    installed,
    installedFailed,
    views,
    cards,
    catalogOn,
    catalog,
    retryCatalog: () => setAttempt((n) => n + 1),
    canInstall,
    fixed,
    proLocked: licence !== null && licence.status !== 'valid',
    busy,
    failure,
    toggle: fixed ? undefined : (id, enabled) => { void ask(id, enabled); },
    install: (id) => { void start(id); },
    update: (id) => { void startUpdate(id); },
    staging,
    reload,
  };

  return (
    <AreaContext.Provider value={value}>
      {children}
      {dialog}
      {losing && (
        <DisableDialog
          name={views.find((view) => view.id === losing.id)?.name ?? losing.id}
          losses={losing.losses}
          onCancel={() => setLosing(null)}
          onConfirm={() => { setLosing(null); void toggle(losing.id, false); }}
        />
      )}
    </AreaContext.Provider>
  );
}
