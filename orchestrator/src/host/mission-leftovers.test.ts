/**
 * `mission-leftovers` (#232): the parsers on fixed text, then end to end on the
 * real OS (macOS and Linux) with a fake CLI that starts a child and a detached
 * grandchild, which outlive it. No backend is involved.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-mission-leftovers-'));
const {
  endMarkedProcesses, leftoverOpsFor, markOfEnviron, markPrefix, MISSION_MARK, missionMarkPrefix, missionOfMark,
  newMissionMark, parseMarkedPs,
} = await import('./mission-leftovers.js');
const { getHost } = await import('./index.js');

const posix = process.platform !== 'win32';
const work = mkdtempSync(join(tmpdir(), 'timon-leftovers-work-'));

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (cond: () => boolean, ms = 8_000): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (cond()) return true; await new Promise((r) => setTimeout(r, 50)); }
  return cond();
};

/** The grandchild ignores SIGTERM, to exercise the SIGKILL that follows the grace. */
const GRANDCHILD = `process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`;
const CHILD = (file: string) => `
const { spawn } = require('node:child_process');
const g = spawn(process.execPath, ['-e', ${JSON.stringify(GRANDCHILD)}], { detached: true, stdio: 'ignore' });
require('node:fs').writeFileSync(${JSON.stringify(file)}, String(g.pid));
g.unref();
setInterval(() => {}, 1000);`;
const CLI = (file: string, exitAtOnce: boolean) => `
const { spawn } = require('node:child_process');
const c = spawn(process.execPath, ['-e', ${JSON.stringify(CHILD(`${file}.grand`))}], { stdio: 'ignore' });
require('node:fs').writeFileSync(${JSON.stringify(file)}, String(c.pid));
c.unref();
${exitAtOnce ? 'setTimeout(() => process.exit(0), 300);' : 'setInterval(() => {}, 1000);'}`;

type Mission = { cli: number; child: number; grandchild: number; all: number[]; mark: string };

/** `0` and `-n` address whole process groups, ours included, and `1` is init: none is ever signalled. */
const isPid = (pid: number): boolean => Number.isInteger(pid) && pid > 1;
/** `0` until the file holds a pid: it can exist before its content is written. */
const readPid = (file: string): number => {
  try { const pid = Number(readFileSync(file, 'utf8')); return isPid(pid) ? pid : 0; } catch { return 0; }
};

/** A fake CLI carrying `mark`, with what it started; resolves once all three pids are known. */
async function launch(mark: string, name: string, exitAtOnce = true): Promise<Mission> {
  const file = join(work, name);
  const cli = spawn(process.execPath, ['-e', CLI(file, exitAtOnce)], { env: { ...process.env, [MISSION_MARK]: mark }, stdio: 'ignore' });
  cli.unref();
  const pids = () => [cli.pid ?? 0, readPid(file), readPid(`${file}.grand`)] as const;
  try {
    assert.ok(await until(() => pids().every(isPid)), 'the fake CLI started its children');
    const [cliPid, child, grandchild] = pids();
    if (exitAtOnce) assert.ok(await until(() => !alive(cliPid)), 'the CLI exits by itself');
    const mission = { cli: cliPid, child, grandchild, all: [cliPid, child, grandchild], mark };
    launched.push(mission);
    return mission;
  } catch (err) {
    // The caller's `finally` is not reached yet: stop this launch and the ones made before it.
    reap({ all: [...pids()] }, ...launched);
    throw err;
  }
}

const reap = (...ms: Pick<Mission, 'all'>[]) => {
  for (const m of ms) {
    for (const pid of m.all.filter(isPid)) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    // Forget it: a later failed launch must not signal pids the system may have handed out again.
    const at = launched.findIndex((l) => l === m);
    if (at !== -1) launched.splice(at, 1);
  }
};

/**
 * The real signals and grace on real processes, over a list built from what the test launched: the
 * process table is the one thing a restricted runner may refuse (`ps`), and it has its own test below.
 */
const launched: Mission[] = [];
const ops = () => ({
  ...leftoverOpsFor(getHost()),
  graceMs: 1_000,
  list: async () => launched.flatMap((m) => m.all.filter(alive).map((pid) => ({ pid, value: m.mark }))),
});

test('marks name the instance, the mission and the launch, without whitespace', () => {
  const a = newMissionMark('mission-1');
  const b = newMissionMark('mission-1');
  assert.notEqual(a, b);
  assert.ok(a.startsWith(missionMarkPrefix('mission-1')) && a.startsWith(markPrefix()));
  assert.equal(missionOfMark(a), 'mission-1');
  assert.doesNotMatch(newMissionMark('a b/c'), /\s/);
  // `mission-1` is not a prefix of `mission-10`: the dot ends the id.
  assert.ok(!newMissionMark('mission-10').startsWith(missionMarkPrefix('mission-1')));
});

