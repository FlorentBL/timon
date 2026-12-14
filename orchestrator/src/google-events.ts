/**
 * What the connector tells the rest of the daemon about accounts: an account
 * removed (a disconnect), and the daily retention cutoff. The plugin API
 * (`ctx.google`) relays them to plugins as `google.account.changed` and
 * `google.retention.due`, so a plugin purges what it derived from an account
 * (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §6, §7). In-process and synchronous:
 * a handler that throws is logged and the others still run.
 */
export type GoogleAccountChange = 'connected' | 'scopes_changed' | 'reconnect_required' | 'removed';

/** `account` is the opaque id (16 hex), never the `sub`; `email` is for display. */
export type GoogleAccountChangedEvent = { account: string; email?: string; change: GoogleAccountChange };
/** Content read from `account` before `cutoff` (Unix ms) must be gone. */
export type GoogleRetentionDueEvent = { account: string; cutoff: number };

const changed = new Set<(ev: GoogleAccountChangedEvent) => void>();
const retention = new Set<(ev: GoogleRetentionDueEvent) => void>();

function deliver<T>(handlers: Set<(ev: T) => void>, ev: T, name: string): void {
  for (const handler of [...handlers]) {
    try {
      handler(ev);
    } catch (err) {
      console.warn(`[google-connector] a ${name} handler failed: ${(err as Error).message}`);
    }
  }
}

/** Subscribes; the returned function unsubscribes. */
export function onGoogleAccountChanged(handler: (ev: GoogleAccountChangedEvent) => void): () => void {
  changed.add(handler);
  return () => { changed.delete(handler); };
}

export function emitGoogleAccountChanged(ev: GoogleAccountChangedEvent): void {
  deliver(changed, ev, 'google.account.changed');
}

export function onGoogleRetentionDue(handler: (ev: GoogleRetentionDueEvent) => void): () => void {
  retention.add(handler);
  return () => { retention.delete(handler); };
}

export function emitGoogleRetentionDue(ev: GoogleRetentionDueEvent): void {
  deliver(retention, ev, 'google.retention.due');
}
