'use client';

import dynamic from 'next/dynamic';
import { FolderKanban } from 'lucide-react';
import { AGENTS_VIEW_SLOT } from '@/lib/plugin-host/slots';
import { isNavSurfaceAllowed, isPageSurfaceAllowed } from '@/lib/capabilities';
import { registerNavItem } from './nav';
import type { BundledClientPlugin } from './types';

// Loaded on demand (docs/BUNDLE-SIZE.md): statically imported, every page of the app paid for it.
const AgentsGridClient = dynamic(() => import('@/app/agents-grid/agents-grid-client').then((m) => m.AgentsGridClient), { ssr: false });

/** The page the grid had before it became a view of `/agents`: its grant still opens the grid. */
const FORMER_PROJECTS_PAGE = '/projects';
/** The route the catalogue lists for this module (`bundled-identity.ts`): `page:` of it grants the view alone. */
const PROJECTS_VIEW_PAGE = '/agents?view=projects';

/** The Projects view of `/agents` (`?view=projects`) has its own switch in the plugin catalog. */
export const agentsProjectsClient: BundledClientPlugin = {
  module: '@timon/agents-projects',
  apply(ctx) {
    const viewOnly = isPageSurfaceAllowed(ctx.caps, FORMER_PROJECTS_PAGE) || isPageSurfaceAllowed(ctx.caps, PROJECTS_VIEW_PAGE);
    if (!isPageSurfaceAllowed(ctx.caps, '/agents') && !viewOnly) return;
    ctx.register({ slot: AGENTS_VIEW_SLOT, key: 'projects', view: { label: 'agentsViews.projects', Icon: FolderKanban, order: 20 } }, AgentsGridClient);
    // A role granted the grid but not the Agents page has no Agents entry in
    // the menu (`@timon/agents` checks `/agents`): it keeps the Projects entry
    // it had, which leads to the same view. Never both entries at once.
    if (viewOnly && !isNavSurfaceAllowed(ctx.caps, '/agents', '@timon/agents')) {
      registerNavItem(ctx, { href: FORMER_PROJECTS_PAGE, labelKey: 'nav.projects', icon: FolderKanban, order: 30, activeRoutes: ['/agents'] });
    }
  },
};
