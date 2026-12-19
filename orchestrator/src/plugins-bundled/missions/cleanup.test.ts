/**
 * The missions cleanups (chat attachments, provider folders, temporary
 * folders, egress journal) run once the API listens, in slices. These tests
 * hold what that must not change: what goes and what stays, the order, and a
 * mission resumed or closed around the pass losing nothing.
 */
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-mission-cleanup-'));
const HOME = process.env.TIMON_HOME;

const { db, dbApi } = await import('../../db.js');
const { chatAttachmentsRoot } = await import('../../chat-attachments.js');
const { missionScratchPath, trimProviderCaches } = await import('../../backends/provider-scratch.js');
const { linkDirectory } = await import('../../host/directory-link.js');
const { purgeMissionTmpDirsSteps } = await import('../../mission-fence-target.js');
const { ensureEgressSchema } = await import('../../egress/journal.js');
const { whileTurnPrepares } = await import('../../agent.js');
const { startMissionCleanup } = await import('./index.js');
const { drain, runInSlices } = await import('../../sliced-work.js');
ensureEgressSchema();

const DAY = 86_400_000;

/** A mission with its three folders; `endedDaysAgo: null` leaves it running. */
function mission(id: string, endedDaysAgo: number | null): { attachments: string; scratch: string; tmp: string } {
  dbApi.createMission(id, 'sable', 'Tidy the studio notes with Alex.', { channel: 'chat' });
  if (endedDaysAgo !== null) {
    dbApi.finishMission(id, 'completed', 0);
    db.prepare('UPDATE missions SET ended_at = ? WHERE id = ?').run(Date.now() - endedDaysAgo * DAY, id);
  }
  const attachments = join(chatAttachmentsRoot(), id);
  const scratch = missionScratchPath('provider-codex', id);
  const tmp = join(HOME, 'tmp', 'missions', id);
  for (const dir of [attachments, scratch, tmp]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'note.txt'), 'kept until its mission is over');
  }
  return { attachments, scratch, tmp };
}

const stops: Array<() => void> = [];
test.afterEach(() => { for (const stop of stops.splice(0)) stop(); });

