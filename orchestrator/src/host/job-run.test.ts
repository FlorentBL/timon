/**
 * The Windows job launcher, seen from the daemon: where it is looked for, the
 * command line it is handed (the program must receive what a direct spawn
 * would give it), and the one-time check that it runs here.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-job-run-'));
const {
  JOB_RUN_EXIT, MISSION_JOB_PREFIX, findJobRun, forgetMissionJobsForTest, holdMissionJob, jobRunArgs, jobRunCandidates, jobRunSetupFailed,
  jobRunSpawn, missionJobName, quoteWindowsArg, releaseMissionJob, setJobRunForTest, usableJobRun, watchJobRunLaunch, windowsCommandLine,
} = await import('./job-run.js');

test('the launcher is looked for in the signed release first, then in the build folder of a checkout', () => {
  const root = join('/opt', 'timon', 'orchestrator');
  assert.deepEqual(jobRunCandidates(root, 'x64'), [
    join(root, 'native', 'timon-job-run.exe'),
    join(root, '..', 'native', 'timon-job-run', 'build', 'win32-x64', 'timon-job-run.exe'),
  ]);
  const seen: string[] = [];
  const exists = (file: string) => { seen.push(file); return file.includes('build'); };
  assert.equal(findJobRun({ platform: 'win32', orchestratorRoot: root, arch: 'arm64', exists }), jobRunCandidates(root, 'arm64')[1]);
  assert.equal(seen.length, 2);
  assert.equal(findJobRun({ platform: 'win32', orchestratorRoot: root, exists: () => false }), null);
  for (const platform of ['linux', 'darwin'] as const) assert.equal(findJobRun({ platform, orchestratorRoot: root, exists: () => true }), null);
});

test('an argument is quoted only when it must be, the way the C runtime reads it back', () => {
  const cases: Array<[string, string]> = [
    ['plain', 'plain'],
    ['', '""'],
    ['with space', '"with space"'],
    ['tab\there', '"tab\there"'],
    ['C:\\Program Files\\x', '"C:\\Program Files\\x"'],
    ['C:\\path\\no-space\\', 'C:\\path\\no-space\\'],
    ['trail space\\', '"trail space\\\\"'],
    ['a"quote', '"a\\"quote"'],
    ['back\\"slash', '"back\\\\\\"slash"'],
    ['two\\\\"q', '"two\\\\\\\\\\"q"'],
    ['%PATH%', '%PATH%'],
    ['^&|<>', '^&|<>'],
    ['\u00e9 \u4e2d', '"\u00e9 \u4e2d"'],
  ];
  for (const [arg, quoted] of cases) assert.equal(quoteWindowsArg(arg), quoted, JSON.stringify(arg));
});

test('the command line: the program first, quoted, or joined as is for a verbatim launch', () => {
  assert.equal(windowsCommandLine('C:\\Program Files\\Git\\cmd\\git.exe', ['worktree', 'add', 'C:\\a b'], false),
    '"C:\\Program Files\\Git\\cmd\\git.exe" worktree add "C:\\a b"');
  // An npm shim through cmd.exe (windows-shell.ts): its line is already built.
  assert.equal(windowsCommandLine('C:\\Windows\\system32\\cmd.exe', ['/d', '/s', '/c', '"C:\\x\\codex.cmd ^"--version^""'], true),
    'C:\\Windows\\system32\\cmd.exe /d /s /c "C:\\x\\codex.cmd ^"--version^""');
  assert.deepEqual(jobRunArgs('C:\\bin\\x.exe', ['a b'], false), ['--', 'C:\\bin\\x.exe', 'C:\\bin\\x.exe "a b"']);
});

test('a spawn through the launcher: the program and its line as arguments, the caller\'s options kept', () => {
  const calls: Array<{ file: string; args: readonly string[]; opts: SpawnOptions }> = [];
  const start = (file: string, args: readonly string[], opts: SpawnOptions) => { calls.push({ file, args, opts }); return {} as ChildProcess; };
  const spawn = jobRunSpawn('C:\\T\\timon-job-run.exe', start);
  spawn('C:\\Windows\\system32\\cmd.exe', ['/d', '/s', '/c', '"x.cmd"'], { cwd: 'C:\\w', env: { A: '1' }, windowsVerbatimArguments: true, windowsHide: true });
  assert.deepEqual(calls[0], {
    file: 'C:\\T\\timon-job-run.exe',
    args: ['--', 'C:\\Windows\\system32\\cmd.exe', 'C:\\Windows\\system32\\cmd.exe /d /s /c "x.cmd"'],
    // Verbatim was for the program's line, already built: the launcher's own arguments are quoted.
    opts: { cwd: 'C:\\w', env: { A: '1' }, windowsHide: true },
  });
  // A relative name would be searched for, from the caller's folder first: never through the launcher.
  spawn('cmd.exe', ['/c', 'ver'], { windowsVerbatimArguments: true });
  assert.deepEqual(calls[1], { file: 'cmd.exe', args: ['/c', 'ver'], opts: { windowsVerbatimArguments: true } });
});

test('only the launcher\'s own setup failure counts as one: its code and its line', () => {
  assert.equal(jobRunSetupFailed(JOB_RUN_EXIT.setup, 'timon-job-run: AssignProcessToJobObject failed (error 5)\n'), true);
  assert.equal(jobRunSetupFailed(JOB_RUN_EXIT.setup, 'fatal: something else\n'), false);
  assert.equal(jobRunSetupFailed(JOB_RUN_EXIT.startFailed, 'timon-job-run: CreateProcess failed (error 2)\n'), false);
  assert.equal(jobRunSetupFailed(0, ''), false);
});

test('the launcher is checked once per process, and each way of going without it is said once', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  t.after(() => setJobRunForTest(null));
  const deadline = () => Date.now() + 5_000;

  setJobRunForTest(() => null);
  assert.equal(await usableJobRun(deadline()), null);
  assert.equal(await usableJobRun(deadline()), null);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0]!.arguments[0]), /timon-job-run\.exe not found/);

  let probes = 0;
  setJobRunForTest(() => 'C:\\T\\timon-job-run.exe', async () => { probes++; return null; });
  assert.equal(await usableJobRun(deadline()), 'C:\\T\\timon-job-run.exe');
  assert.equal(await usableJobRun(deadline()), 'C:\\T\\timon-job-run.exe');
  assert.equal(probes, 1);
  assert.equal(warn.mock.callCount(), 1);

  setJobRunForTest(() => 'C:\\T\\timon-job-run.exe', async () => 'spawn UNKNOWN');
  assert.equal(await usableJobRun(deadline()), null);
  assert.equal(await usableJobRun(deadline()), null);
  assert.equal(warn.mock.callCount(), 2);
  assert.match(String(warn.mock.calls[1]!.arguments[0]), /does not run \(spawn UNKNOWN\)/);
});

test('a probe that does not answer costs at most half of what is left, then the call goes without it', async (t) => {
  t.after(() => setJobRunForTest(null));
  setJobRunForTest(() => 'C:\\T\\timon-job-run.exe', () => new Promise(() => {}));
  const started = Date.now();
  assert.equal(await usableJobRun(started + 400), null);
  const took = Date.now() - started;
  assert.ok(took >= 150 && took < 350, `waited ${took} ms`);
});

/** A stand-in for a launcher: a real process with real pipes that answers `code` and writes `stderr`. */
function standIn(code: number, stderr: string): ChildProcess {
  return spawn(process.execPath, ['-e', `process.stderr.write(${JSON.stringify(stderr)}, () => process.exit(${code}))`], { stdio: ['ignore', 'pipe', 'pipe'] });
}
const exited = (proc: ChildProcess) => new Promise<void>((resolve) => { proc.once('close', () => resolve()); });

