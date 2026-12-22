/**
 * Google user data in a mission's history: how it is recognised, marked,
 * and found again to be erased (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §6, as
 * amended on 04/12/2026: only the content of Google's tool results is erased,
 * the rest of the conversation stays).
 *
 * Google Workspace AI Tools Addendum: data an agent got from Gmail, Calendar or
 * Drive is kept 30 days at most, and goes when the account is disconnected.
 *
 *  - Recognised by the tool's NAME: the CLI calls a tool of an MCP server
 *    `mcp__<key>__<tool>`, and the connector's servers are keyed
 *    `google-<service>-<16 hex of the account id>`, or its first 8 for a server
 *    declared before the id was widened (codex turns `-` into
 *    `_`). The name survives the server's deletion, so a result is still
 *    attributable after a disconnect.
 *  - Marked when the event is stored: every `tool_result` block answering such
 *    a call carries `timon_google: { source: 'google', account, service,
 *    expires_at }`, which the chat reads to show the block's origin and
 *    deadline. Erasing replaces the content with `GOOGLE_CONTENT_EXPIRED` and
 *    stamps `erased_at` on the mark.
 *  - The touch ledger (`google_touches`) says which missions and plugins read
 *    an account, and when last: the disconnect and the daily retention start
 *    from it instead of reading every event of every mission. Metadata only.
 *
 * The core names no account store: the connector module registers how an
 * prefix (8 or 16 hex) resolves to an account id (`registerGoogleAccountResolver`);
 * without it the prefix itself is recorded, which the purge still matches.
 * It also registers which accounts are connected (`registerGoogleAccountList`),
 * which the retention sweep reads; the sweep itself runs in the core, the
 * connector switched off or not.
 */
import { db } from './db.js';

export const GOOGLE_CONTENT_FIELD = 'timon_google';
/** What an erased result reads, in the database, the traces and the agent's archive. */
export const GOOGLE_CONTENT_EXPIRED = 'Google content expired (30-day rule)';
/** The Addendum's ceiling: a setting may shorten it, never lengthen it. */
export const GOOGLE_RETENTION_MAX_DAYS = 30;
const DAY = 86_400_000;

export type GoogleContentService = 'gmail' | 'calendar' | 'drive';
export type GoogleErasedReason = 'retention' | 'disconnected';

/** The mark of a Google tool result, as stored on its `tool_result` block. */
export type GoogleContentMark = {
  source: 'google';
  /** The account's opaque id (16 hex), or its 8-hex prefix when it could not be resolved. */
  account: string;
  service: GoogleContentService | null;
  /** When the content is erased by the retention, in Unix ms. */
  expires_at: number;
  erased_at?: number;
  erased_reason?: GoogleErasedReason;
};

/** Days Google content is kept: `TIMON_GOOGLE_RETENTION_DAYS` within [1, 30], 30 by default. */
export function googleRetentionDays(): number {
  const raw = Number.parseInt(process.env.TIMON_GOOGLE_RETENTION_DAYS ?? '', 10);
  if (!Number.isFinite(raw) || raw <= 0) return GOOGLE_RETENTION_MAX_DAYS;
  return Math.min(raw, GOOGLE_RETENTION_MAX_DAYS);
}

export function googleRetentionMs(): number {
  return googleRetentionDays() * DAY;
}

/** The mark to put on content read from an account at `at`. */
export function googleContentMark(account: string, at: number = Date.now(), service: GoogleContentService | null = null): GoogleContentMark {
  return { source: 'google', account, service, expires_at: at + googleRetentionMs() };
}

const TOOL_NAME = /(?:^|__)google[-_](gmail|calendar|drive)[-_]([0-9a-f]{16}|[0-9a-f]{8})(?:__|$)/;

/** The service and account prefix a tool name points at, or null when it is not a Google server's. */
export function googleToolOf(name: unknown): { service: GoogleContentService; prefix: string } | null {
  if (typeof name !== 'string') return null;
  const m = TOOL_NAME.exec(name);
  return m ? { service: m[1] as GoogleContentService, prefix: m[2] as string } : null;
}

/** Whether a stored mark belongs to `account` (a full id; a mark may hold its prefix only). */
export function markMatchesAccount(mark: GoogleContentMark, account: string): boolean {
  return mark.account === account || (mark.account.length === 8 && account.startsWith(mark.account));
}

export function isGoogleContentMark(value: unknown): value is GoogleContentMark {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return v.source === 'google' && typeof v.account === 'string' && typeof v.expires_at === 'number';
}

type AccountResolver = (prefix: string) => string | null;
let resolver: AccountResolver | null = null;

/** The connector says how a prefix resolves to an account; the returned function takes it back. */
export function registerGoogleAccountResolver(next: AccountResolver): () => void {
  resolver = next;
  return () => { if (resolver === next) resolver = null; };
}

type AccountList = () => string[];
let accountList: AccountList | null = null;

/** The connector says which accounts are connected; the returned function takes it back. */
export function registerGoogleAccountList(next: AccountList): () => void {
  accountList = next;
  return () => { if (accountList === next) accountList = null; };
}

