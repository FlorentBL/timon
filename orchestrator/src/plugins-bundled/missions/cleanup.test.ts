/**
 * The missions cleanups (chat attachments, provider folders, temporary
 * folders, egress journal) run once the API listens, in slices. These tests
 * hold what that must not change: what goes and what stays, the order, and a
 * mission resumed or closed around the pass losing nothing.
 */
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-mission-cleanup-'));
const HOME = process.env.TIMON_HOME;

const { db, dbApi } = await import('../../db.js');
const { chatAttachmentsRoot } = await import('../../chat-attachments.js');
const { missionScratchPath } = await import('../../backends/provider-scratch.js');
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

test('nothing is cleaned up before the API listens, then the same folders go as before', async () => {
  const old = mission('cleanup-old', 40);
  const recent = mission('cleanup-recent', 2);
  const live = mission('cleanup-live', null);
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
});

test('a mission closed after the daemon started (the zombie sweep) keeps its folders until the next pass', async () => {
  const swept = mission('cleanup-swept', null);
  const cleanup = armed(200);
  // The boot's zombie sweep runs after the module started and before the API listens.
  dbApi.finishMission('cleanup-swept', 'failed', null);
  cleanup.ready();
  await settle();
  assert.equal(existsSync(swept.tmp), true, 'the boot-time pass ran before the sweep: it kept this folder');
  await until(() => !existsSync(swept.tmp), 'the hourly pass');
  cleanup.stop();
});

test('a mission whose resume is on its way keeps its folders, however old', async () => {
  const resumed = mission('cleanup-resumed', 90);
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
