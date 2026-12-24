'use client';

/**
 * What the occupant of `plugins.pro` is painted for (client API 38): the call
 * to Timon Pro, at the head of its offer, on Discover, or on a Pro plugin's
 * page. The host words it and decides, by the licence and the viewer's rights,
 * which actions there are; the occupant only draws them.
 */
import { createContext, useContext } from 'react';

export type PluginProAction = {
  /** `plans` opens the site's offers, `activate` the licence screen, `offer` the Timon Pro page. */
  id: 'plans' | 'activate' | 'offer';
  label: string;
  href: string;
  /** Opens in the browser, outside the app. */
  external: boolean;
  /** To call when the link is followed. */
  select: () => void;
};

export type PluginProValue = {
  /** `hero` heads the offer, `band` is the call on Discover, `gate` stands on a Pro plugin's page. */
  variant: 'hero' | 'band' | 'gate';
  title: string;
  text: string;
  /** Said once a licence is in force, `null` otherwise. */
  status: string | null;
  actions: PluginProAction[];
};

const ProContext = createContext<PluginProValue | null>(null);

export const PluginProProvider = ProContext.Provider;

/** Readable by the occupant of `plugins.pro`; `null` elsewhere. */
export function usePluginPro(): PluginProValue | null {
  return useContext(ProContext);
}
