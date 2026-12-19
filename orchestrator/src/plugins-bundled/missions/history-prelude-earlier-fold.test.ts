/**
 * Opening a long chat asks two tail pages: a short one to show the thread
 * early, then a wider one. Each carries a prelude whose fold sweeps every row
 * before its cut (mission-history-page.ts `preludeFold`). The wider page cuts
 * earlier than the fold kept for the short one, which cannot be un-folded.
 *
 * What this locks: whatever fold is reused, the prelude of each cut equals an
 * independent rebuild from the rows themselves (totals, todo calls, last typed
 * words, context windows), when rows arrive between openings and between the
 * two reads, when rows move to the archive, after a rewind and its undo, and
 * after a restart. And the earlier cut of a later opening only reads the rows
 * that came after the earlier cut of the previous one.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const home = mkdtempSync(join(tmpdir(), 'timon-history-earlier-fold-'));
process.env.TIMON_HOME = home;
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { db, dbApi, attachEventsArchive } = await import('../../db.js');
type Scan = Parameters<typeof dbApi.scanMissionEvents>[1];
const { readHistoryPage, readHistoryPrelude, clearPreludeFolds } = await import('../../mission-history-page.js');

attachEventsArchive(join(home, 'archive-events.db'));

type Json = Record<string, unknown>;
const NO_OVERRIDES = { backend: null, model: null };
const TODO_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskStop']);

function newMission(): { id: string; ins: (type: string, payload: Json) => number } {
  const id = randomUUID();
  dbApi.createMission(id, 'history.agent', 'earlier fold witness');
  return { id, ins: (type, payload) => dbApi.insertEvent(id, type, payload).id };
}

/** One exchange: typed words, sometimes a todo call, an answer, its result, and noise the chat view leaves out. */
function turn(m: { ins: (type: string, payload: Json) => number }, i: number): void {
  m.ins('user', { type: 'user', message: { role: 'user', content: `question ${i}` } });
  if (i % 7 === 0) m.ins('assistant', { type: 'assistant', message: { content: [{ type: 'tool_use', id: `t-${i}`, name: 'TaskCreate', input: { subject: `s${i}` } }] } });
  if (i % 50 === 0) m.ins('assistant', { type: 'assistant', message: { content: [{ type: 'tool_use', id: `w-${i}`, name: 'TodoWrite', input: { todos: [] } }] } });
  if (i % 11 === 0) m.ins('user', { type: 'user', message: { role: 'user', content: `sub-agent ${i}` }, parent_tool_use_id: 'agent' });
  m.ins('assistant', { type: 'assistant', message: { content: [{ type: 'text', text: `answer ${i}` }] } });
  m.ins('system', { type: 'system', subtype: 'thinking_tokens', estimated_tokens: i });
  m.ins('result', {
    type: 'result', total_cost_usd: 0.0625, usage: { input_tokens: i, output_tokens: 3 },
    ...(i % 40 === 0 ? { modelUsage: { [`model-${i}`]: { contextWindow: 1000 + i, canonicalModel: `canon-${i % 80}` } } } : {}),
  });
}