/**
 * The connected accounts' ids, or null when nobody can tell (the connector is
 * off): a caller then keeps what it would only drop for a gone account.
 */
export function connectedGoogleAccounts(): string[] | null {
  if (!accountList) return null;
  try {
    return accountList();
  } catch {
    return null;
  }
}

function resolveAccount(prefix: string): string {
  try {
    return resolver?.(prefix) ?? prefix;
  } catch {
    return prefix;
  }
}

/* ── Touch ledger ──────────────────────────────────────────────────────── */

export type GoogleTouchHolder = { kind: 'mission'; id: string } | { kind: 'plugin'; id: string };

export type GoogleTouchRow = {
  account: string;
  holder: string;
  mission_id: string | null;
  plugin_id: string | null;
  first_touch_at: number;
  last_touch_at: number;
  purge_pending: number;
};

const touchStmt = db.prepare(
  `INSERT INTO google_touches (account, holder, mission_id, plugin_id, first_touch_at, last_touch_at)
   VALUES (?, ?, ?, ?, ?, ?)
   ON CONFLICT(account, holder) DO UPDATE SET last_touch_at = MAX(last_touch_at, excluded.last_touch_at)`,
);

/** Records that a mission or a plugin read `account` at `at`. Never throws: a missed row only delays a purge the marks still carry. */
export function noteGoogleTouch(account: string, holder: GoogleTouchHolder, at: number = Date.now()): void {
  try {
    touchStmt.run(
      account, `${holder.kind}:${holder.id}`,
      holder.kind === 'mission' ? holder.id : null, holder.kind === 'plugin' ? holder.id : null, at, at,
    );
  } catch (err) {
    console.warn(`[google-content] touch not recorded: ${(err as Error).message}`);
  }
}

/** Every ledger row, or those of one account (a full id; rows keyed by its prefix included). */
export function googleTouches(account?: string): GoogleTouchRow[] {
  const rows = db.prepare(`SELECT * FROM google_touches ORDER BY first_touch_at`).all() as GoogleTouchRow[];
  if (!account) return rows;
  return rows.filter((r) => r.account === account || (r.account.length === 8 && account.startsWith(r.account)));
}

export function setGoogleTouchPurgePending(account: string, holder: string, pending: boolean): void {
  db.prepare(`UPDATE google_touches SET purge_pending = ? WHERE account = ? AND holder = ?`).run(pending ? 1 : 0, account, holder);
}

export function deleteGoogleTouch(account: string, holder: string): void {
  db.prepare(`DELETE FROM google_touches WHERE account = ? AND holder = ?`).run(account, holder);
}

/* ── Marking the stored events ─────────────────────────────────────────── */

type Block = Record<string, unknown>;

function contentBlocks(payload: unknown): Block[] {
  const content = (payload as { message?: { content?: unknown } } | null)?.message?.content;
  return Array.isArray(content) ? content.filter((b): b is Block => !!b && typeof b === 'object') : [];
}

/** Calls to Google tools a mission made and whose result has not come back yet. */
const pendingCalls = new Map<string, Map<string, { service: GoogleContentService; prefix: string }>>();
const PENDING_PER_MISSION = 256;

/** Reads the `tool_use` blocks of an `assistant` event: the calls to Google's tools are remembered for their result. */
export function noteGoogleToolUses(missionId: string, payload: unknown): void {
  for (const block of contentBlocks(payload)) {
    if (block.type !== 'tool_use' || typeof block.id !== 'string') continue;
    const tool = googleToolOf(block.name);
    if (!tool) continue;
    let calls = pendingCalls.get(missionId);
    if (!calls) { calls = new Map(); pendingCalls.set(missionId, calls); }
    calls.set(block.id, tool);
    // A call whose result never came (a killed turn) must not pile up forever.
    if (calls.size > PENDING_PER_MISSION) calls.delete(calls.keys().next().value as string);
  }
}

/** The tool a result answers when the daemon restarted between the call and its result: its trace span is named after it. */
function callFromTrace(missionId: string, toolUseId: string): { service: GoogleContentService; prefix: string } | null {
  try {
    const row = db.prepare(`SELECT name FROM trace_spans WHERE id = ? AND mission_id = ?`).get(toolUseId, missionId) as { name: string } | undefined;
    return row ? googleToolOf(row.name) : null;
  } catch {
    return null;
  }
}

/**
 * Marks the `tool_result` blocks of a `user` event that answer a Google tool,
 * and records the touch. Returns the payload to store: the same object when
 * nothing is Google's, a copy otherwise.
 */
