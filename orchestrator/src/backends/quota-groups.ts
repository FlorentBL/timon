/**
 * Which quota group a model belongs to, as the last usage reading of its backend said
 * (`AccountUsage.modelGroups`, `UsageWindow.group`).
 *
 * Why a memory and not a call. The question comes up where nothing may wait: a rate-limit
 * notice reaches `processEvent` synchronously, and a provider's usage probe can take seconds
 * (it may start a process). So the mapping is kept from whatever reading last passed through
 * the daemon, the gauge's included, and a model it never placed has NO group: its limit then
 * blocks the whole backend, which is what every backend did before groups existed.
 *
 * A leaf module: no database, no backend registry.
 */
import type { AccountUsage } from './types.js';

type Mapping = ReadonlyMap<string, string>;

const byBackend = new Map<string, Mapping>();

/**
 * Keeps what a reading says of its models. A reading that places none forgets the earlier
 * mapping: the provider stopped saying, and a stale group would split a limit wrongly.
 */
export function rememberQuotaGroups(backend: string, usage: AccountUsage | null | undefined): void {
  const groups = usage?.modelGroups;
  const entries = groups && typeof groups === 'object'
    ? Object.entries(groups).filter(([model, group]) => model !== '' && typeof group === 'string' && group !== '')
    : [];
  if (entries.length === 0) byBackend.delete(backend);
  else byBackend.set(backend, new Map(entries));
}

/** The group of `model` on `backend`, or null when it is not known. */
export function quotaGroupOf(backend: string, model: string | null | undefined): string | null {
  if (!model) return null;
  return byBackend.get(backend)?.get(model) ?? null;
}

/** Whether a reading of `backend` ever placed a model in a group. */
export function hasQuotaGroups(backend: string): boolean {
  return byBackend.has(backend);
}

/** Forgets every mapping: for tests. */
export function forgetQuotaGroups(): void {
  byBackend.clear();
}