/** A cleanup armed by hand: `ready()` plays the API starting to listen. Stopped after each test. */
function armed(everyMs = 3_600_000): { ready: () => void; stop: () => void } {
  let fire: (() => void) | null = null;
  const stop = startMissionCleanup({ whenReady: (fn) => { fire = fn; return () => { fire = null; }; }, everyMs, sliceMs: 0 });
  stops.push(stop);
  return { ready: () => fire?.(), stop };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!cond()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

/** Capture a committed row still in the WAL, as if the CLI had exited without closing SQLite. */
function captureInterruptedStore(): (dir: string, name: string) => string {
  const file = join(HOME, 'sample.sqlite');
  const source = new Database(file);
  try {
    source.pragma('journal_mode = WAL');
    source.exec('CREATE TABLE threads (id TEXT)');
    source.pragma('wal_checkpoint(TRUNCATE)');
    source.exec("INSERT INTO threads VALUES ('resume-me')");
    const main = readFileSync(file);
    const wal = readFileSync(`${file}-wal`);
    assert.ok(wal.length > 0);
    return (dir, name) => {
      mkdirSync(dir, { recursive: true });
      const path = join(dir, name);
      writeFileSync(path, main);
      writeFileSync(`${path}-wal`, wal);
      return path;
    };
  } finally { source.close(); }
}

const store = captureInterruptedStore();

test('mission cleanup folds stranded Codex WALs into retained databases without losing the thread (#497)', async () => {
  const ended = mission('cleanup-wal-ended', 1);
  const state = store(ended.scratch, 'state_5.sqlite');
  const history = store(ended.scratch, 'thread_history_1.sqlite');
  const rollout = join(ended.scratch, 'sessions', 'rollout.jsonl');
  mkdirSync(join(ended.scratch, 'sessions'));
  writeFileSync(rollout, '{"thread":"resume-me"}\n');

  const busy = store(ended.scratch, 'busy.sqlite');
  const writer = new Database(busy);
  try {
    writer.exec('BEGIN IMMEDIATE');
    const cleanup = armed();
    cleanup.ready();
    await until(() => !existsSync(ended.tmp), 'the step after provider cleanup');
    cleanup.stop();
    for (const path of [state, history]) {
      assert.equal(statSync(`${path}-wal`, { throwIfNoEntry: false })?.size ?? 0, 0, path);
      const resumed = new Database(path, { readonly: true });
      try { assert.deepEqual(resumed.prepare('SELECT id FROM threads').all(), [{ id: 'resume-me' }]); }
      finally { resumed.close(); }
    }
    assert.equal(readFileSync(rollout, 'utf8'), '{"thread":"resume-me"}\n');
    assert.ok(statSync(`${busy}-wal`).size > 0);
    assert.equal(writer.inTransaction, true);
  } finally { writer.close(); }
});

test('checkpointing stays inside a finished mission and skips links and invalid stores', () => {
  const id = 'cleanup-wal-boundary';
  const dir = missionScratchPath('provider-codex', id);
  const unknown = missionScratchPath('provider-codex', 'cleanup-wal-no-row');
  const linked = store(dir, 'linked.sqlite');
  linkSync(linked, join(HOME, 'outside.sqlite'));
  const shm = store(dir, 'shared.sqlite');
  writeFileSync(join(HOME, 'outside-shm'), 'keep');
  linkSync(join(HOME, 'outside-shm'), `${shm}-shm`);
  const invalid = store(dir, 'invalid.sqlite');
  writeFileSync(`${invalid}-wal`, Buffer.alloc(512));
  const orphan = join(dir, 'missing.sqlite');
  writeFileSync(`${orphan}-wal`, 'no database');
  const outside = join(HOME, 'outside-plugins');
  mkdirSync(join(outside, 'cache'), { recursive: true });
  linkDirectory(outside, join(dir, 'plugins'));
  const untouched = [
    linked, shm, invalid, orphan,
    store(missionScratchPath('acme', id), 'state_5.sqlite'),
    store(join(dir, 'sessions'), 'nested.sqlite'),
    store(unknown, 'state_5.sqlite'),
  ];
  const before = untouched.map((path) => readFileSync(`${path}-wal`));
  utimesSync(unknown, new Date(0), new Date(0));
  trimProviderCaches((missionId) => missionId === id ? { live: false, endedAt: 1 } : null);
  untouched.forEach((path, i) => assert.deepEqual(readFileSync(`${path}-wal`), before[i], path));
  assert.equal(existsSync(orphan), false);
  assert.equal(readFileSync(join(HOME, 'outside-shm'), 'utf8'), 'keep');
  assert.ok(existsSync(join(outside, 'cache')));
});

test('nothing is cleaned up before the API listens, then the same folders go as before', async () => {
  const old = mission('cleanup-old', 40);
  const recent = mission('cleanup-recent', 2);
  const live = mission('cleanup-live', null);
  const active = store(live.scratch, 'state_5.sqlite');
  db.prepare(`INSERT INTO egress_log (mission_id, method, host, port, status, bytes_out, bytes_in, started_at, duration_ms)
    VALUES ('cleanup-old', 'CONNECT', 'example.com', 443, 200, 1, 1, ?, 1)`).run(Date.now() - 40 * DAY);
  const egressRows = (): number => (db.prepare(`SELECT COUNT(*) AS n FROM egress_log WHERE mission_id = 'cleanup-old'`).get() as { n: number }).n;

  const cleanup = armed();
  await settle();
  assert.equal(existsSync(old.tmp), true, 'the boot must not wait for the cleanup');
  assert.equal(egressRows(), 1);

  cleanup.ready();
  await until(() => egressRows() === 0, 'the egress journal sweep, the last step');
  cleanup.stop();

  // Over for 40 days: past the 30-day retention of attachments and provider folders.
  for (const gone of [old.attachments, old.scratch, old.tmp]) assert.equal(existsSync(gone), false, gone);
  // Over for 2 days: its conversation stays resumable, its temporary folder does not outlive the run.
  assert.equal(existsSync(recent.attachments), true);
  assert.equal(existsSync(recent.scratch), true);
  assert.equal(existsSync(recent.tmp), false);
  for (const kept of Object.values(live)) assert.equal(existsSync(kept), true, kept);
  assert.ok(statSync(`${active}-wal`).size > 0);
});

test('a mission closed after the daemon started (the zombie sweep) keeps its folders until the next pass', async () => {
  const swept = mission('cleanup-swept', null);
  const state = store(swept.scratch, 'state_5.sqlite');
  const cleanup = armed(200);
  // The boot's zombie sweep runs after the module started and before the API listens.
  dbApi.finishMission('cleanup-swept', 'failed', null);
  cleanup.ready();
  await settle();
  assert.equal(existsSync(swept.tmp), true, 'the boot-time pass ran before the sweep: it kept this folder');
  assert.ok(statSync(`${state}-wal`).size > 0);
  await until(() => !existsSync(swept.tmp), 'the hourly pass');
  assert.equal(statSync(`${state}-wal`, { throwIfNoEntry: false })?.size ?? 0, 0);
  cleanup.stop();
});

test('a mission whose resume is on its way keeps its folders, however old', async () => {
  const resumed = mission('cleanup-resumed', 90);
  const state = store(resumed.scratch, 'state_5.sqlite');
  let release!: () => void;
  const preparing = whileTurnPrepares('cleanup-resumed', () => new Promise<void>((r) => { release = r; }));
  const witness = mission('cleanup-witness', 90);

  const cleanup = armed();
  cleanup.ready();
  await until(() => !existsSync(witness.tmp) && !existsSync(witness.scratch), 'the pass');
  await settle();
  cleanup.stop();
  release();
  await preparing;
  for (const kept of Object.values(resumed)) assert.equal(existsSync(kept), true, kept);
  assert.ok(statSync(`${state}-wal`).size > 0);
});

test('each folder is decided at its own step: a resume between two steps is seen', () => {
  const lives = new Map<string, { live: boolean }>();
  const root = join(mkdtempSync(join(tmpdir(), 'timon-cleanup-steps-')));
  for (const id of ['prune-a', 'prune-b', 'prune-c']) {
    mkdirSync(join(root, 'tmp', 'missions', id), { recursive: true });
    lives.set(id, { live: false });
  }
  const steps = purgeMissionTmpDirsSteps(root, (id) => lives.get(id) ?? null);
  steps.next(); // the listing is read, no folder decided yet
  lives.set('prune-b', { live: true }); // a resume lands meanwhile
  const removed = drain(steps);
  assert.deepEqual([...removed].sort(), ['prune-a', 'prune-c']);
  assert.equal(existsSync(join(root, 'tmp', 'missions', 'prune-b')), true);
});

test('a stopped cleanup never starts, and a stopped pass removes nothing more', async () => {
  const early = mission('cleanup-stopped-early', 40);
  const never = armed();
  never.stop();
  never.ready();
  await settle();
  assert.equal(existsSync(early.tmp), true);

  let steps = 0;
  function* endless(): Generator<void, string> { for (;;) { steps += 1; yield; } }
  let stopped = false;
  const pass = runInSlices(endless(), { sliceMs: 0, stopped: () => stopped });
  await new Promise((r) => setImmediate(r));
  stopped = true;
  assert.equal(await pass, undefined);
  const seen = steps;
  await settle();
  assert.equal(steps, seen, 'no step after the stop');
});

test('slices hand the event loop back, and a failing step rejects instead of throwing out of a timer', async () => {
  const order: string[] = [];
  function* three(): Generator<void, string> {
    order.push('step 1'); yield;
    order.push('step 2'); yield;
    order.push('step 3');
    return 'done';
  }
  const pass = runInSlices(three(), { sliceMs: 0 });
  setImmediate(() => order.push('a request'));
  assert.equal(await pass, 'done');
  assert.ok(order.indexOf('a request') > 0 && order.indexOf('a request') < order.length - 1, order.join(', '));

  function* broken(): Generator<void, void> { yield; throw new Error('disk gone'); }
  await assert.rejects(runInSlices(broken(), { sliceMs: 0 }), /disk gone/);
});