/** The fold fields of a prelude, rebuilt from the visible rows before `cut`, hot and archived, without the module. */
function rebuild(missionId: string, cut: number): Json {
  const rows = db.prepare(
    `SELECT id, type, payload FROM (
       SELECT id, type, payload, rewound_by FROM events WHERE mission_id = ?
       UNION ALL SELECT id, type, payload, rewound_by FROM archive.events WHERE mission_id = ?
     ) WHERE id < ? AND rewound_by IS NULL ORDER BY id`,
  ).all(missionId, missionId, cut) as Array<{ id: number; type: string; payload: string }>;
  const stats = { tok: 0, cost: 0 };
  const totals = { in: 0, out: 0 };
  const windows: Record<string, number> = {};
  let todo: Array<{ id: string; name: string; input: Json }> = [];
  let human: string | null = null;
  for (const row of rows) {
    const p = JSON.parse(row.payload) as Json;
    const message = p.message as { content?: unknown } | undefined;
    if (row.type === 'result') {
      const usage = (p.usage ?? {}) as { input_tokens?: number; output_tokens?: number };
      stats.tok += (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0);
      stats.cost += (p.total_cost_usd as number | undefined) ?? 0;
      totals.in += usage.input_tokens ?? 0;
      totals.out += usage.output_tokens ?? 0;
      for (const [key, value] of Object.entries((p.modelUsage ?? {}) as Record<string, { contextWindow: number; canonicalModel?: string }>)) {
        windows[key] = value.contextWindow;
        if (value.canonicalModel) windows[value.canonicalModel] = value.contextWindow;
      }
    } else if (row.type === 'assistant' && !p.parent_tool_use_id && Array.isArray(message?.content)) {
      for (const block of message.content as Json[]) {
        if (block.type !== 'tool_use' || !TODO_TOOLS.has(block.name as string)) continue;
        const use = { id: block.id as string, name: block.name as string, input: block.input as Json };
        todo = use.name === 'TodoWrite' ? [use] : [...todo, use];
      }
    } else if (row.type === 'user' && !p.parent_tool_use_id && !p.origin && typeof message?.content === 'string' && message.content.trim()) {
      human = message.content;
    }
  }
  return { stats, totals, context_windows: windows, last_human_text: human, todo_tool_uses: todo };
}

function foldFields(p: ReturnType<typeof readHistoryPrelude>): Json {
  return { stats: p.stats, totals: p.totals, context_windows: p.context_windows, last_human_text: p.last_human_text, todo_tool_uses: p.todo_tool_uses };
}

/** Rows the fold scans (`id >= ? AND id < ?`) returned, and where each one started. */
interface FoldReads { rows: number; from: number[] }

function counted<T>(read: () => T): { value: T; reads: FoldReads } {
  const reads: FoldReads = { rows: 0, from: [] };
  const original = dbApi.scanMissionEvents;
  dbApi.scanMissionEvents = (id: string, scan: Scan) => {
    const rows = original(id, scan);
    if (scan.where.startsWith('(id >= ? AND id < ?')) {
      reads.rows += rows.length;
      reads.from.push(Number(scan.params?.[0]));
    }
    return rows;
  };
  try {
    return { value: read(), reads };
  } finally {
    dbApi.scanMissionEvents = original;
  }
}

interface Cut { cut: number; prelude: ReturnType<typeof readHistoryPrelude>; reads: FoldReads }

/** What the chat does on opening: a short tail page, then a wider one; `between` runs between the two reads. */
function opening(missionId: string, between?: () => void): { short: Cut; wide: Cut } {
  const read = (tail: number): Cut => {
    const page = readHistoryPage(missionId, { tail, before: null });
    assert.ok(page.has_more && page.oldest_event_id !== null);
    const cut = page.oldest_event_id;
    const { value, reads } = counted(() => readHistoryPrelude(missionId, cut, NO_OVERRIDES));
    return { cut, prelude: value, reads };
  };
  const short = read(40);
  between?.();
  const wide = read(300);
  assert.ok(wide.cut < short.cut, 'the wider page cuts earlier');
  return { short, wide };
}

function agrees(missionId: string, { short, wide }: { short: Cut; wide: Cut }, label: string): void {
  assert.deepEqual(foldFields(short.prelude), rebuild(missionId, short.cut), `${label}: short page`);
  assert.deepEqual(foldFields(wide.prelude), rebuild(missionId, wide.cut), `${label}: wide page`);
}

function forgetFolds(): void {
  clearPreludeFolds();
  db.exec('DELETE FROM mission_prelude_fold');
}

test('both cuts of every opening agree with an independent rebuild, whatever arrives in between', () => {
  forgetFolds();
  const m = newMission();
  let i = 0;
  for (; i < 200; i++) turn(m, i);
  agrees(m.id, opening(m.id), 'first opening');
  agrees(m.id, opening(m.id), 'unchanged journal');
  for (const stop = i + 5; i < stop; i++) turn(m, i);
  agrees(m.id, opening(m.id), 'rows after the last opening');
  agrees(m.id, opening(m.id, () => { for (const stop = i + 3; i < stop; i++) turn(m, i); }), 'a result between the two reads');
  agrees(m.id, opening(m.id), 'after a result between the two reads');
  for (const stop = i + 120; i < stop; i++) turn(m, i);
  agrees(m.id, opening(m.id), 'the earlier cut moves past the later one of the previous opening');
  clearPreludeFolds();
  agrees(m.id, opening(m.id), 'after a restart');
});

