'use client';

/**
 * What the occupant of `plugins.bento` (client API 38) paints: the cards of
 * Discover's head, already chosen by rights, by what is here and by what the
 * catalog says. The occupant takes no props and reads the hook; it lays the
 * cards out and places the nodes the host drew.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { BentoSpan } from '@/lib/plugin-discover';

export type PluginBentoKind = 'featured' | 'connectors' | 'subscriptions' | 'skills' | 'voice' | 'category';

export type PluginBentoCard = BentoSpan & {
  /** `connectors`, `category:development`, or the id of a plugin put forward. */
  id: string;
  kind: PluginBentoKind;
  title: string;
  text: string | null;
  /** `accent`: painted solid, white words. `white`: a panel. `tint`: a wash of `hue`. */
  tone: 'accent' | 'white' | 'tint';
  /** Degrees of OKLCH. */
  hue: number;
  /** Where the card leads; `null` for a plugin that is not there yet. */
  href: string | null;
  /** The words of the card's one link; `null` when the title is that link. */
  linkLabel: string | null;
  /** A plugin put forward: where it stands here. `null` for any other card, and while the catalog is read. */
  status: 'installed' | 'available' | 'soon' | null;
  /** What stands in the way of using it (turned off, incompatible), in the reader's language. */
  note: string | null;
  /** The Install button Timon drew, when there is one to press. */
  action: ReactNode;
  /** What Timon draws under the words: a preview, logos, a picture. Decorative. */
  art: ReactNode;
};

export type PluginBentoValue = {
  /** In reading order. */
  cards: PluginBentoCard[];
};

const BentoContext = createContext<PluginBentoValue | null>(null);

export const PluginBentoProvider = BentoContext.Provider;

/** Readable by the occupant of `plugins.bento`; `null` elsewhere. */
export function usePluginBento(): PluginBentoValue | null {
  return useContext(BentoContext);
}
