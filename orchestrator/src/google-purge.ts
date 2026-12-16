/**
 * Erasing what a mission got from Google (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md
 * §6 as amended on 04/12/2026), for a disconnect and for the 30-day retention.
 *
 * In the daemon, the CONTENT of each Google tool result is erased, not the
 * conversation: the `tool_result` block keeps its place and its mark, its
 * content becomes `GOOGLE_CONTENT_EXPIRED` — in `events` and the cold
 * archive, in the trace span of the call, and in the agent's `log.jsonl`
 * archive. The history search indexes no tool result, so it holds none.
 *
 * What was derived from the whole conversation cannot be told apart from the
 * content it read, so once a mission had Google content erased:
 *  - its summary goes when it was written after the first Google result, and
 *    the raw facts (`learnings`) captured from it after that moment;
 *  - its own memory folder (`agents/<agent>/missions/<id>`), its temporary
 *    folder and its provider scratch (a per-mission session store, e.g. a
 *    CODEX_HOME) are removed;
 *  - the CLI's session files are DELETED, not rewritten: each CLI has its own
 *    format, changing with its versions and holding the same content twice
 *    (claude's `toolUseResult`, its sub-agents' files), and a rewrite that
 *    misses one copy keeps the data. Deletion is format-agnostic, and a
 *    resume that finds no session is replayed from Timon's own transcript
 *    (`sessionNotFound`), where the content is now erased.
 * Files are only touched while the mission does not run: its CLI holds the
 * session open and writes it back. A running mission is left `pending` and
 * finished by the next sweep once it stopped.
 *
 * Not reached, and said so in the disconnect dialog: memory rules and agent
 * documents carry no origin mission; files the agent wrote in a project; what
 * an agent posted elsewhere (a message, a task comment); content already sent
 * to the model's provider.
 */
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, eventsArchiveAttached } from './db.js';
import {
  eraseGoogleResultsIn, googleCallsIn, GOOGLE_CONTENT_EXPIRED, GOOGLE_CONTENT_FIELD, type GoogleEraseFilter,
} from './google-content.js';
import { AGENT_ARCHIVE_FILES, agentDir, agentMemoryFile, TIMON_HOME } from './paths.js';
import { disposeProviderScratch } from './backends/provider-scratch.js';
import { missionTmpDir } from './host/isolation.js';
import { cliSessionRoots, findCliSessionFiles } from './host/cli-session-files.js';

export type GooglePurgeCounts = {
  missions: number;
  results: number;
  spans: number;
  log_lines: number;
  summaries: number;
  learnings: number;
  session_files: number;
  scratch: number;
  /** Missions whose files wait for their CLI to stop. */
  deferred: number;
};

export function emptyPurgeCounts(): GooglePurgeCounts {
  return { missions: 0, results: 0, spans: 0, log_lines: 0, summaries: 0, learnings: 0, session_files: 0, scratch: 0, deferred: 0 };
}

export function addPurgeCounts(into: GooglePurgeCounts, more: GooglePurgeCounts): GooglePurgeCounts {
  for (const key of Object.keys(into) as (keyof GooglePurgeCounts)[]) into[key] += more[key];
  return into;
}

export type GooglePurgeDeps = {
  isRunning: (missionId: string) => boolean;
  /** Where the CLIs keep their sessions; the real home's folders unless a test points elsewhere. */
  sessionRoots: () => string[];
};

export type MissionPurgeResult = {
  counts: GooglePurgeCounts;
  /** Whether its files are still to remove (it was running). */
  pending: boolean;
};

type EventRow = { id: number; type: string; timestamp: number; payload: string };
type Table = 'events' | 'archive.events';

function tables(): Table[] {
  return eventsArchiveAttached() ? ['events', 'archive.events'] : ['events'];
}

function parse(payload: string): unknown {
  try { return JSON.parse(payload); } catch { return null; }
}