test('a rewind below the earlier cut, then its undo, never lets an earlier fold count hidden rows', () => {
  forgetFolds();
  const m = newMission();
  let i = 0;
  for (; i < 200; i++) turn(m, i);
  const { wide } = opening(m.id);
  // Deep in the past: the rows from there on leave the chat view.
  const from = db.prepare(`SELECT id FROM events WHERE mission_id = ? AND type = 'result' ORDER BY id LIMIT 1 OFFSET 20`).get(m.id) as { id: number };
  assert.ok(from.id < wide.cut);
  const rewound = dbApi.rewindMission(m.id, from.id);
  dbApi.setPendingRewind(m.id, null, rewound);
  for (const stop = i + 120; i < stop; i++) turn(m, i);
  const after = opening(m.id);
  assert.ok(after.wide.cut > wide.cut, 'the earlier cut is past the earlier fold');
  assert.deepEqual(foldFields(after.wide.prelude), rebuild(m.id, after.wide.cut), 'after the rewind');
  agrees(m.id, { short: after.wide, wide: opening(m.id).wide }, 'a second opening after the rewind');

  const n = newMission();
  for (let j = 0; j < 200; j++) turn(n, j);
  const cutBefore = (db.prepare(`SELECT id FROM events WHERE mission_id = ? AND type = 'user' ORDER BY id DESC LIMIT 1 OFFSET 2`).get(n.id) as { id: number }).id;
  const back = dbApi.rewindMission(n.id, cutBefore);
  dbApi.setPendingRewind(n.id, null, back);
  agrees(n.id, opening(n.id), 'right after the rewind');
  assert.ok((dbApi.undoRewind(n.id) ?? 0) > 0, 'the rewind is taken back');
  agrees(n.id, opening(n.id), 'after the undo');
});

test('rows moved to the archive between two openings change nothing', () => {
  forgetFolds();
  const m = newMission();
  let i = 0;
  for (; i < 200; i++) turn(m, i);
  const { wide } = opening(m.id);
  db.prepare(`INSERT INTO archive.events (id, mission_id, type, timestamp, payload) SELECT id, mission_id, type, timestamp, payload FROM events WHERE mission_id = ? AND id < ?`).run(m.id, wide.cut);
  db.prepare('DELETE FROM events WHERE mission_id = ? AND id < ?').run(m.id, wide.cut);
  for (const stop = i + 4; i < stop; i++) turn(m, i);
  agrees(m.id, opening(m.id), 'archived');
});

test('the earlier cut of a later opening reads only the rows after the earlier cut of the previous one', (t) => {
  forgetFolds();
  const m = newMission();
  let i = 0;
  for (; i < 2500; i++) turn(m, i);
  const first = opening(m.id);
  assert.ok(first.wide.reads.rows > 2000, `the first opening sweeps the journal (${first.wide.reads.rows} rows)`);

  const unchanged = opening(m.id);
  assert.equal(unchanged.wide.cut, first.wide.cut);
  assert.equal(unchanged.wide.reads.rows, 0, 'an unchanged journal folds nothing again');

  for (const stop = i + 5; i < stop; i++) turn(m, i);
  const grown = opening(m.id);
  assert.ok(grown.wide.reads.from.length > 0);
  for (const from of grown.wide.reads.from) assert.equal(from, first.wide.cut, 'folded from the previous earlier cut');
  assert.ok(grown.wide.reads.rows < 60, `only the rows between the two earlier cuts (${grown.wide.reads.rows} rows)`);
  agrees(m.id, grown, 'grown');
  t.diagnostic(`earlier cut fold rows: first ${first.wide.reads.rows}, unchanged ${unchanged.wide.reads.rows}, grown ${grown.wide.reads.rows}`);
});
