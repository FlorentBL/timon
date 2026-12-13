/**
 * The long-lived connections a person (or a mission) holds open on this
 * daemon: an event stream, a web terminal, the Chrome extension's streams.
 *
 * A credential is checked when such a connection OPENS. Everything that ends
 * an access later — an account disabled, a session or a token revoked, a role
 * that loses a right, a licence that stops serving secondary accounts — stops
 * the next request, but not a stream or a shell already open: they would keep
 * delivering what the account may no longer see. So each one registers here
 * with a way to re-check itself and a way to close, and is closed:
 *  - at once when its account's access is revoked (`closeUserConnections`,
 *    called by `revokeUserAccess`);
 *  - at the next sweep otherwise (`sweepLiveConnections`), run every
 *    `LIVE_CONNECTION_SWEEP_MS` by the users module and right after a change
 *    that can narrow an access (roles, licence, account status).
 *
 * A pure registry: it knows nothing of sessions or tokens, so `db.ts` and the
 * permission source can import it. Paired devices keep their own registry
 * (`device-connections.ts`), which revokes a device rather than an account.
 */

/** Upper bound between a change that ends an access and the end of an open connection. */
export const LIVE_CONNECTION_SWEEP_MS = 15_000;

export type LiveConnectionKind = 'events' | 'terminal' | 'extension';

export type LiveConnection = {
  kind: LiveConnectionKind;
  /** The account behind the connection, `null` for the operator or an anonymous first-run caller. */
  userId: string | null;
  /** Re-checks the connection's credential and rights now; `false` (or a throw) closes it. */
  stillAllowed: () => boolean;
  close: () => void;
};

const live = new Set<LiveConnection>();

/** Registers an open connection; returns what forgets it once it ends on its own. */
export function trackLiveConnection(connection: LiveConnection): () => void {
  const entry = { ...connection };
  live.add(entry);
  return () => { live.delete(entry); };
}

function closeEntry(entry: LiveConnection): void {
  live.delete(entry);
  try {
    entry.close();
  } catch {
    // A connection already half gone: nothing left to close.
  }
}

/** Closes every open connection of one account, whatever its credential. */
export function closeUserConnections(userId: string): number {
  let closed = 0;
  for (const entry of [...live]) {
    if (entry.userId !== userId) continue;
    closeEntry(entry);
    closed++;
  }
  if (closed > 0) console.log(`[access] ${closed} open connection(s) of account ${userId.slice(0, 8)} closed`);
  return closed;
}

/**
 * Re-checks every open connection and closes those that may no longer stay
 * open. A check that throws closes its connection: a failure never keeps an
 * access alive.
 */
export function sweepLiveConnections(): number {
  let closed = 0;
  for (const entry of [...live]) {
    let allowed = false;
    try {
      allowed = entry.stillAllowed();
    } catch {
      allowed = false;
    }
    if (allowed) continue;
    closeEntry(entry);
    closed++;
  }
  if (closed > 0) console.log(`[access] ${closed} open connection(s) closed: their access ended`);
  return closed;
}

let pending: ReturnType<typeof setImmediate> | null = null;

/**
 * A sweep on the next turn of the event loop: several changes made by one
 * gesture (a role edited, then its cache dropped) cost one sweep.
 */
export function requestLiveConnectionSweep(): void {
  if (pending) return;
  pending = setImmediate(() => {
    pending = null;
    sweepLiveConnections();
  });
  pending.unref?.();
}

/** Open connections, of one account or of all, for the tests and the diagnostics. */
export function liveConnectionCount(userId?: string | null): number {
  if (userId === undefined) return live.size;
  let n = 0;
  for (const entry of live) if (entry.userId === userId) n++;
  return n;
}
