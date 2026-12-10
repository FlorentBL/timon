/**
 * The "update available" badge of the gallery cards (CDC F-UPD-1).
 *
 * The gallery belongs to `@timon/plugins`, the updates to
 * `@timon/marketplace`, which may be switched off: the marketplace module
 * sets a source while it runs, the gallery reads it, and without one no card
 * carries a badge. One read per gallery listing, never one per card.
 */
import type { MarketplaceChannel } from './contract.js';

export type PluginUpdateBadge = {
  version: string;
  channel: MarketplaceChannel;
  /** `required`: the version asks for more than was consented to; `unknown` until its archive is read. */
  consent: 'required' | 'none' | 'unknown';
};

let source: (() => ReadonlyMap<string, PluginUpdateBadge>) | null = null;

export function setPluginUpdateSource(next: (() => ReadonlyMap<string, PluginUpdateBadge>) | null): void {
  source = next;
}

/** The updates offered now, by plugin id. Empty without a source, and when the source fails. */
export function pluginUpdates(): ReadonlyMap<string, PluginUpdateBadge> {
  if (!source) return new Map();
  try {
    return source();
  } catch (error) {
    console.warn(`[marketplace] update badges unavailable: ${error instanceof Error ? error.message : 'unknown error'}`);
    return new Map();
  }
}