test('a mission whose launcher refused its job drops the launcher for the next launches (#523)', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  t.after(() => setJobRunForTest(null));
  setJobRunForTest(() => 'C:\\T\\timon-job-run.exe', async () => null);
  const deadline = () => Date.now() + 5_000;
  assert.equal(await usableJobRun(deadline()), 'C:\\T\\timon-job-run.exe');

  // A CLI that fails for its own reasons, even with code 125, is not the launcher's refusal.
  const stranger = standIn(JOB_RUN_EXIT.setup, 'fatal: not the launcher\n');
  watchJobRunLaunch(stranger);
  await exited(stranger);
  assert.equal(await usableJobRun(deadline()), 'C:\\T\\timon-job-run.exe');

  const refused = standIn(JOB_RUN_EXIT.setup, 'timon-job-run: AssignProcessToJobObject failed (error 5)\n');
  watchJobRunLaunch(refused);
  await exited(refused);
  assert.equal(await usableJobRun(deadline()), null);
  assert.match(String(warn.mock.calls.at(-1)!.arguments[0]), /AssignProcessToJobObject failed \(error 5\)/);
});

test('a mission CLI that ends cleanly keeps the launcher', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.after(() => setJobRunForTest(null));
  setJobRunForTest(() => 'C:\\T\\timon-job-run.exe', async () => null);
  const ok = standIn(0, '');
  watchJobRunLaunch(ok);
  await exited(ok);
  assert.equal(await usableJobRun(Date.now() + 5_000), 'C:\\T\\timon-job-run.exe');
});

