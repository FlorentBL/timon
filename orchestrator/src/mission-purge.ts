/**
 * Deleting a mission for good (TODO #252). Not the archive, which hides a
 * mission from one person's lists and keeps everything: this takes the
 * conversation out of the database and off the disk, with no way back.
 *
 * Every column that names a mission is listed below with what becomes of its
 * rows. What belonged to the conversation goes with it; what outlives it (a
 * task, a child mission, a learning, an audit trail) stays and only loses the
 * link. `mission-purge.test.ts` reads the schema and fails on a column that
 * names a mission without a line here, so a new table cannot be forgotten.
 */
import { lstatSync, readdirSync, realpathSync, rmdirSync, rmSync, type Stats } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { db, eventsArchiveAttached } from './db.js';
import { TIMON_HOME, agentDir } from './paths.js';
import { chatAttachmentsRoot } from './chat-attachments.js';
import { providerRunsDir } from './backends/provider-scratch.js';
import { missionTmpDir, SERIES_WORKTREES_ENTRY } from './host/isolation.js';
import { cliSessionRoots, findCliSessionFiles } from './host/cli-session-files.js';

/**
 * `delete`: the row belongs to the conversation and goes with it.
 * `detach`: the row outlives the mission; the column becomes NULL.
 * `blank`: same as `detach` for a NOT NULL column, which becomes ''.
 */
export type MissionReferenceFate = 'delete' | 'detach' | 'blank';

export type MissionReference = { table: string; column: string; fate: MissionReferenceFate; why: string };

/** In execution order: the rows that reference others go first (FK `events`, `trace_spans`, `agent_messages`). */
export const MISSION_REFERENCES: readonly MissionReference[] = [
  // The conversation and what is derived from it.
  { table: 'mission_search', column: 'mission_id', fate: 'delete', why: 'search index; its FTS follows through the mission_search_ad trigger' },
  { table: 'events', column: 'mission_id', fate: 'delete', why: 'the conversation itself' },
  { table: 'trace_spans', column: 'mission_id', fate: 'delete', why: 'the trace of its turns' },
  { table: 'mission_span_totals', column: 'mission_id', fate: 'delete', why: 'totals of its trace' },
  { table: 'mission_stats', column: 'mission_id', fate: 'delete', why: 'counters of its events' },
  { table: 'mission_prelude_fold', column: 'mission_id', fate: 'delete', why: 'display state of its history' },
  { table: 'mission_remote_resume', column: 'mission_id', fate: 'delete', why: 'how to resume it on another machine' },
  { table: 'mission_mcp_toolset', column: 'mission_id', fate: 'delete', why: 'the timon MCP tools its thread opened' },
  { table: 'mission_rewind_pending', column: 'mission_id', fate: 'delete', why: 'a rewind of its thread waiting for its next spawn' },
  { table: 'mission_project_writes', column: 'mission_id', fate: 'delete', why: 'its writes into other projects' },
  { table: 'mission_user_state', column: 'mission_id', fate: 'delete', why: 'per-account archive and pin of it' },
  { table: 'mission_shares', column: 'mission_id', fate: 'delete', why: 'the accounts it was shared with' },
  { table: 'backend_account_missions', column: 'mission_id', fate: 'delete', why: 'the account it was pinned to' },
  // Cards shown in its chat, and the notices that point at it.
  { table: 'notifications', column: 'mission_id', fate: 'delete', why: 'notices that open it' },
  { table: 'command_requests', column: 'mission_id', fate: 'delete', why: 'command cards of its chat' },
  { table: 'layout_proposals', column: 'mission_id', fate: 'delete', why: 'layout cards of its chat' },
  { table: 'secret_requests', column: 'mission_id', fate: 'delete', why: 'secret cards of its chat; the stored secret stays in the vault' },
  { table: 'ui_documents', column: 'mission_id', fate: 'delete', why: 'interface cards of its chat' },
  { table: 'approval_rules', column: 'mission_id', fate: 'delete', why: 'approvals scoped to it' },
  // Credentials issued to it: nothing may act in its name any more.
  { table: 'api_tokens', column: 'mission_id', fate: 'delete', why: 'tokens bound to it' },
  { table: 'mcp_tokens', column: 'mission_id', fate: 'delete', why: 'MCP tokens bound to it' },
  // Delegations: the messages it sent and received; deliveries go first (FK).
  { table: 'agent_request_deliveries', column: 'mission_id', fate: 'delete', why: 'requests delivered into it' },
  { table: 'agent_messages', column: 'from_mission', fate: 'delete', why: 'messages it sent (NOT NULL foreign key)' },
  { table: 'agent_messages', column: 'to_mission', fate: 'delete', why: 'messages addressed to this conversation only' },
  // Logs read per mission.
  { table: 'egress_log', column: 'mission_id', fate: 'delete', why: 'its network journal' },
  { table: 'skill_reads', column: 'mission_id', fate: 'delete', why: 'skills it read' },
  { table: 'google_touches', column: 'mission_id', fate: 'delete', why: 'its Google reads: the content they point at goes with it' },
  // What outlives it: the link goes, the row stays.
  { table: 'tasks', column: 'mission_id', fate: 'detach', why: 'the task stays on the board' },
  { table: 'tasks', column: 'creator_mission_id', fate: 'detach', why: 'tasks it created stay' },
  { table: 'missions', column: 'parent_mission_id', fate: 'detach', why: 'its children stay, as roots' },
  { table: 'missions', column: 'forked_from', fate: 'detach', why: 'its forks stay' },
  { table: 'learnings', column: 'mission_id', fate: 'detach', why: 'what agents learned stays in memory' },
  { table: 'workflow_run_nodes', column: 'mission_id', fate: 'detach', why: 'the workflow run stays' },
  { table: 'external_pr_reviews', column: 'mission_id', fate: 'detach', why: 'the review stays' },
  { table: 'external_pr_reviews', column: 'last_mission_id', fate: 'detach', why: 'the previous review stays' },
  { table: 'secret_access', column: 'mission_id', fate: 'detach', why: 'security audit trail' },
  { table: 'computer_journal', column: 'mission_id', fate: 'detach', why: 'computer-use audit trail' },
  { table: 'egress_known_hosts', column: 'first_mission_id', fate: 'blank', why: 'the project keeps knowing the host' },
  // The series and its tasks outlive the pilot: a later round's number and the
  // tasks its finishing task waits for are read from the earlier rounds.
  { table: 'series_plan_rounds', column: 'mission_id', fate: 'blank', why: 'the series keeps counting its planner rounds' },
];

