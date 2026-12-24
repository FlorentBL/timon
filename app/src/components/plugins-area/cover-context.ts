'use client';

/**
 * What the occupant of `plugins.cover` (client API 38) is painted for: the
 * banner at the head of a plugin's, a connector's or a skill's page. The host
 * chooses the colours and the mark; the occupant takes no props and reads them.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { CoverInk } from '@/lib/cover-art';

export type PluginCoverValue = {
  kind: 'plugin' | 'connector' | 'skill';
  id: string;
  name: string;
  /** The plugin's declared `cover`, an address the daemon serves; `null` without one. */
  imageUrl: string | null;
  /** A CSS `background` made of validated colours only: what stands behind, or instead of, the image. */
  background: string;
  /** The colour that reads on `background`. */
  ink: CoverInk;
  /** The logo, filling its box in `currentColor`, to draw as a watermark. */
  mark: ReactNode;
};

const CoverContext = createContext<PluginCoverValue | null>(null);

export const PluginCoverProvider = CoverContext.Provider;

/** Readable by the occupant of `plugins.cover`; `null` elsewhere. */
export function usePluginCover(): PluginCoverValue | null {
  return useContext(CoverContext);
}