test('the CLI of a mission is started through the launcher on Windows, and its stop ends the job', () => {
  // `agent.ts` is too large to launch from a test: the guard reads the one call that starts a mission's CLI.
  const agent = readFileSync(new URL('../agent.ts', import.meta.url), 'utf8');
  const call = /const proc = host\.spawn\(launch\.cmd, launch\.args, \{[\s\S]*?\}\) as ChildProcessWithoutNullStreams;/.exec(agent);
  assert.ok(call, 'the spawn of a mission CLI');
  assert.match(call[0], /\.\.\.\(jobRun \? \{ jobRun \} : \{\}\)/);
  assert.match(agent, /host\.platform === 'win32' \? await usableJobRun\(/);
  assert.match(agent, /if \(jobRun\) watchJobRunLaunch\(proc\);/);
});

test('a turn joins the mission\'s job when it is given one: the launcher then leaves the job to its holder', () => {
  assert.deepEqual(jobRunArgs('C:\\bin\\x.exe', ['a'], false, 'Local\\timon-mission-m-ab'),
    ['--join', 'Local\\timon-mission-m-ab', '--', 'C:\\bin\\x.exe', 'C:\\bin\\x.exe a']);
  const calls: string[][] = [];
  const start = (_file: string, args: readonly string[]) => { calls.push([...args]); return {} as ChildProcess; };
  jobRunSpawn('C:\\T\\timon-job-run.exe', start, 'Local\\timon-mission-m-ab')('C:\\bin\\x.exe', [], {});
  assert.deepEqual(calls[0], ['--join', 'Local\\timon-mission-m-ab', '--', 'C:\\bin\\x.exe', 'C:\\bin\\x.exe']);
  // A refusal to join (the job is gone) is not the machine refusing jobs: the launcher stays in use.
  assert.equal(jobRunSetupFailed(JOB_RUN_EXIT.noJob, 'timon-job-run: OpenJobObject failed (error 2)\n'), false);
});

test('a job name is made of the launcher\'s prefix and letters, digits, - and _ only', () => {
  const name = missionJobName('b52f9c8f-a98f/..\\x y', () => 'beef');
  assert.ok(name.startsWith(MISSION_JOB_PREFIX));
  assert.match(name.slice(MISSION_JOB_PREFIX.length), /^[A-Za-z0-9_-]+$/);
  assert.notEqual(missionJobName('m'), missionJobName('m'));
});

/** A stand-in for the holder: says it is ready, then lives until its stdin closes, as `timon-job-run --hold` does. */
const holderStandIn = (calls: string[][] = []) => (_file: string, args: readonly string[], opts: SpawnOptions): ChildProcess => {
  calls.push([...args]);
  return spawn(process.execPath, ['-e', 'process.stdout.write("ready\\n"); process.stdin.resume(); process.stdin.on("end", () => process.exit(0));'], { ...opts, windowsHide: undefined });
};
const alive = (proc: ChildProcess) => proc.exitCode === null && proc.signalCode === null;

test('the mission\'s job is held once, shared by its turns, and ended with the mission', async (t) => {
  t.after(forgetMissionJobsForTest);
  const holders: ChildProcess[] = [];
  const calls: string[][] = [];
  const start = holderStandIn(calls);
  const wrapped = (file: string, args: readonly string[], opts: SpawnOptions) => { const p = start(file, args, opts); holders.push(p); return p; };
  const first = await holdMissionJob('C:\\T\\timon-job-run.exe', 'mission-1', { start: wrapped, name: 'Local\\timon-mission-mission-1-aa' });
  const second = await holdMissionJob('C:\\T\\timon-job-run.exe', 'mission-1', { start: wrapped });
  assert.equal(first, 'Local\\timon-mission-mission-1-aa');
  assert.equal(second, first);
  assert.equal(holders.length, 1);
  assert.deepEqual(calls, [['--hold', first!]]);
  assert.ok(alive(holders[0]!));

  // Another mission has a job of its own.
  const other = await holdMissionJob('C:\\T\\timon-job-run.exe', 'mission-2', { start: wrapped });
  assert.notEqual(other, first);
  assert.equal(holders.length, 2);

  releaseMissionJob('mission-1');
  await exited(holders[0]!);
  assert.ok(!alive(holders[0]!));
  assert.ok(alive(holders[1]!));
  releaseMissionJob('mission-2');
  await exited(holders[1]!);
  // A mission that never had a job: nothing to do.
  releaseMissionJob('mission-3');
});

test('a holder that cannot start leaves the turn to a job of its own, and says so', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  t.after(forgetMissionJobsForTest);
  const refusing = (_file: string, _args: readonly string[], opts: SpawnOptions) =>
    spawn(process.execPath, ['-e', `process.stderr.write("timon-job-run: CreateJobObject failed (error 5)\\n", () => process.exit(125))`], opts);
  assert.equal(await holdMissionJob('C:\\T\\timon-job-run.exe', 'mission-x', { start: refusing }), null);
  assert.match(String(warn.mock.calls[0]!.arguments[0]), /CreateJobObject failed \(error 5\)/);
  // Not kept: the next turn tries again.
  const calls: string[][] = [];
  const name = await holdMissionJob('C:\\T\\timon-job-run.exe', 'mission-x', { start: holderStandIn(calls) });
  assert.ok(name);
  releaseMissionJob('mission-x');

  const silent = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(await holdMissionJob('C:\\T\\timon-job-run.exe', 'mission-y', { start: silent, readyMs: 150 }), null);
  assert.match(String(warn.mock.calls.at(-1)!.arguments[0]), /late/);
});

