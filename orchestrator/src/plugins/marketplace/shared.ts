/**
 * The daemon's one `MarketplaceDocumentStore`, under `<home>/marketplace`.
 *
 * Shared on purpose: the catalog module accepts the index, the revocation
 * reader accepts the list, and both write `state.json`. Two instances would
 * each hold their own replay floors and could write a stale one over the
 * other's; one instance keeps one view of both documents, and an index is
 * always checked against the revocations already accepted.
 *
 * Loaded from the cache at first use, never from the network.
 */
import { TIMON_HOME } from '../../paths.js';
import { MarketplaceDocumentStore, marketplaceCacheDir } from './store.js';

let shared: MarketplaceDocumentStore | null = null;

export function sharedMarketplaceStore(): MarketplaceDocumentStore {
  if (shared) return shared;
  const store = new MarketplaceDocumentStore({ dir: marketplaceCacheDir(TIMON_HOME) });
  for (const warning of store.load()) console.warn(`[marketplace] ${warning.message}`);
  shared = store;
  return store;
}