/**
 * Columns whose name says "mission" but which hold no mission id. Read by the
 * schema test only; kept here so the two lists are reviewed together.
 */
export const NOT_MISSION_REFERENCES: readonly string[] = [
  'missions.mission',
  'missions.permission_mode_override',
  'tasks.permission_mode_override',
  'command_requests.mission_title',
  'layout_proposals.mission_title',
  'secret_requests.mission_title',
  'ui_documents.mission_title',
  'user_prefs.mission_title_model',
];

export type MissionPurgeCounts = Record<string, number>;

function columnExists(table: string, column: string): boolean {
  // A table created by its module on first use (egress, secret requests) may be absent.
  return (db.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name = ?`).get(table, column)) !== undefined;
}

/**
 * Deletes the mission row and applies `MISSION_REFERENCES`, in ONE
 * transaction: either everything goes or nothing does. Returns how many rows
 * each `table.column` lost or let go, or `null` when the mission does not exist.
 * The caller checks that it is not running; files are `purgeMissionFiles`.
 */
export function purgeMissionRows(missionId: string): MissionPurgeCounts | null {
  return db.transaction((): MissionPurgeCounts | null => {
    if (!db.prepare(`SELECT 1 FROM missions WHERE id = ?`).get(missionId)) return null;
    const counts: MissionPurgeCounts = {};
    for (const ref of MISSION_REFERENCES) {
      if (!columnExists(ref.table, ref.column)) continue;
      // Table and column come from the constant above, never from a request.
      const sql = ref.fate === 'delete'
        ? `DELETE FROM ${ref.table} WHERE ${ref.column} = ?`
        : `UPDATE ${ref.table} SET ${ref.column} = ${ref.fate === 'blank' ? `''` : 'NULL'} WHERE ${ref.column} = ?`;
      counts[`${ref.table}.${ref.column}`] = db.prepare(sql).run(missionId).changes;
    }
    // The cold archive holds the older events of the same conversation.
    if (eventsArchiveAttached()) {
      counts['archive.events.mission_id'] = db.prepare(`DELETE FROM archive.events WHERE mission_id = ?`).run(missionId).changes;
    }
    counts['missions.id'] = db.prepare(`DELETE FROM missions WHERE id = ?`).run(missionId).changes;
    return counts;
  })();
}

/** A mission id the purge may turn into a folder name: no separator, no `..`. */
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** The folders a mission's files live in; nothing outside the Timon home. */
export function missionFolders(missionId: string, agentName: string | null): string[] {
  if (!SAFE_SEGMENT.test(missionId)) return [];
  const folders = [
    join(chatAttachmentsRoot(), missionId), // attachments and generated media
    missionTmpDir(TIMON_HOME, missionId), // its fenced TMPDIR
  ];
  if (agentName) {
    try { folders.push(join(agentDir(agentName), 'missions', missionId)); } catch { /* not a folder name */ }
  }
  try {
    for (const plugin of readdirSync(providerRunsDir())) {
      if (SAFE_SEGMENT.test(plugin)) folders.push(join(providerRunsDir(), plugin, missionId));
    }
  } catch { /* no provider ever ran */ }
  return folders;
}

/**
 * Removes the mission's folders, after the rows are gone: a folder left
 * behind is an orphan the attachments reaper takes later, a row left behind
 * would be a broken conversation. Returns the folders that could not go.
 */
export function purgeMissionFiles(missionId: string, agentName: string | null): string[] {
  const failed: string[] = [];
  for (const dir of missionFolders(missionId, agentName)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      console.warn(`[mission-purge] could not remove a folder of ${missionId}: ${(err as Error).message}`);
      failed.push(dir);
    }
  }
  // The folder a pilot's fence was given goes only when empty: a checkout in it may hold
  // uncommitted work, and git still lists it. The cleanup after landing removes that checkout.
  if (SAFE_SEGMENT.test(missionId)) {
    try { rmdirSync(join(TIMON_HOME, SERIES_WORKTREES_ENTRY, missionId)); } catch { /* absent, or a checkout still in it */ }
  }
  return failed;
}

/**
 * Every CLI session the mission ran on: the one it holds now, and those its
 * `init` events named (a rewind, a backend switch or an id its CLI renewed
 * leave earlier ones behind). Read BEFORE `purgeMissionRows`, which takes the
 * events.
 */
export function missionSessionIds(missionId: string): string[] {
  const ids = new Set<string>();
  const row = db.prepare(`SELECT session_id FROM missions WHERE id = ?`).get(missionId) as { session_id: string | null } | undefined;
  if (row?.session_id) ids.add(row.session_id);
  const tables = eventsArchiveAttached() ? ['events', 'archive.events'] : ['events'];
  for (const table of tables) {
    const rows = db.prepare(
      `SELECT DISTINCT json_extract(payload, '$.session_id') AS sid FROM ${table}
        WHERE mission_id = ? AND type = 'system' AND json_extract(payload, '$.subtype') = 'init'`,
    ).all(missionId) as { sid: unknown }[];
    for (const { sid } of rows) if (typeof sid === 'string' && sid) ids.add(sid);
  }
  return [...ids];
}

function realOrNull(path: string): string | null {
  try { return realpathSync(path); } catch { return null; }
}

/**
 * May the purge delete `path` as a file of session `sessionId`? Only what
 * belongs to that one session, inside a CLI's own store:
 *  - its name holds the session id, and a folder is named exactly after it
 *    (Claude Code's `<id>/` of sub-agents): a folder that merely contains the
 *    id in a longer name could hold other sessions;
 *  - it is not a link (deleting a link's target would reach out of the store);
 *  - its real parent is inside one of `roots`, the root itself excluded, so a
 *    store folder is never deleted whole and a path through a link or a `..`
 *    is refused.
 */
export function sessionFileDeletable(path: string, sessionId: string, roots: readonly string[]): boolean {
  const name = basename(path);
  if (!name.includes(sessionId)) return false;
  let stat: Stats;
  try { stat = lstatSync(path); } catch { return false; }
  if (stat.isSymbolicLink()) return false;
  if (stat.isDirectory() && name !== sessionId) return false;
  const parent = realOrNull(dirname(path));
  if (!parent) return false;
  return roots.some((root) => {
    const real = realOrNull(root);
    if (!real) return false;
    const rel = relative(real, parent);
    return !rel.startsWith('..') && !isAbsolute(rel);
  });
}

export type SessionPurgeResult = {
  /** Files and folders deleted. */
  removed: number;
  /** Sessions kept because another mission still runs on them. */
  shared: number;
  /** Paths that could not go (refused by `sessionFileDeletable`, or a failed delete). */
  left: number;
};

/**
 * Deletes the transcripts the CLIs kept of `sessionIds`, outside the Timon
 * home. AFTER `purgeMissionRows`: a session another mission still holds (a
 * wake that resumed it) is that mission's history too, and is kept. The files
 * are found by session id in the folders the providers declared
 * (`cli-session-files.ts`), never by a pattern over a store.
 */
export function purgeMissionSessions(
  sessionIds: readonly string[],
  roots: readonly string[] = cliSessionRoots(TIMON_HOME),
): SessionPurgeResult {
  const result: SessionPurgeResult = { removed: 0, shared: 0, left: 0 };
  const stillHeld = db.prepare(`SELECT 1 FROM missions WHERE session_id = ? LIMIT 1`);
  for (const sessionId of sessionIds) {
    if (stillHeld.get(sessionId)) { result.shared++; continue; }
    for (const path of findCliSessionFiles(sessionId, roots)) {
      if (!sessionFileDeletable(path, sessionId, roots)) { result.left++; continue; }
      try {
        rmSync(path, { recursive: true, force: true });
        result.removed++;
      } catch (err) {
        console.warn(`[mission-purge] a CLI session file could not be removed: ${(err as Error).message}`);
        result.left++;
      }
    }
  }
  return result;
}
