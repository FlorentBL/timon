'use client';

/**
 * Whether the signed-in account may connect, add, change and remove
 * connectors (`mcp:manage`). It only hides controls: the routes refuse. A
 * daemon that does not say answers yes, so its admin keeps every button.
 */
import { useMe } from '@/hooks/use-me';
import type { AuthMe } from '@/lib/auth';

export function mayManageConnectors(me: AuthMe | null): boolean {
  if (!me) return false;
  if (me.acting && !me.acting.user) return false;
  return me.can?.['mcp:manage'] !== false;
}

export function useMayManageConnectors(): boolean {
  return mayManageConnectors(useMe());
}
