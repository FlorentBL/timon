'use client';

/**
 * What the occupants of the catalog's slots are painted for (client API 38,
 * CDC F-APP-7). A host puts one value in context and paints the slot's
 * occupant, the product's or a plugin's: the occupant takes no props and
 * reads the hook. Every read and every gesture stays the host's: an occupant
 * never calls the daemon, and never loads an address of the catalog.
 */
import { createContext, useContext } from 'react';
import type { PluginCardData } from '@/components/plugin-card';
import type {
  CatalogEntry,
  CatalogFailure,
  CatalogPluginPage,
  CatalogState,
  CatalogVersion,
  IndexedPlugin,
} from '@/lib/marketplace';

export type MarketplaceCardValue = {
  /** The plugin as the signed index lists it, with its cached page's words. */
  entry: CatalogEntry;
  /** The same plugin as the gallery's card draws it: the product's occupant paints this. */
  card: PluginCardData;
  state: CatalogState;
  /** The version installed on this machine; `null` when it is not. */
  installedVersion: string | null;
  /** The plugin's page in the app. */
  href: string;
  /** Its publisher's page in the app. */
  publisherHref: string;
  /** Opens the plugin's page. */
  open: () => void;
  /** Stages the plugin and opens the consent sheet; `null` when not offered here or not yours to install. */
  install: (() => void) | null;
  /** The install is being read from the catalog. */
  installing: boolean;
};

export type MarketplacePageValue = {
  id: string;
  loading: boolean;
  /** Why the page could not be read; `null` once it is (even from the copy this machine kept). */
  error: { failure: CatalogFailure; message: string } | null;
  plugin: CatalogPluginPage | null;
  /** The signed index's own entry; `null` when the index does not list the plugin. */
  indexed: IndexedPlugin | null;
  /** The plugin as the catalog list offers it (its refusal included); `null` before it is read. */
  entry: CatalogEntry | null;
  /** The page is the copy this machine kept: the catalog could not be reached. */
  stale: boolean;
  fetchedAt: string | null;
  /** The README of the version offered, sanitised: no script, no style, nothing loaded from elsewhere. */
  readme: { version: string; html: string } | null;
  versions: CatalogVersion[];
  state: CatalogState | null;
  installedVersion: string | null;
  /** A newer version this Timon can run; `consent: 'required'` when it asks for more than what was granted. */
  update: { version: string; consent: 'required' | 'none' | 'unknown' } | null;
  /** The previous version this machine kept, which Revert puts back; `null` when there is none. */
  rollback: string | null;
  /** A superadmin signed in to the app: the only person who installs, updates or reverts. */
  canManage: boolean;
  busy: 'install' | 'update' | 'rollback' | null;
  install: () => void;
  updateNow: () => void;
  revert: () => void;
  publisherHref: string | null;
  /** Back to the view the reader came from, else the Plugins home. */
  back: () => void;
};

const CardContext = createContext<MarketplaceCardValue | null>(null);
const PageContext = createContext<MarketplacePageValue | null>(null);

export const MarketplaceCardProvider = CardContext.Provider;
export const MarketplacePageProvider = PageContext.Provider;

/** Readable by the occupant of `marketplace.card`; `null` outside a catalog card. */
export function useMarketplaceCard(): MarketplaceCardValue | null {
  return useContext(CardContext);
}

/** Readable by the occupant of `marketplace.page` and of `marketplace.plugin.section`; `null` elsewhere. */
export function useMarketplacePage(): MarketplacePageValue | null {
  return useContext(PageContext);
}