/** The mission's rows that may hold Google content, in both tables. */
function candidateRows(missionId: string): { table: Table; row: EventRow }[] {
  const out: { table: Table; row: EventRow }[] = [];
  const calls = new Map<string, { prefix: string; at: number }>();
  const markedIds = new Set<string>();
  const seen = new Set<string>();
  const push = (table: Table, row: EventRow) => {
    const key = `${table}:${row.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ table, row });
  };
  for (const table of tables()) {
    // Table names come from the list above, never from a request.
    const assistant = db.prepare(
      `SELECT id, type, timestamp, payload FROM ${table} WHERE mission_id = ? AND type = 'assistant' AND instr(payload, 'google') > 0`,
    ).all(missionId) as EventRow[];
    for (const row of assistant) for (const [id, call] of googleCallsIn(parse(row.payload), row.timestamp)) calls.set(id, call);
    const marked = db.prepare(
      `SELECT id, type, timestamp, payload FROM ${table} WHERE mission_id = ? AND type = 'user' AND instr(payload, ?) > 0`,
    ).all(missionId, `"${GOOGLE_CONTENT_FIELD}"`) as EventRow[];
    for (const row of marked) {
      push(table, row);
      const content = (parse(row.payload) as { message?: { content?: unknown } } | null)?.message?.content;
      if (Array.isArray(content)) {
        for (const b of content as Record<string, unknown>[]) {
          if (b && GOOGLE_CONTENT_FIELD in b && typeof b.tool_use_id === 'string') markedIds.add(b.tool_use_id);
        }
      }
    }
  }
  // A result stored without its mark (its call lost by a restart, or older
  // than the marking) is found by its call's id.
  const unmarked = [...calls.keys()].filter((id) => !markedIds.has(id));
  for (const table of tables()) {
    const byId = db.prepare(
      `SELECT id, type, timestamp, payload FROM ${table} WHERE mission_id = ? AND type = 'user' AND instr(payload, ?) > 0`,
    );
    for (const id of unmarked) for (const row of byId.all(missionId, `"${id}"`) as EventRow[]) push(table, row);
  }
  unmarkedCalls.set(missionId, new Map(unmarked.map((id) => [id, calls.get(id)!])));
  return out;
}

// Handed from `candidateRows` to the erase of the same mission.
const unmarkedCalls = new Map<string, Map<string, { prefix: string; at: number }>>();

/**
 * Erases the content the filter names in one mission's events and trace,
 * and returns the tool_use ids erased with the earliest event that held one.
 */
function eraseMissionRows(missionId: string, filter: GoogleEraseFilter): {
  toolUseIds: string[]; spans: number; firstEventId: number | null; firstAt: number | null; filter: GoogleEraseFilter;
} {
  const rows = candidateRows(missionId);
  const unmarked = unmarkedCalls.get(missionId) ?? new Map();
  unmarkedCalls.delete(missionId);
  const full: GoogleEraseFilter = { ...filter, unmarkedToolUseIds: unmarked };
  const toolUseIds: string[] = [];
  let firstEventId: number | null = null;
  let firstAt: number | null = null;
  let spans = 0;
  db.transaction(() => {
    for (const { table, row } of rows) {
      const erased = eraseGoogleResultsIn(parse(row.payload), full);
      if (!erased) continue;
      db.prepare(`UPDATE ${table} SET payload = ? WHERE id = ?`).run(JSON.stringify(erased.payload), row.id);
      toolUseIds.push(...erased.toolUseIds);
      if (firstEventId === null || row.id < firstEventId) { firstEventId = row.id; firstAt = row.timestamp; }
    }
    if (toolUseIds.length) {
      const text = JSON.stringify(GOOGLE_CONTENT_EXPIRED);
      const span = db.prepare(
        `UPDATE trace_spans SET output = ?, error = CASE WHEN error IS NULL THEN NULL ELSE ? END WHERE mission_id = ? AND id = ?`,
      );
      for (const id of toolUseIds) spans += span.run(text, text, missionId, id).changes;
    }
  })();
  return { toolUseIds, spans, firstEventId, firstAt, filter: full };
}

/**
 * Rewrites the agent's `log.jsonl` archives without the content erased in
 * the database. Synchronous, like the daemon's own appends to these files:
 * no line can land between the read and the rename.
 */
function eraseAgentLog(agent: string, byMission: ReadonlyMap<string, GoogleEraseFilter>): number {
  let erasedLines = 0;
  for (const file of AGENT_ARCHIVE_FILES) {
    let path: string;
    try { path = agentMemoryFile(agent, file); } catch { continue; }
    if (!existsSync(path)) continue;
    let text: string;
    try { text = readFileSync(path, 'utf8'); } catch { continue; }
    let changed = 0;
    const lines = text.split('\n').map((line) => {
      if (!line.includes(GOOGLE_CONTENT_FIELD) && !line.includes('google')) return line;
      let entry: { missionId?: unknown; type?: unknown; payload?: unknown };
      try { entry = JSON.parse(line) as typeof entry; } catch { return line; }
      const filter = typeof entry.missionId === 'string' ? byMission.get(entry.missionId) : undefined;
      if (!filter || entry.type !== 'user') return line;
      const erased = eraseGoogleResultsIn(entry.payload, filter);
      if (!erased) return line;
      changed++;
      return JSON.stringify({ ...entry, payload: erased.payload });
    });
    if (!changed) continue;
    const tmp = `${path}.google-purge-tmp`;
    try {
      const mode = statSync(path).mode & 0o777;
      writeFileSync(tmp, lines.join('\n'), { mode });
      renameSync(tmp, path);
      erasedLines += changed;
    } catch (err) {
      rmSync(tmp, { force: true });
      console.warn(`[google-connector] the archive of ${agent} could not be rewritten: ${(err as Error).message}`);
    }
  }
  return erasedLines;
}

/** Summary and raw facts derived from the conversation once it held Google content. */
function dropDerived(missionId: string, firstEventId: number, firstAt: number): { summaries: number; learnings: number } {
  const summaries = db.prepare(
    `UPDATE missions SET summary = NULL, summary_at = NULL, summary_event_id = NULL
      WHERE id = ? AND summary IS NOT NULL AND (summary_event_id IS NULL OR summary_event_id >= ?)`,
  ).run(missionId, firstEventId).changes;
  const learnings = db.prepare(`DELETE FROM learnings WHERE mission_id = ? AND ts >= ?`).run(missionId, firstAt).changes;
  return { summaries, learnings };
}

/** The CLI's session files and the mission's own folders. Only for a mission that does not run. */
export function purgeMissionFiles(missionId: string, deps: GooglePurgeDeps): { sessionFiles: number; scratch: number } {
  const mission = db.prepare(`SELECT agent_name, session_id FROM missions WHERE id = ?`).get(missionId) as
    { agent_name: string | null; session_id: string | null } | undefined;
  let sessionFiles = 0;
  let scratch = 0;
  if (mission?.session_id) {
    for (const path of findCliSessionFiles(mission.session_id, deps.sessionRoots())) {
      try {
        rmSync(path, { recursive: true, force: true });
        sessionFiles++;
      } catch (err) {
        console.warn(`[google-connector] a session file of ${missionId} could not be removed: ${(err as Error).message}`);
      }
    }
  }
  const folders = [missionTmpDir(TIMON_HOME, missionId)];
  if (mission?.agent_name) {
    try { folders.push(join(agentDir(mission.agent_name), 'missions', missionId)); } catch { /* not a folder name */ }
  }
  for (const dir of folders) {
    if (!existsSync(dir)) continue;
    try {
      rmSync(dir, { recursive: true, force: true });
      scratch++;
    } catch (err) {
      console.warn(`[google-connector] a folder of ${missionId} could not be removed: ${(err as Error).message}`);
    }
  }
  disposeProviderScratch(missionId);
  return { sessionFiles, scratch };
}

/**
 * The missions and every fork made from them: a fork copies the conversation,
 * Google results and their marks included, and its CLI session with it.
 */
function withForks(missionIds: readonly string[]): string[] {
  const out = new Set(missionIds);
  const forks = db.prepare(`SELECT id FROM missions WHERE forked_from = ?`);
  for (const id of out) for (const row of forks.all(id) as { id: string }[]) out.add(row.id);
  return [...out];
}

/**
 * Erases the Google content the filter names in each mission, then what was
 * derived from it. Files go for the missions where something was erased, or
 * for every one with `allFiles` (a disconnect: a mission that read the
 * account holds it in its CLI's session even if no stored result was found).
 * A mission still running keeps its files until the next sweep (`pending`).
 */
export function purgeGoogleContent(
  missionIds: readonly string[], filter: GoogleEraseFilter, deps: GooglePurgeDeps, opts: { allFiles?: boolean } = {},
): { counts: GooglePurgeCounts; pending: Set<string>; erased: Set<string> } {
  const counts = emptyPurgeCounts();
  const pending = new Set<string>();
  const erased = new Set<string>();
  const byAgent = new Map<string, Map<string, GoogleEraseFilter>>();
  for (const missionId of withForks(missionIds)) {
    const exists = db.prepare(`SELECT agent_name FROM missions WHERE id = ?`).get(missionId) as { agent_name: string | null } | undefined;
    if (!exists) continue;
    const done = eraseMissionRows(missionId, filter);
    if (done.toolUseIds.length) {
      erased.add(missionId);
      counts.missions++;
      counts.results += done.toolUseIds.length;
      counts.spans += done.spans;
      if (exists.agent_name) {
        let missions = byAgent.get(exists.agent_name);
        if (!missions) { missions = new Map(); byAgent.set(exists.agent_name, missions); }
        missions.set(missionId, done.filter);
      }
      const derived = dropDerived(missionId, done.firstEventId!, done.firstAt!);
      counts.summaries += derived.summaries;
      counts.learnings += derived.learnings;
    } else if (!opts.allFiles) {
      continue;
    }
    if (deps.isRunning(missionId)) {
      pending.add(missionId);
      counts.deferred++;
      continue;
    }
    const files = purgeMissionFiles(missionId, deps);
    counts.session_files += files.sessionFiles;
    counts.scratch += files.scratch;
  }
  for (const [agent, missions] of byAgent) counts.log_lines += eraseAgentLog(agent, missions);
  return { counts, pending, erased };
}

/** The real session folders of this machine. */
export function defaultSessionRoots(): string[] {
  return cliSessionRoots(TIMON_HOME);
}