export function markGoogleToolResults(missionId: string, payload: unknown, now: number = Date.now()): unknown {
  const blocks = contentBlocks(payload);
  if (!blocks.some((b) => b.type === 'tool_result')) return payload;
  const calls = pendingCalls.get(missionId);
  let changed = false;
  const content = blocks.map((block) => {
    if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') return block;
    const call = calls?.get(block.tool_use_id) ?? callFromTrace(missionId, block.tool_use_id);
    if (!call) return block;
    calls?.delete(block.tool_use_id);
    const account = resolveAccount(call.prefix);
    noteGoogleTouch(account, { kind: 'mission', id: missionId }, now);
    changed = true;
    return { ...block, [GOOGLE_CONTENT_FIELD]: googleContentMark(account, now, call.service) };
  });
  if (calls && calls.size === 0) pendingCalls.delete(missionId);
  if (!changed) return payload;
  const p = payload as { message: Record<string, unknown> } & Record<string, unknown>;
  return { ...p, message: { ...p.message, content } };
}

/* ── Erasing ───────────────────────────────────────────────────────────── */

export type GoogleEraseFilter = {
  /** Erase only this account's content (a full id). */
  account?: string;
  /** Erase only content whose mark expired by then (the retention). */
  expiredBy?: number;
  /**
   * Erase only content of calls these ids name. Used for a result stored
   * without a mark (written before marking shipped, or while a restart lost
   * its call): the purge finds its call among the `tool_use` blocks.
   */
  unmarkedToolUseIds?: ReadonlyMap<string, { prefix: string; at: number }>;
  reason: GoogleErasedReason;
  now: number;
};

function unmarkedMatches(filter: GoogleEraseFilter, call: { prefix: string; at: number }): boolean {
  if (filter.account && !filter.account.startsWith(call.prefix)) return false;
  if (filter.expiredBy !== undefined && call.at + googleRetentionMs() > filter.expiredBy) return false;
  return true;
}

/** Whether a block's content goes under this filter. */
function blockDue(block: Block, filter: GoogleEraseFilter): boolean {
  if (block.type !== 'tool_result') return false;
  const mark = block[GOOGLE_CONTENT_FIELD];
  if (isGoogleContentMark(mark)) {
    if (mark.erased_at !== undefined) return false;
    if (filter.account && !markMatchesAccount(mark, filter.account)) return false;
    if (filter.expiredBy !== undefined && mark.expires_at > filter.expiredBy) return false;
    return true;
  }
  const call = typeof block.tool_use_id === 'string' ? filter.unmarkedToolUseIds?.get(block.tool_use_id) : undefined;
  return !!call && unmarkedMatches(filter, call);
}

function erasedContent(original: unknown): unknown {
  return typeof original === 'string' || original === undefined || original === null
    ? GOOGLE_CONTENT_EXPIRED
    : [{ type: 'text', text: GOOGLE_CONTENT_EXPIRED }];
}

/**
 * Erases, in one stored event payload, the content of the Google results the
 * filter names. Returns the new payload and the ids of the calls erased, or
 * null when nothing in it is due. The mark stays, stamped: the chat shows the
 * block as expired instead of losing it.
 */
export function eraseGoogleResultsIn(payload: unknown, filter: GoogleEraseFilter): { payload: unknown; toolUseIds: string[] } | null {
  const blocks = contentBlocks(payload);
  if (!blocks.some((b) => blockDue(b, filter))) return null;
  const toolUseIds: string[] = [];
  const content = blocks.map((block) => {
    if (!blockDue(block, filter)) return block;
    if (typeof block.tool_use_id === 'string') toolUseIds.push(block.tool_use_id);
    const previous = block[GOOGLE_CONTENT_FIELD];
    const prefix = typeof block.tool_use_id === 'string' ? filter.unmarkedToolUseIds?.get(block.tool_use_id)?.prefix : undefined;
    const mark: GoogleContentMark = isGoogleContentMark(previous)
      ? { ...previous }
      : { source: 'google', account: filter.account ?? prefix ?? '', service: null, expires_at: filter.now };
    mark.erased_at = filter.now;
    mark.erased_reason = filter.reason;
    return { ...block, content: erasedContent(block.content), [GOOGLE_CONTENT_FIELD]: mark };
  });
  const p = payload as { message: Record<string, unknown> } & Record<string, unknown>;
  const next: Record<string, unknown> = { ...p, message: { ...p.message, content } };
  // claude's stream-json repeats a tool's raw result beside the block.
  for (const key of ['tool_use_result', 'toolUseResult']) {
    if (key in next) next[key] = GOOGLE_CONTENT_EXPIRED;
  }
  return { payload: next, toolUseIds };
}

/**
 * The calls to Google tools in a stored `assistant` payload, by tool_use id:
 * what lets the purge find results stored without a mark.
 */
export function googleCallsIn(payload: unknown, at: number): Map<string, { prefix: string; at: number }> {
  const out = new Map<string, { prefix: string; at: number }>();
  for (const block of contentBlocks(payload)) {
    if (block.type !== 'tool_use' || typeof block.id !== 'string') continue;
    const tool = googleToolOf(block.name);
    if (tool) out.set(block.id, { prefix: tool.prefix, at });
  }
  return out;
}

/** Tests: forget the calls waiting for their result. */
export function resetGoogleContentForTests(): void {
  pendingCalls.clear();
  resolver = null;
  accountList = null;
}
