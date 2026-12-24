'use client';

/**
 * Whether the signed-in account may connect, add, change and remove
 * connectors (`mcp:manage`). It only hides controls: the routes refuse. A
 * daemon that does not say answers yes, so its admin keeps every button.
 */
import { useMe } from '@/hooks/use-me';
import { meCan, type AuthMe } from '@/lib/auth';

/** What the signed-in account may say about who gets a server. */
export type ScopeRights = {
  /** Give it to agents one by one (`agents:manage`). */
  some: boolean;
  /** Give it to all of Timon: it reaches projects and missions this account must be able to see and configure. */
  all: boolean;
};

export function scopeRights(me: AuthMe | null): ScopeRights {
  const some = meCan(me, 'agents:manage') === true && !(me?.acting && !me.acting.user);
  return { some, all: some && meCan(me, 'agents:privileged-config') === true && me?.hiddenProjects !== true };
}

export function useScopeRights(): ScopeRights {
  return scopeRights(useMe());
}

export function mayManageConnectors(me: AuthMe | null): boolean {
  if (!me) return false;
  if (me.acting && !me.acting.user) return false;
  return me.can?.['mcp:manage'] !== false;
}

export function useMayManageConnectors(): boolean {
  return mayManageConnectors(useMe());
}
