/**
 * `grepai`: how a watcher is told running where there is no /proc (#230).
 * The lookup is checked on fixed answers, the same on every platform.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-grepai-'));
const { RESTART_POLICY, RestartGuard, reconcilePass, unitWatcherLookup, watcherUnit } = await import('./grepai.js');
type Status = import('./grepai.js').WatcherStatus;
type Confirmations = Map<string, { pid: number; at: number }>;

/** Unit pids as the host would read them from its pid files. */
const unitPids = (pids: Record<string, number>) => (unit: string): number | null => pids[unit] ?? null;
/** Each test its own memory of confirmed pids, and a clock it controls. */
const fixture = (start = 1_000) => {
  let t = start;
  return { cache: new Map() as Confirmations, now: () => t, advance: (ms: number) => { t += ms; } };
};

test('a live unit pid that is still a grepai process is the running watcher', () => {
  const lookup = unitWatcherLookup(unitPids({ [watcherUnit('alpha')]: 4242 }), (pid) => pid === 4242, fixture());
  assert.equal(lookup('alpha', 'C:\work\alpha'), 4242);
});

test('a project without a live unit pid has no watcher, and the OS is not asked', () => {
  let asked = 0;
  const lookup = unitWatcherLookup(unitPids({}), () => { asked++; return true; }, fixture());
  assert.equal(lookup('alpha', 'C:\work\alpha'), null);
  assert.equal(asked, 0);
});

test('a recycled pid that is no longer grepai is not a watcher', () => {
  const lookup = unitWatcherLookup(unitPids({ [watcherUnit('alpha')]: 4242 }), () => false, fixture());
  assert.equal(lookup('alpha', 'C:\work\alpha'), null);
});

test('an unreadable process list trusts the live unit pid rather than starting a duplicate', () => {
  const lookup = unitWatcherLookup(unitPids({ [watcherUnit('alpha')]: 4242 }), () => null, fixture());
  assert.equal(lookup('alpha', 'C:\work\alpha'), 4242);
});

test('a confirmed pid is not checked again by the next passes, until the confirmation expires', () => {
  const f = fixture();
  let asked = 0;
  const isWatcher = () => { asked++; return true; };
  const pids = unitPids({ [watcherUnit('alpha')]: 4242 });
  const opts = { cache: f.cache, now: f.now, ttlMs: 60_000 };

  assert.equal(unitWatcherLookup(pids, isWatcher, opts)('alpha', 'a'), 4242);
  f.advance(8_000);
  assert.equal(unitWatcherLookup(pids, isWatcher, opts)('alpha', 'a'), 4242);
  assert.equal(asked, 1);

  f.advance(60_000);
  assert.equal(unitWatcherLookup(pids, isWatcher, opts)('alpha', 'a'), 4242);
  assert.equal(asked, 2);
});

test('a different pid in the pid file is checked again', () => {
  const f = fixture();
  const asked: number[] = [];
  const isWatcher = (pid: number) => { asked.push(pid); return pid === 4242; };
  const opts = { cache: f.cache, now: f.now };

  assert.equal(unitWatcherLookup(unitPids({ [watcherUnit('alpha')]: 4242 }), isWatcher, opts)('alpha', 'a'), 4242);
  assert.equal(unitWatcherLookup(unitPids({ [watcherUnit('alpha')]: 7 }), isWatcher, opts)('alpha', 'a'), null);
  assert.deepEqual(asked, [4242, 7]);
  assert.equal(f.cache.has(watcherUnit('alpha')), false);
});

test('a unit whose pid died forgets its confirmation', () => {
  const f = fixture();
  const opts = { cache: f.cache, now: f.now };
  unitWatcherLookup(unitPids({ [watcherUnit('alpha')]: 4242 }), () => true, opts)('alpha', 'a');
  assert.equal(f.cache.has(watcherUnit('alpha')), true);
  assert.equal(unitWatcherLookup(unitPids({}), () => true, opts)('alpha', 'a'), null);
  assert.equal(f.cache.has(watcherUnit('alpha')), false);
});

test('a fresh lookup asks the OS even for a confirmed pid', () => {
  const f = fixture();
  let answer = true;
  const pids = unitPids({ [watcherUnit('alpha')]: 4242 });
  unitWatcherLookup(pids, () => answer, { cache: f.cache, now: f.now })('alpha', 'a');
  answer = false;
  assert.equal(unitWatcherLookup(pids, () => answer, { cache: f.cache, now: f.now })('alpha', 'a'), 4242);
  assert.equal(unitWatcherLookup(pids, () => answer, { cache: f.cache, now: f.now, fresh: true })('alpha', 'a'), null);
});

/* ── Automatic relaunches: backoff and circuit breaker ─────────────────────
   No process and no project: the pass gets fake statuses, a fake launch and
   a clock the test moves. */

const MIN = 60_000;

