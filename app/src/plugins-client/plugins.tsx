'use client';

import dynamic from 'next/dynamic';
import { Blocks } from 'lucide-react';
import { offeredSpaces } from '@/lib/area-spaces';
import {
  PLUGINS_BENTO_SLOT, PLUGINS_EMPTY_SLOT, PLUGINS_INSTALL_SLOT, PLUGINS_ROW_SLOT, PLUGINS_TILE_SLOT,
  PLUGINS_PRO_SLOT, PLUGINS_TYPES_SLOT, PLUGINS_WORLDS_SLOT,
} from '@/lib/plugin-host/slots';
import { registerNavItem } from './nav';
import type { BundledClientPlugin } from './types';

// Loaded on demand (docs/BUNDLE-SIZE.md): only the Plugins area paints them.
const ProductPluginTile = dynamic(() => import('@/components/plugins-area/pieces').then((m) => m.ProductPluginTile), { ssr: false });
const ProductPluginRow = dynamic(() => import('@/components/plugins-area/pieces').then((m) => m.ProductPluginRow), { ssr: false });
const ProductPluginInstallButton = dynamic(() => import('@/components/plugins-area/pieces').then((m) => m.ProductPluginInstallButton), { ssr: false });
const ProductPluginEmptyState = dynamic(() => import('@/components/plugins-area/pieces').then((m) => m.ProductPluginEmptyState), { ssr: false });

const ProductPluginBento = dynamic(() => import('@/components/plugins-area/bento').then((m) => m.ProductPluginBento), { ssr: false });

const ProductPluginWorlds = dynamic(() => import('@/components/plugins-area/head').then((m) => m.ProductPluginWorlds), { ssr: false });
const ProductPluginTypes = dynamic(() => import('@/components/plugins-area/head').then((m) => m.ProductPluginTypes), { ssr: false });
const ProductPluginPro = dynamic(() => import('@/components/plugins-area/pro-banner').then((m) => m.ProductPluginPro), { ssr: false });

/** The Plugins area lists what `@timon/plugins` serves on `/api/plugins`. */
export const corePluginsClient: BundledClientPlugin = {
  module: '@timon/plugins',
  apply(ctx) {
    // One entry for the area: whoever may see one of its spaces gets it.
    if (offeredSpaces(ctx.caps).length > 0) {
      registerNavItem(ctx, {
        href: '/plugins', labelKey: 'nav.plugins', icon: Blocks, order: 270, allowed: true,
        activeRoutes: ['/connectors/google'],
      });
    }
    ctx.register({ slot: PLUGINS_TILE_SLOT, fallback: true }, ProductPluginTile);
    ctx.register({ slot: PLUGINS_ROW_SLOT, fallback: true }, ProductPluginRow);
    ctx.register({ slot: PLUGINS_INSTALL_SLOT, fallback: true }, ProductPluginInstallButton);
    ctx.register({ slot: PLUGINS_EMPTY_SLOT, fallback: true }, ProductPluginEmptyState);
    ctx.register({ slot: PLUGINS_BENTO_SLOT, fallback: true }, ProductPluginBento);
    ctx.register({ slot: PLUGINS_WORLDS_SLOT, fallback: true }, ProductPluginWorlds);
    ctx.register({ slot: PLUGINS_TYPES_SLOT, fallback: true }, ProductPluginTypes);
    ctx.register({ slot: PLUGINS_PRO_SLOT, fallback: true }, ProductPluginPro);
  },
};
