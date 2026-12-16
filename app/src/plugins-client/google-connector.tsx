'use client';

import dynamic from 'next/dynamic';
import { MCP_FEATURED_SLOT } from '@/lib/mcp-tab-context';
import { registerPage } from './page';
import { GOOGLE_CONNECTOR_ROUTE } from './google-connector/model';
import type { BundledClientPlugin } from './types';

// Loaded on demand (docs/BUNDLE-SIZE.md): only the Connectors tab and the page pay for them.
const GoogleConnectorRow = dynamic(() => import('./google-connector/connector-row').then((m) => m.GoogleConnectorRow), { ssr: false });
const GoogleConnectorPage = dynamic(() => import('./google-connector/google-page').then((m) => m.GoogleConnectorPage), { ssr: false });

/**
 * Client half of `@timon/google-connector`: the agents' Google accounts. Its
 * page holds every setting (accounts, access per service, agents, plugins,
 * disconnect); the Connectors tab only gets a row that opens it, after the
 * official connectors, whose list stays as it was.
 */
export const googleConnectorClient: BundledClientPlugin = {
  module: '@timon/google-connector',
  apply(ctx) {
    ctx.register({ slot: MCP_FEATURED_SLOT, order: 20 }, GoogleConnectorRow);
    registerPage(ctx, { route: GOOGLE_CONNECTOR_ROUTE, Component: GoogleConnectorPage });
  },
};
