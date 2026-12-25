'use client';

/**
 * What the occupants of the Plugins area's shared pieces are painted for
 * (client API 38): the tile, the row, the install button and the empty state.
 * A host puts one value in context and paints the slot's occupant, the
 * product's or a plugin's: the occupant takes no props and reads the hook.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { CatalogTrust } from '@/lib/marketplace';
import type { BrowseType } from '@/lib/plugin-browse';
import type { PluginCategory } from '@/lib/plugin-categories';
import type { PluginState } from '@/lib/plugin-view';

export type PluginTileValue = {
  id: string;
  name: string;
  category: PluginCategory;
  /** A provider's logo key, read with `BrandMark`; `null` for any other plugin. */
  brand: string | null;
  /** The plugin's own picto (an address the daemon serves, or a `data:` URL); `null` when it has none. */
  iconUrl: string | null;
  /** The catalog's picture of the plugin (an address the daemon serves), drawn in full colour before anything else; `null` when it has none. */
  imageUrl: string | null;
  size: 'sm' | 'md' | 'lg';
};

export type PluginRowValue = {
  plugin: {
    id: string;
    name: string;
    description: string | null;
    category: PluginCategory;
    publisher: string | null;
    trust: CatalogTrust | null;
    state: PluginState;
    version: string | null;
    update: string | null;
    refusal: string | null;
    /** Timon revoked it: `refusal` reads in red, it must not run. */
    revoked: boolean;
    installs: number | null;
    /** Part of Timon Pro. */
    pro?: boolean;
  };
  /** The product's tile of this plugin, `plugins.tile` included. */
  tile: ReactNode;
  /** The words under the description, already in the reader's language. */
  meta: string[];
  /** A compact row: the modules of the product. */
  dense: boolean;
  /** A short row, in a shelf of Discover: no trust badge beside the name. */
  bare?: boolean;
  /** How many lines the description may take; one when absent. */
  lines?: 1 | 2;
  /** The words searched, to mark where they stand; absent outside a search. */
  highlight?: string[];
  /** The plugin's page in the app. */
  href: string;
  open: () => void;
  /** The row's one action (a switch, Install, Update…), drawn by the host; `null` when there is none. */
  action: ReactNode;
  /** `card`: the plugin stands in a grid of cards. Absent: a line of a list. */
  layout?: 'row' | 'card';
  /** What type of thing this is, in the reader's language, for a list that mixes types. */
  kindTag?: { type: BrowseType; label: string };
};

export type PluginInstallButtonValue = {
  id: string;
  name: string;
  /** `reading`: the package is being downloaded and checked, before the consent sheet. */
  step: 'install' | 'reading' | 'update' | 'installed';
  /** Opens the consent sheet; `null` when not yours to do. */
  run: (() => void) | null;
  size: 'md' | 'lg';
};

export type PluginEmptyStateValue = {
  title: string;
  text: string | null;
  /** `primary`: the way out this screen recommends, drawn as the main button. */
  action: { label: string; run: () => void; primary?: boolean } | null;
};

const TileContext = createContext<PluginTileValue | null>(null);
const RowContext = createContext<PluginRowValue | null>(null);
const InstallContext = createContext<PluginInstallButtonValue | null>(null);
const EmptyContext = createContext<PluginEmptyStateValue | null>(null);

export const PluginTileProvider = TileContext.Provider;
export const PluginRowProvider = RowContext.Provider;
export const PluginInstallButtonProvider = InstallContext.Provider;
export const PluginEmptyStateProvider = EmptyContext.Provider;

/** Readable by the occupant of `plugins.tile`; `null` elsewhere. */
export function usePluginTile(): PluginTileValue | null {
  return useContext(TileContext);
}

/** Readable by the occupant of `plugins.row`; `null` elsewhere. */
export function usePluginRow(): PluginRowValue | null {
  return useContext(RowContext);
}

/** Readable by the occupant of `plugins.install`; `null` elsewhere. */
export function usePluginInstallButton(): PluginInstallButtonValue | null {
  return useContext(InstallContext);
}

/** Readable by the occupant of `plugins.empty`; `null` elsewhere. */
export function usePluginEmptyState(): PluginEmptyStateValue | null {
  return useContext(EmptyContext);
}
