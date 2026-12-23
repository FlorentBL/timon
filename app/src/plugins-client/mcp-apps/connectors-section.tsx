'use client';

/**
 * The official connectors: the remote MCP servers of their publishers,
 * connected in one click (docs/MCP-APPS.md), one group of cards per category
 * in the Connectors space of Plugins (`mcp.featured` slot). They are MCP
 * servers like the others, set apart only because they need no form. The
 * space holds the gestures (`connectors/actions.tsx`); each card is painted by
 * the `apps.card` slot.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useMcpTab } from '@/lib/mcp-tab-context';
import { AppCardHost } from '@/components/app-card/app-card';
import type { AppCardApp, AppCardCategory, AppCardLogo, AppCardStatus } from '@/components/app-card/app-card-context';
import { useConnectorActions } from '@/components/plugins-area/connectors/actions-context';
import { CONNECTORS_CHANGED } from '@/components/plugins-area/connectors/source';
import { getLocale, t } from '@/lib/i18n';

type Localized = { en: string; fr: string };

/** An entry as `GET /api/mcp-apps` sends it (`AppView` of the daemon). */
export type AppView = {
  slug: string;
  name: string;
  publisher: string;
  category: AppCardCategory;
  tagline: Localized;
  description: Localized;
  examples: { en: string[]; fr: string[] };
  mcp: { url: string };
  auth: { type: 'oauth' } | { type: 'none' } | { type: 'key'; help_url: string; label: Localized };
  links: { website: string; privacy: string; terms: string };
  icon: { monogram: string; color: string; logo?: AppCardLogo & { source: string } };
  state: {
    connected: boolean;
    blocked: boolean;
    mcp_id: string;
    oauth_status: 'none' | 'pending' | 'authorized' | 'expired' | null;
    last_status?: string | null;
  };
};

export const APP_CATEGORY_ORDER: readonly AppCardCategory[] = ['code', 'data', 'design', 'productivity', 'business'];

/** The grid of the space's cards. */
export const CARD_GRID = 'grid grid-cols-[repeat(auto-fill,minmax(min(258px,100%),1fr))] gap-3';

/** The catalogue's texts exist in English and French: any other language reads English. */
function catalogueLanguage(locale: string): 'en' | 'fr' {
  return locale === 'fr' || locale.startsWith('fr-') ? 'fr' : 'en';
}

/** The card's view of an entry, in the viewer's language. */
export function appCardApp(view: AppView, viewerLocale: string): AppCardApp {
  const locale = catalogueLanguage(viewerLocale);
  return {
    slug: view.slug,
    name: view.name,
    publisher: view.publisher,
    category: view.category,
    tagline: view.tagline[locale],
    description: view.description[locale],
    examples: view.examples[locale],
    url: view.mcp.url,
    auth: view.auth.type === 'key'
      ? { type: 'key', label: view.auth.label[locale], helpUrl: view.auth.help_url }
      : { type: view.auth.type },
    links: view.links,
    icon: view.icon.logo
      ? { monogram: view.icon.monogram, color: view.icon.color, logo: { viewBox: view.icon.logo.viewBox, paths: view.icon.logo.paths } }
      : { monogram: view.icon.monogram, color: view.icon.color },
    mcpId: view.state.mcp_id,
  };
}

/** What a card shows, from the daemon's state and the gesture under way. */
export function appStatus(view: AppView, busy: boolean): AppCardStatus {
  if (busy) return 'connecting';
  if (view.state.blocked) return 'blocked';
  if (!view.state.connected) return 'available';
  // A grant the publisher now refuses is a sign-in to do again, too.
  if (view.auth.type === 'oauth' && (view.state.oauth_status !== 'authorized' || view.state.last_status === 'needs-auth')) return 'consent';
  return 'connected';
}

/** Connected connectors first, then the catalogue's order (by name), inside each category. */
export function connectorsInOrder(views: readonly AppView[]): AppView[] {
  return [...views].sort((a, b) => Number(b.state.connected) - Number(a.state.connected));
}

