'use client';

import dynamic from 'next/dynamic';
import { MARKETPLACE_CARD_SLOT, MARKETPLACE_PAGE_SLOT } from '@/lib/plugin-host/slots';
import type { BundledClientPlugin } from './types';

// Loaded on demand (docs/BUNDLE-SIZE.md): only the gallery's catalog paints them.
const ProductMarketplaceCard = dynamic(() => import('@/components/marketplace/marketplace-card').then((m) => m.ProductMarketplaceCard), { ssr: false });
const ProductMarketplacePage = dynamic(() => import('@/components/marketplace/plugin-page').then((m) => m.ProductMarketplacePage), { ssr: false });

/**
 * The browser half of `@timon/marketplace`: the default occupants of a
 * catalog card and of a plugin's page (CDC F-APP-7). The Discover tab and the
 * two pages are Next routes of the gallery; their hosts paint these, or the
 * plugin that took the slot.
 */
export const marketplaceClient: BundledClientPlugin = {
  module: '@timon/marketplace',
  apply(ctx) {
    ctx.register({ slot: MARKETPLACE_CARD_SLOT, fallback: true }, ProductMarketplaceCard);
    ctx.register({ slot: MARKETPLACE_PAGE_SLOT, fallback: true }, ProductMarketplacePage);
  },
};
