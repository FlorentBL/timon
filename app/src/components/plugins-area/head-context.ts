'use client';

/**
 * What the occupants of the two pieces at the head of the area are painted for
 * (client API 37): the two worlds (`plugins.worlds`) and the type chips
 * (`plugins.types`). The host decides what is there, what it counts and where
 * it leads, by the viewer's rights.
 */
import { createContext, useContext } from 'react';
import type { BrowseType } from '@/lib/plugin-browse';

export type PluginWorld = {
  /** `plugins` holds the MCP connectors too. */
  id: 'plugins' | 'skills';
  name: string;
  /** One sentence: what this world holds. */
  text: string;
  /** What it holds, or what answers the words searched; `null` while it is read. */
  count: number | null;
  href: string;
  current: boolean;
};

export type PluginWorldsValue = { worlds: PluginWorld[] };

export type PluginTypeChip = {
  id: 'all' | BrowseType;
  label: string;
  /** `null` for "All", and while the list is read. */
  count: number | null;
  href: string;
  current: boolean;
};

export type PluginTypesValue = { types: PluginTypeChip[] };

const WorldsContext = createContext<PluginWorldsValue | null>(null);
const TypesContext = createContext<PluginTypesValue | null>(null);

export const PluginWorldsProvider = WorldsContext.Provider;
export const PluginTypesProvider = TypesContext.Provider;

/** Readable by the occupant of `plugins.worlds`; `null` elsewhere. */
export function usePluginWorlds(): PluginWorldsValue | null {
  return useContext(WorldsContext);
}

/** Readable by the occupant of `plugins.types`; `null` elsewhere. */
export function usePluginTypes(): PluginTypesValue | null {
  return useContext(TypesContext);
}