/** A world of watchers that die at once, unless told otherwise. */
function world(slugs: string[], opts: { fingerprint?: () => string; aliveAfterLaunch?: boolean } = {}) {
  let t = 1_000_000;
  const states = new Map<string, Status['state']>(slugs.map((s) => [s, 'stopped']));
  const launches: string[] = [];
  const warnings: string[] = [];
  const sleeps: number[] = [];
  const guard = new RestartGuard(RESTART_POLICY, () => t);
  const status = (slug: string): Status => ({
    slug, state: states.get(slug) ?? 'stopped', desired: 'auto', cwd: `/p/${slug}`, has_grepai: true, pid: null,
    indexed_at: 1, index_age_ms: 1, index_bytes: 377, supervision: guard.view(slug),
    cwd_path: `/p/${slug}`, cwd_error: null, cwd_code: null,
  });
  const pass = () => reconcilePass({
    list: () => slugs.map(status),
    // The watcher is seen alive right after its spawn, then dies before the
    // next pass: the very pattern that used to reset the counter.
    launch: async (slug) => { launches.push(slug); return { ...status(slug), state: opts.aliveAfterLaunch === false ? 'stopped' : 'running', pid: 42 }; },
    fingerprint: opts.fingerprint ?? (() => 'same'),
    lastError: () => 'Error: failed to load index: failed to decode index: unexpected EOF',
    guard,
    sleep: async (ms) => { sleeps.push(ms); },
    log: () => {},
    warn: (line) => { warnings.push(line); },
  });
  return { guard, states, launches, warnings, sleeps, pass, advance: (ms: number) => { t += ms; } };
}

/** Runs a pass every 2 min (the reconcile interval) for `minutes`. */
async function runFor(w: ReturnType<typeof world>, minutes: number): Promise<void> {
  for (let m = 0; m <= minutes; m += 2) { await w.pass(); w.advance(2 * MIN); }
}

test('a watcher that dies at once is relaunched with a doubling wait, then given up', async () => {
  const w = world(['alpha']);
  await runFor(w, 180);
  // Relaunches at 0, 2, 6, 14, 30 min, then the breaker opens at 60 min.
  assert.equal(w.launches.length, RESTART_POLICY.maxRestarts);
  const view = w.guard.view('alpha');
  assert.equal(view?.gave_up, true);
  assert.equal(view?.retry_at, null);
  assert.match(view?.last_error ?? '', /failed to load index/);
  const gaveUp = w.warnings.filter((l) => /restart paused/.test(l));
  assert.equal(gaveUp.length, 1, 'giving up is logged once, not at every pass');
  assert.match(gaveUp[0]!, /failed to load index/);
});

test('the wait between two relaunches is capped', () => {
  let t = 0;
  const guard = new RestartGuard({ ...RESTART_POLICY, maxRestarts: 100 }, () => t);
  for (let i = 0; i < 10; i++) {
    assert.equal(guard.decide('alpha', 'f'), 'start');
    guard.started('alpha', 'f');
    const wait = (guard.view('alpha')?.retry_at ?? 0) - t;
    assert.equal(wait, Math.min(RESTART_POLICY.baseMs * 2 ** i, RESTART_POLICY.capMs));
    assert.equal(guard.decide('alpha', 'f'), 'wait');
    t += wait;
  }
});

test('fifteen crashing watchers no longer cost a fork every 5 s', async () => {
  const slugs = Array.from({ length: 15 }, (_, i) => `p${i}`);
  const w = world(slugs);
  await runFor(w, 24 * 60);
  // Before: 15 launches per 2-min pass, 10 800 a day. Now: 5 each, then nothing.
  assert.equal(w.launches.length, 15 * RESTART_POLICY.maxRestarts);
  for (const s of slugs) assert.equal(w.guard.view(s)?.gave_up, true);
});

test('a watcher that stays alive clears its history', async () => {
  const w = world(['alpha']);
  await w.pass();
  assert.equal(w.guard.view('alpha')?.restarts, 1);
  // Seen alive right after its spawn: proves nothing yet.
  w.states.set('alpha', 'running');
  await w.pass();
  assert.equal(w.guard.view('alpha')?.restarts, 1);
  w.advance(RESTART_POLICY.stableMs);
  await w.pass();
  assert.equal(w.guard.view('alpha'), null);
});

test('a manual start gives supervision back to a watcher it gave up on', async () => {
  const w = world(['alpha']);
  await runFor(w, 180);
  assert.equal(w.guard.view('alpha')?.gave_up, true);
  const before = w.launches.length;
  w.guard.forget('alpha'); // what startWatcher does
  await w.pass();
  assert.equal(w.launches.length, before + 1);
  assert.equal(w.guard.view('alpha')?.restarts, 1);
});

test('a change of the project gives supervision back', async () => {
  let fp = 'before';
  const w = world(['alpha'], { fingerprint: () => fp });
  await runFor(w, 180);
  assert.equal(w.guard.view('alpha')?.gave_up, true);
  const before = w.launches.length;
  fp = 'after a new grepai init';
  await w.pass();
  assert.equal(w.launches.length, before + 1);
  assert.equal(w.guard.view('alpha')?.gave_up, false);
});

test('a project leaving supervision forgets its history', async () => {
  const w = world(['alpha']);
  await w.pass();
  assert.notEqual(w.guard.view('alpha'), null);
  w.states.set('alpha', 'not-indexed');
  await w.pass();
  assert.equal(w.guard.view('alpha'), null);
});

test('a launch that never came up counts as a relaunch too', async () => {
  const w = world(['alpha'], { aliveAfterLaunch: false });
  await runFor(w, 180);
  assert.equal(w.launches.length, RESTART_POLICY.maxRestarts);
  assert.equal(w.guard.view('alpha')?.gave_up, true);
});

test('relaunches in one pass stay staggered', async () => {
  const w = world(['a', 'b', 'c']);
  await w.pass();
  assert.deepEqual(w.launches, ['a', 'b', 'c']);
  assert.equal(w.sleeps.length, 2);
});
