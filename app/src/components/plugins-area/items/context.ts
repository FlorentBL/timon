'use client';

/**
 * The card connectors and skills share, and what the occupants of its three
 * pieces are painted for (client API 38): the tile, the row and the page. The
 * three kinds of the area stay separate (storage, permissions, routes and
 * gesture); only their presentation is common. Plugins keep their own pieces
 * (`plugins.tile`, `plugins.row`).
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { AppCardLogo } from '@/components/app-card/app-card-context';
import type { BrowseType } from '@/lib/plugin-browse';

export type ItemKind = 'connector' | 'skill';

/**
 * - `available`: offered, not set up.
 * - `connected`: a connector agents can be given.
 * - `attention`: set up, but something waits for the person (`note` says what).
 * - `ready`: a skill an agent can read.
 */
export type ItemState = 'available' | 'connected' | 'attention' | 'ready';

/** The id of the one entry of `usedBy` that stands for every agent, those created later included. */
export const EVERY_AGENT = '*';

export type AreaItem = {
  kind: ItemKind;
  /** Unique within its kind: an MCP server id, a skill id. */
  id: string;
  name: string;
  description: string | null;
  /** Who made it, in words: a connector's publisher, a skill's origin. */
  author: string | null;
  state: ItemState;
  /** Why it is `attention`, already worded. */
  note: string | null;
  /** The agents that hold it. */
  usedBy: { id: string; name: string }[];
  /**
   * The plugin it comes from; `href` is that plugin's page, `null` when this
   * account has none to open. `author` says it in words.
   */
  providedBy?: { id: string; name: string; href: string | null };
};

/** A connector's mark, as the catalog draws it: path data on the publisher's colour. */
export type ItemLogo = { color: string; monogram: string; mark: AppCardLogo | null };

export type ItemTileValue = {
  kind: ItemKind;
  id: string;
  name: string;
  /** A connector of the catalog; `null` for any other item. */
  logo: ItemLogo | null;
  /** The hue of a tile without a logo, in degrees. */
  hue: number;
  size: 'sm' | 'md' | 'lg';
};

export type ItemRowValue = {
  item: AreaItem;
  /** The product's tile of this item, `items.tile` included. */
  tile: ReactNode;
  /** The words under the description, already in the reader's language. */
  meta: string[];
  /** The words searched, to mark where they stand; absent outside a search. */
  highlight?: string[];
  /** The item's page in the app. */
  href: string;
  open: () => void;
  /** The row's one action or state, drawn by the host; `null` when there is none. */
  action: ReactNode;
  /** `card`: the item stands in a grid of cards. Absent: a line of a list. */
  layout?: 'row' | 'card';
  /** What type of thing this is, in the reader's language, for a list that mixes types. */
  kindTag?: { type: BrowseType; label: string };
};

export type ItemPageTab = { id: string; label: string; count: number | null };

export type ItemPageValue = {
  item: AreaItem;
  /** The large tile, `items.tile` included. */
  tile: ReactNode;
  /** The banner above the header, `plugins.cover` included. */
  cover: ReactNode;
  back: { label: string; run: () => void };
  /** The item's gesture (connect, give to an agent, open); `null` when there is none. */
  action: ReactNode;
  tabs: ItemPageTab[];
  tab: string;
  selectTab: (id: string) => void;
  /** The content of the current tab, drawn by the host. */
  body: ReactNode;
  /** The column beside it; `null` when the host has nothing to add. */
  aside: ReactNode;
};

const TileContext = createContext<ItemTileValue | null>(null);
const RowContext = createContext<ItemRowValue | null>(null);
const PageContext = createContext<ItemPageValue | null>(null);

export const ItemTileProvider = TileContext.Provider;
export const ItemRowProvider = RowContext.Provider;
export const ItemPageProvider = PageContext.Provider;

/** Readable by the occupant of `items.tile`; `null` elsewhere. */
export function useItemTile(): ItemTileValue | null {
  return useContext(TileContext);
}

/** Readable by the occupant of `items.row`; `null` elsewhere. */
export function useItemRow(): ItemRowValue | null {
  return useContext(RowContext);
}

/** Readable by the occupant of `items.page`; `null` elsewhere. */
export function useItemPage(): ItemPageValue | null {
  return useContext(PageContext);
}
