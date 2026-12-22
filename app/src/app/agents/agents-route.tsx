'use client';

/**
 * `/agents` — one route, several views.
 *
 * The page keeps its chassis whatever it shows: the TopBar (which carries the
 * vertical nav), the Notifications and Tasks rails, the view selector at the
 * top, in the middle, and the "+" and "?" buttons at the bottom right. Only the middle changes, and the middle is an occupant of
 * the `agents.view` slot: the canvas (the view the page opens on), the
 * Projects view, and any view a plugin registers. The address names the
 * view (`?view=<key>`), the bare route being the default one.
 *
 * `/projects` and `/agents-grid` used to be routes of their own; they redirect
 * here. `?view=grid`, the first name of the Projects view, and
 * `?view=workspaces`, the view its sections replaced, are rewritten to it.
 *
 * On a phone the view selector stays at the top; the "?", the search and the
 * "+" gather in one bar at the foot of the screen (`agents-mobile-bar.tsx`),
 * where the view puts its own controls through `useAgentsMobileBar()`.
 *
 * The search (`agents-search.tsx`) shows its agent on the canvas: from another
 * view, it opens the canvas first (`agents-reveal.ts`).
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { Waypoints } from 'lucide-react';
import { TopBar } from '@/components/topbar';
import { PageIslandHost } from '@/components/islands/page-island-host';
import { openAgentEditor } from '@/components/agent-editor/agent-editor-modal';
import { openChat } from '@/lib/chat-navigation';
import { AgentsOrganizationContext, type AgentsAction } from '@/lib/agents-actions';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import { useSlotEntries } from '@/lib/plugin-host/render';
import { pluginsSynced, subscribePluginSync } from '@/lib/plugin-host/loader';
import {
  AGENTS_VIEW_PARAM, AGENTS_VIEW_SLOT, AgentsViewContext, agentsViewHref, agentsViews,
  canonicalAgentsViewKey, resolveAgentsView, type AgentsViewPage,
} from '@/lib/agents-views';
import { t } from '@/lib/i18n';
import { useMobile } from '@/hooks/use-mobile';
import { AGENTS_SWITCH_HEIGHT, AGENTS_SWITCH_HEIGHT_VAR, AgentsViewSelector } from './agents-view-selector';
import { AgentsMobileBarContext, AgentsMobileBarView, type AgentsMobileBar } from './agents-mobile-bar';
import { AgentsWidgetRails } from './agents-widget-rails';
import { AgentsActionMenuHost } from './agents-action-menu';
import { TeamPackPicker } from '@/components/team-pack-picker';
import { AgentsHelp } from './agents-help';
import { AgentsSearch } from './agents-search';
import { AgentsRevealContext, createAgentsReveal } from './agents-reveal';
import type { AgentsActionDialog } from './agents-action-dialogs';

const AgentsActionDialogs = dynamic(() => import('./agents-action-dialogs').then((m) => m.AgentsActionDialogs), { ssr: false });
const MobileAgentList = dynamic(() => import('@/components/mobile-agent-list').then((m) => m.MobileAgentList), { ssr: false });

export function AgentsRoute() {
  const params = useSearchParams();
  const router = useRouter();
  const raw = params.get(AGENTS_VIEW_PARAM);
  const [dialog, setDialog] = useState<AgentsActionDialog | null>(null);
  const [orgOpen, setOrgOpen] = useState(false);
  const [mobileAgentsOpen, setMobileAgentsOpen] = useState(false);
  const narrow = useMobile();
  const [barCenter, setBarCenter] = useState<HTMLElement | null>(null);
  const [barMenu, setBarMenu] = useState<HTMLElement | null>(null);
  const [barActions, setBarActions] = useState<HTMLElement | null>(null);
  const [barSearch, setBarSearch] = useState<HTMLElement | null>(null);
  const reveal = useMemo(createAgentsReveal, []);
  const requested = canonicalAgentsViewKey(raw);
  const entries = useSlotEntries(AGENTS_VIEW_SLOT);
  const views = useMemo(() => agentsViews(entries), [entries]);
  const named = requested ? views.find((view) => view.key === requested) ?? null : null;
  // A plugin's view registers once its bundle is imported, a moment after the
  // first paint: until the plugins are in, an address that names a view nobody
  // holds yet waits, rather than opening the canvas and swapping it out.
  const synced = useSyncExternalStore(subscribePluginSync, pluginsSynced, () => false);
  const waiting = requested !== null && named === null && !synced;
  const active = waiting ? null : named ?? resolveAgentsView(views, null);

  useEffect(() => {
    // `replace`, not `push`: a rewritten address must not add a step that
    // sends the back button straight to the link we just left.
    if (raw !== null && requested !== null && raw !== requested) {
      router.replace(`/agents?${AGENTS_VIEW_PARAM}=${encodeURIComponent(requested)}`);
    }
  }, [raw, requested, router]);

  const select = useCallback((key: string) => {
    if (!views.some((view) => view.key === key)) return;
    if (key !== 'canvas') setOrgOpen(false);
    // The views are client components of one route: the address changes
    // without asking the server for a page it would render identically
    // (`useSearchParams` follows a `pushState` that carries no router state).
    window.history.pushState(null, '', agentsViewHref(views, key));
  }, [views]);

  const activeKey = active?.key ?? '';
  const bar = useMemo<AgentsMobileBar | null>(
    () => (narrow ? { center: barCenter, menu: barMenu } : null),
    [narrow, barCenter, barMenu],
  );
  const canOpenOrganization = views.some(({ key }) => key === 'canvas');
  const run = (action: AgentsAction) => {
    switch (action) {
      case 'task': case 'project': case 'workspace': setDialog(action); break;
      case 'agent': openAgentEditor({ isNew: true }); break;
      case 'mainChat': openChat('/chat', router); break;
      case 'mobileAgents': setMobileAgentsOpen(true); break;
      case 'organization':
        if (!canOpenOrganization) break;
        if (activeKey !== 'canvas') select('canvas');
        setOrgOpen(true);
        break;
    }
  };

  const page = useMemo<AgentsViewPage>(() => ({
    active: activeKey,
    views: views.map(({ key, label, icon }) => ({ key, label, icon })),
    select,
  }), [activeKey, views, select]);

  const View = active?.Component ?? null;
  // The TopBar stays out of the workspace; the view and the rails are the
  // route's island, their `fixed` surfaces confined to it.
  // The views leave the selector its band at their top: none while it is not painted.
  const switchRoom = { [AGENTS_SWITCH_HEIGHT_VAR]: `${views.length >= 2 ? AGENTS_SWITCH_HEIGHT : 0}px` } as CSSProperties;
  return <div className="relative top-[var(--timon-vvt,0px)] z-[1] h-[var(--timon-vvh,100dvh)] overflow-hidden" style={switchRoom}>
    <div className="fixed inset-x-0 top-0 z-[6]"><TopBar /></div>
    <PageIslandHost>
      <AgentsViewContext.Provider value={page}>
        <AgentsMobileBarContext.Provider value={bar}>
          <AgentsActionMenuHost run={run} canOpenOrganization={canOpenOrganization} triggerHost={narrow ? barActions : undefined}>
            <AgentsOrganizationContext.Provider value={{ open: orgOpen, setOpen: setOrgOpen }}>
              <AgentsRevealContext.Provider value={reveal}>
                {View && active
                  ? <PluginBoundary key={active.key} pluginId={active.pluginId}><View /></PluginBoundary>
                  : !waiting && <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
                    <Waypoints className="size-8 text-muted-foreground" />
                    <h1 className="text-lg font-semibold">{t('nav.agents')}</h1>
                    <p className="max-w-sm text-sm text-muted-foreground">{t('agentsViews.none')}</p>
                  </div>}
              </AgentsRevealContext.Provider>
            </AgentsOrganizationContext.Provider>
            <AgentsWidgetRails />
            <AgentsViewSelector views={views} active={activeKey} onSelect={select} />
            {narrow
              ? <AgentsMobileBarView
                active={activeKey}
                holdCenter={setBarCenter}
                holdMenu={setBarMenu}
                holdSearch={setBarSearch}
                holdActions={setBarActions}
              />
              : <AgentsHelp view={activeKey} />}
            {/* It finds agents on the canvas: without the canvas, nothing to show them on. */}
            {canOpenOrganization && <AgentsSearch
              host={narrow ? barSearch : undefined}
              onChoose={(name) => reveal.request(name, () => select('canvas'))}
            />}
            {dialog && <AgentsActionDialogs dialog={dialog} onClose={() => setDialog(null)} />}
            {/* Answers the agent import's "Teams already installed", whatever the view. */}
            <TeamPackPicker />
            {mobileAgentsOpen && <MobileAgentList controller={{ open: mobileAgentsOpen, setOpen: setMobileAgentsOpen }} />}
          </AgentsActionMenuHost>
        </AgentsMobileBarContext.Provider>
      </AgentsViewContext.Provider>
    </PageIslandHost>
  </div>;
}