test('parseMarkedPs and markOfEnviron read the mark and nothing else', () => {
  const ps = [
    `  101 node test.js FOO=1 ${MISSION_MARK}=abc.m1.xyz PATH=/bin`,
    '  102 sleep 100 HOME=/h',
    `  103 grep ${MISSION_MARK}=`,
    'garbage line',
  ].join('\n');
  assert.deepEqual(parseMarkedPs(ps), [{ pid: 101, value: 'abc.m1.xyz' }]);
  assert.equal(markOfEnviron(`A=1\0${MISSION_MARK}=abc.m1.xyz\0B=2`), 'abc.m1.xyz');
  assert.equal(markOfEnviron('A=1\0B=2'), null);
});

test('ends a child and a detached grandchild a finished CLI left behind', { skip: !posix }, async () => {
  const mark = newMissionMark('m-ended');
  const m = await launch(mark, 'ended');
  try {
    assert.ok(alive(m.child) && alive(m.grandchild), 'they outlive their CLI');
    const ended = await endMarkedProcesses(ops(), (v) => v.startsWith(missionMarkPrefix('m-ended')));
    assert.equal(ended.get('m-ended'), 2);
    assert.ok(await until(() => !alive(m.child) && !alive(m.grandchild)), 'child and SIGTERM-proof grandchild are gone');
  } finally { reap(m); }
});

test('never touches another mission, nor the unmarked', { skip: !posix }, async () => {
  const a = await launch(newMissionMark('m-a'), 'a');
  const b = await launch(newMissionMark('m-b'), 'b');
  try {
    await endMarkedProcesses(ops(), (v) => v.startsWith(missionMarkPrefix('m-a')));
    assert.ok(await until(() => !alive(a.child) && !alive(a.grandchild)));
    assert.ok(alive(b.child) && alive(b.grandchild), 'the other mission is still running');
    assert.ok(alive(process.pid), 'nor this process');
  } finally { reap(a, b); }
});

test('background work of a mission that is still alive is kept, a finished launch of it is not', { skip: !posix }, async () => {
  const resumedMark = newMissionMark('m-resumed');
  const earlier = await launch(newMissionMark('m-resumed'), 'earlier');
  const resumed = await launch(resumedMark, 'resumed', false);
  try {
    // What `endMissionLeftovers` asks: every launch of the mission but the live one.
    await endMarkedProcesses(ops(), (v) => v.startsWith(missionMarkPrefix('m-resumed')) && v !== resumedMark);
    assert.ok(await until(() => !alive(earlier.child) && !alive(earlier.grandchild)));
    assert.ok(alive(resumed.cli) && alive(resumed.child) && alive(resumed.grandchild), 'the live launch keeps its work');
  } finally { reap(earlier, resumed); }
});

test('the boot sweep ends the marks of the instance whose launch is not live, and no foreign instance', { skip: !posix }, async () => {
  const liveMark = newMissionMark('m-live');
  const dead = await launch(newMissionMark('m-dead'), 'dead');
  const live = await launch(liveMark, 'live', false);
  const foreign = await launch(`ffffffff.m-foreign.${'0'.repeat(12)}`, 'foreign');
  try {
    const ended = await endMarkedProcesses(ops(), (v) => v.startsWith(markPrefix()) && v !== liveMark);
    assert.deepEqual([...ended.keys()], ['m-dead']);
    assert.ok(await until(() => !alive(dead.child) && !alive(dead.grandchild)));
    assert.ok(alive(live.child) && alive(foreign.child), 'a live launch and another instance are left alone');
  } finally { reap(dead, live, foreign); }
});

test('nothing marked, nothing signalled', async () => {
  const signalled: number[] = [];
  const ended = await endMarkedProcesses({
    list: async () => [{ pid: 4242, value: 'other.m.x' }, { pid: process.pid, value: `${markPrefix()}m.x` }, { pid: 1, value: `${markPrefix()}m.x` }],
    signal: (pid) => { signalled.push(pid); }, wait: async () => {}, self: [process.pid],
  }, (v) => v.startsWith(markPrefix()));
  assert.equal(ended.size, 0);
  assert.deepEqual(signalled, [], 'not the daemon itself, not init, not a foreign mark');
});

test('the mission mark is not the exec-tree mark', () => {
  assert.notEqual(MISSION_MARK, 'TIMON_EXEC_TREE_MARK');
});

/** `ps -E` may be refused by a sandboxed runner; skipped there, run on a normal machine and in CI. */
const psUsable = posix && (() => { try { return spawnSync('ps', ['-E', '-x', '-o', 'pid=,command=']).status === 0; } catch { return false; } })();

test('the real process table finds a marked process and ends it', { skip: !psUsable }, async () => {
  const m = await launch(newMissionMark('m-real'), 'real');
  try {
    const found = await leftoverOpsFor(getHost()).list();
    assert.ok(found.some((p) => p.pid === m.child && p.value === m.mark), 'the child is found by its mark');
    const ended = await endMarkedProcesses({ ...leftoverOpsFor(getHost()), graceMs: 1_000 }, (v) => v === m.mark);
    assert.equal(ended.get('m-real'), 2);
    assert.ok(await until(() => !alive(m.child) && !alive(m.grandchild)));
  } finally { reap(m); }
});