test('a holder killed from outside is replaced by a new job at the next turn', async (t) => {
  t.after(forgetMissionJobsForTest);
  const holders: ChildProcess[] = [];
  const start = (file: string, args: readonly string[], opts: SpawnOptions) => { const p = holderStandIn()(file, args, opts); holders.push(p); return p; };
  const first = await holdMissionJob('C:\\T\\timon-job-run.exe', 'mission-z', { start });
  holders[0]!.kill();
  await exited(holders[0]!);
  const second = await holdMissionJob('C:\\T\\timon-job-run.exe', 'mission-z', { start });
  assert.notEqual(second, first);
  assert.equal(holders.length, 2);
  releaseMissionJob('mission-z');
  await exited(holders[1]!);
});

test('only a one-process-per-turn mission joins the mission\'s job, and its end releases it', () => {
  const agent = readFileSync(new URL('../agent.ts', import.meta.url), 'utf8');
  assert.match(agent, /const jobJoin = jobRun && !backend\.persistentProcess \? await holdMissionJob\(jobRun, missionId\) : null;/);
  assert.match(agent, /\.\.\.\(jobRun && jobJoin \? \{ jobJoin \} : \{\}\)/);
  const end = /function endMissionLeftovers\([\s\S]*?\n\}/.exec(agent);
  assert.ok(end, 'endMissionLeftovers');
  assert.match(end[0], /releaseMissionJob\(missionId\);\n  if \(!exited\.leftoverMark\) return;/);
});
