'use client';

/**
 * What the occupant of the type chips at the head of the area is painted for
 * (client API 38, `plugins.types`). The host decides what is there, what it
 * counts and where it leads, by the viewer's rights.
 */
import { createContext, useContext } from 'react';
import type { BrowseType } from '@/lib/plugin-browse';

export type PluginTypeChip = {
  id: 'all' | BrowseType;
  label: string;
  /** `null` for "All", and while the list is read. */
  count: number | null;
  href: string;
  current: boolean;
};

export type PluginTypesValue = { types: PluginTypeChip[] };

const TypesContext = createContext<PluginTypesValue | null>(null);

export const PluginTypesProvider = TypesContext.Provider;

/** Readable by the occupant of `plugins.types`; `null` elsewhere. */
export function usePluginTypes(): PluginTypesValue | null {
  return useContext(TypesContext);
}
