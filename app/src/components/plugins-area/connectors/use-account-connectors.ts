'use client';

/**
 * The account connectors of claude.ai: how many were found, where their global
 * switch stands, and the gesture that moves it. Read by the bottom row of the
 * Connectors page and by the Claude provider's page.
 */
import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ACCOUNT_CONNECTORS_SETTING, type AccountConnectorsPolicy, type AccountConnectorsState } from '@/lib/account-connectors';
import { setSettingValue } from './api';
import { CONNECTORS_CHANGED } from './source';

export type AccountConnectors = AccountConnectorsState & { names: string[] };

type Payload = { servers?: { id: string; name?: string; source?: string }[]; account_connectors?: AccountConnectorsState };

/** `null` when the daemon has no such switch. */
export function accountConnectorsOf(payload: Payload): AccountConnectors | null {
  if (!payload.account_connectors) return null;
  const names = (payload.servers ?? [])
    .filter((server) => server.source === 'claude_ai')
    .map((server) => (server.name || server.id).replace(/^claude\.ai /, ''))
    .sort((a, b) => a.localeCompare(b));
  return { ...payload.account_connectors, names };
}

export function useAccountConnectors(): {
  account: AccountConnectors | null;
  busy: boolean;
  change: (policy: AccountConnectorsPolicy) => Promise<boolean>;
} {
  const [account, setAccount] = useState<AccountConnectors | null>(null);
  const [busy, setBusy] = useState(false);
  const [changes, setChanges] = useState(0);

  useEffect(() => {
    const changed = (): void => setChanges((n) => n + 1);
    window.addEventListener(CONNECTORS_CHANGED, changed);
    return () => window.removeEventListener(CONNECTORS_CHANGED, changed);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/ui/mcp', { cache: 'no-store' })
      .then(async (response) => (response.ok ? await response.json() as Payload : null))
      .then((payload) => { if (!cancelled && payload) setAccount(accountConnectorsOf(payload)); })
      // Unreachable: what was read stays, the page's own notices say the rest.
      .catch(() => {});
    return () => { cancelled = true; };
  }, [changes]);

  const change = useCallback(async (policy: AccountConnectorsPolicy): Promise<boolean> => {
    setBusy(true);
    try {
      await setSettingValue(ACCOUNT_CONNECTORS_SETTING, policy);
      setAccount((current) => (current ? { ...current, policy } : current));
      window.dispatchEvent(new CustomEvent(CONNECTORS_CHANGED));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  return { account, busy, change };
}
