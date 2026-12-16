'use client';

/**
 * The Google connector's calls, through the app's proxy (`/api/ui/google/...`,
 * session cookie only), and the hook the page and the Connectors row read the
 * accounts from. A consent ends in another tab or in the system browser: the
 * callback page broadcasts on `timon-mcp-oauth` when it can, and a light poll
 * catches the rest.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiErrorMessage } from '@/lib/api-error';
import type {
  AgentEntry, GoogleAccount, GoogleAccountsAnswer, GoogleLevels, GooglePluginConsent, GooglePluginGrant,
} from './model';
import { GOOGLE_CONNECTOR_ROUTE } from './model';

/** A refusal worded for the person: the daemon's code translated, or its sentence. */
export class GoogleCallError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | null) {
    super(message);
    this.name = 'GoogleCallError';
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, cache: 'no-store' };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const r = await fetch(path, init);
  const json: unknown = await r.json().catch(() => null);
  if (!r.ok) {
    const code = json && typeof json === 'object' && typeof (json as { code?: unknown }).code === 'string'
      ? (json as { code: string }).code : null;
    throw new GoogleCallError(apiErrorMessage(json, { status: r.status }).slice(0, 200), r.status, code);
  }
  return json as T;
}

const ACCOUNTS = '/api/ui/google/accounts';

function accountPath(id: string): string {
  return `${ACCOUNTS}/${encodeURIComponent(id)}`;
}

/** A consent to open at Google, or `null` when the levels were already granted and applied. */
export type ConsentStart = { authorize_url: string | null; remote?: boolean; account?: GoogleAccount };

export const googleApi = {
  accounts: () => call<GoogleAccountsAnswer>('GET', ACCOUNTS),
  /** Every service at its highest level: the account keeps what the person leaves ticked at Google. */
  connect: () => call<ConsentStart>('POST', ACCOUNTS, { return_path: GOOGLE_CONNECTOR_ROUTE }),
  /** Without `levels`: the account's current ones, i.e. a reconnect. */
  setLevels: (id: string, levels?: GoogleLevels) => call<ConsentStart>('POST', `${accountPath(id)}/scopes`,
    levels ? { levels, return_path: GOOGLE_CONNECTOR_ROUTE } : { return_path: GOOGLE_CONNECTOR_ROUTE }),
  disconnect: (id: string) => call<{ revocation?: { ok: boolean; retrying?: boolean } }>('DELETE', accountPath(id)),
  plugins: (id: string) => call<{ plugins: GooglePluginGrant[] }>('GET', `${accountPath(id)}/plugins`),
  withdraw: (id: string, plugin: string) => call<{ ok: true }>('DELETE', `${accountPath(id)}/plugins/${encodeURIComponent(plugin)}`),
  consent: (id: string) => call<GooglePluginConsent>('GET', `/api/ui/google/consents/${encodeURIComponent(id)}`),
  /** `authorize_url: null`: Google had already granted these scopes, the plugin is granted at once. */
  authorize: (id: string) => call<{ authorize_url: string | null; remote?: boolean }>('POST', `/api/ui/google/consents/${encodeURIComponent(id)}`, { return_path: GOOGLE_CONNECTOR_ROUTE }),
  decline: (id: string) => call<{ ok: true }>('DELETE', `/api/ui/google/consents/${encodeURIComponent(id)}`),
  agents: async () => (await call<{ agents: AgentEntry[] }>('GET', '/api/ui/agents')).agents ?? [],
  setAgentServers: (name: string, servers: string[]) => call<unknown>('PATCH', `/api/ui/agents/${encodeURIComponent(name)}/config`, { mcp_servers: servers }),
};

/**
 * Opens Google's consent. In the desktop app the window handler sends any
 * outside address to the system browser: Google refuses to sign in inside an
 * embedded one. `noopener` makes `window.open` return null even when it worked,
 * so its result says nothing.
 */
export function openConsent(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}

export type AccountsState =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; answer: GoogleAccountsAnswer };

const POLL_MS = 10_000;

export function useGoogleAccounts(): { state: AccountsState; refresh: () => Promise<void> } {
  const [state, setState] = useState<AccountsState>({ kind: 'loading' });
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const answer = await googleApi.accounts();
      if (mounted.current) setState({ kind: 'ready', answer });
    } catch (err) {
      // A failed poll keeps what is on screen: only the first read shows the error.
      if (mounted.current) setState((prev) => (prev.kind === 'ready' ? prev : { kind: 'failed', message: (err as Error).message }));
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const timer = setInterval(() => { void refresh(); }, POLL_MS);
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('timon-mcp-oauth');
      channel.onmessage = () => { void refresh(); };
    } catch { /* no BroadcastChannel: the poll covers it */ }
    return () => { mounted.current = false; clearInterval(timer); channel?.close(); };
  }, [refresh]);

  return { state, refresh };
}