/** Search over what the card shows, accents and case ignored. */
export function appMatches(app: AppCardApp, query: string, categoryLabel: string): boolean {
  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const q = fold(query.trim());
  if (!q) return true;
  return [app.name, app.publisher, app.tagline, app.description, categoryLabel].some((field) => fold(field).includes(q));
}

/**
 * The cards of one view. The home lists what is left to connect (the connected
 * ones head the page), a category lists all of it, and the view of what is
 * connected is the space's own list.
 */
export function sectionViews(apps: readonly AppView[], view: { category?: AppCardCategory; inSpace: boolean }): AppView[] {
  if (view.category) return connectorsInOrder(apps.filter((app) => app.category === view.category));
  return view.inSpace ? apps.filter((app) => !app.state.connected) : connectorsInOrder(apps);
}

export function ConnectorsSection(): ReactElement | null {
  const tab = useMcpTab();
  const actions = useConnectorActions();
  const query = tab?.query ?? '';
  const category = tab?.category;
  const connectedOnly = tab?.connectedOnly === true;
  const inSpace = tab !== null;
  const [apps, setApps] = useState<AppView[] | null>(null);
  const [vaultOff, setVaultOff] = useState(false);
  const [failed, setFailed] = useState(false);
  const locale = getLocale();
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/ui/mcp-apps', { cache: 'no-store' });
      if (!r.ok) throw new Error(String(r.status));
      const j = (await r.json()) as { apps: AppView[]; vault: boolean };
      if (!mounted.current) return;
      setApps(j.apps);
      setVaultOff(j.vault === false);
      setFailed(false);
    } catch {
      if (mounted.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    // The space says when a server changed, and polls while a consent runs elsewhere.
    const again = (): void => { void refresh(); };
    window.addEventListener(CONNECTORS_CHANGED, again);
    return () => { mounted.current = false; window.removeEventListener(CONNECTORS_CHANGED, again); };
  }, [refresh]);

  const groups = useMemo(() => {
    const out = new Map<AppCardCategory, { view: AppView; app: AppCardApp }[]>();
    for (const view of sectionViews(apps ?? [], { category, inSpace })) {
      const app = appCardApp(view, locale);
      if (!appMatches(app, query, t(`apps.category.${view.category}`))) continue;
      const list = out.get(view.category) ?? [];
      list.push({ view, app });
      out.set(view.category, list);
    }
    return APP_CATEGORY_ORDER.filter((c) => out.has(c)).map((c) => ({ category: c, items: out.get(c)! }));
  }, [apps, query, locale, category, inSpace]);

  if (connectedOnly) return null;
  if (failed && !apps) return <p className="mb-2 text-[12.5px] text-muted-foreground">{t('apps.loadFailed')}</p>;
  if (groups.length === 0) return null;

  return (
    <div className="mb-8 flex flex-col gap-8" data-connectors-section>
      {groups.map(({ category, items }) => (
        <section key={category} aria-label={t(`apps.category.${category}`)}>
          {/* The category's own view is already headed by its name. */}
          {!tab?.category && (
            <h2
              id={`mcp-connectors-${category}`}
              data-toc={t(`apps.category.${category}`)}
              data-toc-count={items.length}
              className="m-0 mb-3 text-[18px] font-semibold -tracking-[0.01em]"
            >
              {t(`apps.category.${category}`)} <span className="ml-1 font-normal tabular-nums text-muted-foreground">{items.length}</span>
            </h2>
          )}
          <div className={CARD_GRID}>
            {items.map(({ view }) => <AppCardHost key={view.slug} value={actions.cardValue(view, vaultOff)} />)}
          </div>
        </section>
      ))}
      <p className="m-0 max-w-[760px] text-[12px] leading-relaxed text-muted-foreground">{t('apps.footer')}</p>
    </div>
  );
}
