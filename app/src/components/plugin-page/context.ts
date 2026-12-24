'use client';

/**
 * What the product's page knows beyond `useMarketplacePage()`: what this
 * machine has of the plugin, and the catalog's images as daemon paths. Kept
 * out of the SDK's value, which third-party occupants of `marketplace.page`
 * read.
 */
import { createContext } from 'react';
import type { CatalogMediaPaths } from '@/lib/marketplace';
import type { PluginView } from '@/lib/plugin-view';

/** The plugin as the Plugins area holds it; `null` outside of it, or while it is not read. */
export const PluginViewContext = createContext<PluginView | null>(null);

export const PluginMediaContext = createContext<CatalogMediaPaths | null>(null);
