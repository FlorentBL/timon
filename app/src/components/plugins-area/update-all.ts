/**
 * The "Update all" under way. Held outside the Installed screen: leaving the
 * view neither stops it nor loses what failed, and it cannot be started twice.
 */
import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { t } from '@/lib/i18n';
import { prepareUpdate } from '@/lib/marketplace';
import { confirmInstall, discardPreviewGroup } from '@/lib/plugin-install';
import { updateInTurn, type PendingUpdate, type UpdateDeps, type UpdateOutcome } from '@/lib/plugin-installed';

export type UpdateAllState = {
  running: boolean;
  /** The ids not done yet, the one being updated included. */
  waiting: ReadonlySet<string>;
  /** By `id@version`: a later version starts clean. */
  outcomes: Readonly<Record<string, UpdateOutcome>>;
};

const IDLE: UpdateAllState = { running: false, waiting: new Set(), outcomes: {} };

let state = IDLE;
const listeners = new Set<() => void>();

function set(next: UpdateAllState): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useUpdateAll(): UpdateAllState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

export function outcomeKey(id: string, version: string): string {
  return `${id}@${version}`;
}

const DEPS: UpdateDeps = {
  prepare: prepareUpdate,
  confirm: (token) => confirmInstall(token),
  discard: discardPreviewGroup,
};

export async function startUpdateAll(pending: readonly PendingUpdate[], reload: () => Promise<void>, deps: UpdateDeps = DEPS): Promise<void> {
  if (state.running || pending.length === 0) return;
  const tally = { done: 0, consent: 0, failed: 0 };
  set({ running: true, waiting: new Set(pending.map((item) => item.id)), outcomes: {} });
  try {
    await updateInTurn(pending, deps, {
      start: () => {},
      end: async (item, outcome) => {
        tally[outcome.kind] += 1;
        // The row leaves its group on the reload; a failed reload changes nothing done.
        if (outcome.kind === 'done') await reload().catch(() => {});
        const waiting = new Set(state.waiting);
        waiting.delete(item.id);
        set({ running: true, waiting, outcomes: { ...state.outcomes, [outcomeKey(item.id, item.version)]: outcome } });
      },
    });
  } finally {
    set({ ...state, running: false, waiting: new Set() });
  }
  const summary = [
    tally.done > 0 ? t('pluginsInstalled.summary.done', { count: tally.done }) : null,
    tally.consent > 0 ? t('pluginsInstalled.summary.consent', { count: tally.consent }) : null,
    tally.failed > 0 ? t('pluginsInstalled.summary.failed', { count: tally.failed }) : null,
  ].filter(Boolean).join(' ');
  if (tally.failed > 0) toast.warning(summary);
  else toast.success(summary);
}

export function resetUpdateAllForTests(): void {
  set(IDLE);
}
