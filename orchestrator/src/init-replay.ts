/**
 * Boot replay of the newest `system:init` event into the MCP discovery cache
 * (`refreshToolsCacheFromInit`), so a plain restart lists the account
 * connectors before the next Claude spawn.
 *
 * Why not one query at boot, as before: no index of `events` serves the
 * filter, so finding the newest init reads back from the last event until it
 * meets one. A home with no recent init (its missions run on other backends)
 * had the whole table read before the daemon listened: 8 s on a 5 GB home,
 * 35 s on a cold disk. So the search now runs once the API listens, in slices,
 * by ranges of the primary key (the answer is the same: the highest id that
 * matches), and the range already read is remembered: later boots read only
 * the events written since.
 */
import { db } from './db.js';
import { refreshToolsCacheFromInit } from './mcp.js';
import { runInSlices } from './sliced-work.js';

// A scoped read-only mission's init lists only the server Timon wrote for it
// (`scopedReadOnlyLaunch`): it says nothing about the user's own servers.
const INIT = `e.type = 'system' AND e.payload LIKE '%"subtype":"init"%'
  AND NOT (CASE WHEN COALESCE(m.source_channel, '') LIKE 'plugin:%' AND COALESCE(json_valid(m.source_meta), 0)
    THEN COALESCE(json_type(m.source_meta, '$.timon_read_only') = 'object', 0) ELSE 0 END)`;
const FROM = `FROM events e LEFT JOIN missions m ON m.id = e.mission_id`;
const newestInitStmt = db.prepare(
  `SELECT e.id, e.payload ${FROM} WHERE e.id > ? AND e.id <= ? AND ${INIT} ORDER BY e.id DESC LIMIT 1`,
);
const initByIdStmt = db.prepare(`SELECT e.payload ${FROM} WHERE e.id = ? AND ${INIT}`);
const maxEventIdStmt = db.prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM events`);
// The small integer state the search index already keeps; these keys are this module's.
const getStateStmt = db.prepare(`SELECT v FROM mission_search_state WHERE k = ?`);
const setStateStmt = db.prepare(
  `INSERT INTO mission_search_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
);
/** Every event id up to this one has been searched. */
const UPTO_KEY = 'init_replay_upto';
/** The newest init among them, 0 when there was none. */
const FOUND_KEY = 'init_replay_event';
/** Ids read per step: a few milliseconds even on large rows and a cold disk. */
const CHUNK = 256;

type InitRow = { id: number; payload: string };
const state = (k: string): number => (getStateStmt.get(k) as { v: number } | undefined)?.v ?? 0;

/** The newest init with an id in (lo, hi], read from the top, CHUNK ids per step. */
function* newestInitIn(lo: number, hi: number): Generator<void, InitRow | null> {
  for (let top = hi; top > lo; top -= CHUNK) {
    const row = newestInitStmt.get(Math.max(lo, top - CHUNK), top) as InitRow | undefined;
    if (row) return row;
    yield;
  }
  return null;
}

/**
 * The newest init payload (parsed; null when there is none or it does not
 * parse) and the last event id searched. Records what it read, once done.
 */
export function* latestInitSteps(): Generator<void, { payload: unknown; upto: number }> {
  const max = (maxEventIdStmt.get() as { id: number }).id;
  const upto = Math.min(state(UPTO_KEY), max);
  const found = state(FOUND_KEY);
  let row = yield* newestInitIn(upto, max);
  if (!row && found > 0) {
    const kept = initByIdStmt.get(found) as { payload: string } | undefined;
    // Gone since (retention, archive): an older one may still be there.
    row = kept ? { id: found, payload: kept.payload } : yield* newestInitIn(0, found);
  }
  setStateStmt.run(UPTO_KEY, max);
  setStateStmt.run(FOUND_KEY, row?.id ?? 0);
  let payload: unknown = null;
  if (row) { try { payload = JSON.parse(row.payload); } catch { /* as before: nothing to replay */ } }
  return { payload, upto: max };
}

/** Whether an init was written after `id`: the live path has fed that newer one already. */
function initAfter(id: number): boolean {
  return newestInitStmt.get(id, Number.MAX_SAFE_INTEGER) !== undefined;
}

/** Finds the newest init in slices and replays it, unless a newer one came in meanwhile. Never throws. */
export async function replayLatestInit(stopped: () => boolean = () => false): Promise<void> {
  try {
    const found = await runInSlices(latestInitSteps(), { stopped });
    if (!found?.payload || stopped() || initAfter(found.upto)) return;
    refreshToolsCacheFromInit(found.payload);
  } catch (err) {
    console.warn('[timon] init backfill failed:', (err as Error).message);
  }
}
