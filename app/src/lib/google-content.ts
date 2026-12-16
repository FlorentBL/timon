/**
 * Google content in a conversation: the mark the daemon stores on a tool
 * result read from Gmail, Calendar or Drive, and whether it may still be shown.
 *
 * Copy of `orchestrator/src/google-content.ts` (the app cannot import the
 * daemon). Every `tool_result` answering a tool of a Google MCP server carries
 * `timon_google: { source: 'google', account, service, expires_at }`; the
 * purge (disconnect, or the 30-day retention of the Workspace AI Tools
 * Addendum) replaces its content with `GOOGLE_CONTENT_EXPIRED` and stamps
 * `erased_at` on the mark.
 *
 * The thread never shows content past its date, even one the daemon has not
 * erased yet (the retention runs daily) or one an open chat read before the
 * account was disconnected: what is on screen is decided from the mark, the
 * clock and the accounts still connected, never from what the client kept.
 */

export const GOOGLE_CONTENT_FIELD = 'timon_google';
/** The daemon's text in place of an erased result. The thread shows its own translation instead. */
export const GOOGLE_CONTENT_EXPIRED = 'Google content expired (30-day rule)';

export type GoogleContentService = 'gmail' | 'calendar' | 'drive';
export type GoogleErasedReason = 'retention' | 'disconnected';

export type GoogleContentMark = {
  source: 'google';
  /** The account's opaque id (16 hex), or its 8-hex prefix when the daemon could not resolve it. */
  account: string;
  service: GoogleContentService | null;
  /** When the retention erases it, Unix ms. */
  expires_at: number;
  erased_at?: number;
  erased_reason?: GoogleErasedReason;
};

const SERVICES: readonly GoogleContentService[] = ['gmail', 'calendar', 'drive'];
const ACCOUNT = /^[0-9a-f]{8}(?:[0-9a-f]{8})?$/;

/** The mark of a stored `tool_result` block, validated; null when the block is not Google's. */
export function readGoogleContentMark(value: unknown): GoogleContentMark | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.source !== 'google' || typeof v.expires_at !== 'number' || !Number.isFinite(v.expires_at)) return null;
  // An erase that found a result without a mark may record an empty account.
  const account = typeof v.account === 'string' && (v.account === '' || ACCOUNT.test(v.account)) ? v.account : null;
  if (account === null) return null;
  const mark: GoogleContentMark = {
    source: 'google',
    account,
    service: SERVICES.includes(v.service as GoogleContentService) ? v.service as GoogleContentService : null,
    expires_at: v.expires_at,
  };
  if (typeof v.erased_at === 'number' && Number.isFinite(v.erased_at)) {
    mark.erased_at = v.erased_at;
    mark.erased_reason = v.erased_reason === 'disconnected' ? 'disconnected' : 'retention';
  }
  return mark;
}

/** An account as `GET /api/ui/google/accounts` lists it, reduced to what the thread names. */
export type GoogleAccountName = { id: string; email: string };

/** The connected account a mark points at; a mark may hold the id's first 8 hex only. */
export function accountOfMark(mark: GoogleContentMark, accounts: readonly GoogleAccountName[]): GoogleAccountName | null {
  if (!mark.account) return null;
  return accounts.find((a) => a.id === mark.account || (mark.account.length === 8 && a.id.startsWith(mark.account))) ?? null;
}

export type GoogleContentState =
  | { kind: 'live'; expiresAt: number }
  /** `at`: when it was erased or reached its date; null when the account went and the daemon has not said when. */
  | { kind: 'expired'; reason: GoogleErasedReason; at: number | null };

/**
 * Whether a marked result may be shown now. `accounts` is the list of
 * connected accounts when it could be read, null otherwise (no permission,
 * daemon unreachable): an unknown list never hides anything, a known list
 * without the mark's account means it was disconnected.
 */
export function googleContentState(
  mark: GoogleContentMark,
  now: number,
  accounts: readonly GoogleAccountName[] | null = null,
): GoogleContentState {
  if (mark.erased_at !== undefined) return { kind: 'expired', reason: mark.erased_reason ?? 'retention', at: mark.erased_at };
  if (now >= mark.expires_at) return { kind: 'expired', reason: 'retention', at: mark.expires_at };
  if (accounts && !accountOfMark(mark, accounts)) return { kind: 'expired', reason: 'disconnected', at: null };
  return { kind: 'live', expiresAt: mark.expires_at };
}

/** Whether a stored result's content must not even be kept in the thread's state. */
export function googleContentGone(mark: GoogleContentMark | null | undefined, now: number): boolean {
  return !!mark && googleContentState(mark, now).kind === 'expired';
}

/**
 * Whether a thread holds Google content not erased yet. Such a conversation
 * stays out of the cache of recent ones: coming back to it reads it again
 * from the daemon, where a disconnect or the retention has erased it.
 */
export function holdsGoogleContent(messages: readonly { tools?: readonly { google?: GoogleContentMark }[] }[]): boolean {
  return messages.some((m) => m.tools?.some((t) => t.google !== undefined && t.google.erased_at === undefined) ?? false);
}

/** The accounts of a `GET /api/ui/google/accounts` answer, or null when it is not one. */
export function parseGoogleAccountNames(raw: unknown): GoogleAccountName[] | null {
  const list = (raw as { accounts?: unknown } | null)?.accounts;
  if (!Array.isArray(list)) return null;
  return list.flatMap((a) => {
    const v = a as Record<string, unknown> | null;
    return v && typeof v.id === 'string' && typeof v.email === 'string' ? [{ id: v.id, email: v.email }] : [];
  });
}
