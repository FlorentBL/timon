import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDecision, applyLogFile, applyServiceUpdate, parseUnitState, runnerLaunch, runUpgradeRunner, serviceLag, serviceLagMessage,
  unitExitCode, userManagerEnvironment, waitForUnit,
  type ApplyFacts, type RunnerInput, type RunnerLaunch, type UnitWatch,
} from './packaged-apply.js';
import { instanceId, packagedReleaseId } from './packaged-service.js';

const facts = (over: Partial<ApplyFacts> = {}): ApplyFacts => ({
  platform: 'linux', packaged: true, cliVersion: '0.1.6', daemonVersion: '0.1.4',
  activeRelease: packagedReleaseId('0.1.4'), serviceInstalled: true, ...over,
});

const input = (over: Partial<RunnerInput> = {}): RunnerInput => ({
  platform: 'linux', home: join(tmpdir(), 'timon-apply-home'), cliVersion: '0.1.6',
  execPath: join('/opt', 'Timon', 'timon'), installDir: join('/opt', 'Timon', 'resources', 'orchestrator'),
  daemonPort: 3010, appEnabled: true, appPort: 3110, path: '/usr/bin', now: 42, ...over,
});

test('a packaged CLI newer than its daemon reports the lag and the command to run', () => {
  const lag = serviceLag({ platform: 'linux', packaged: true, cliVersion: '0.1.6', daemonVersion: '0.1.4' });
  assert.deepEqual(lag, { version: '0.1.6', serviceOutdated: true, command: 'timon update apply' });
  assert.match(serviceLagMessage(lag!, '0.1.4'), /still runs 0\.1\.4.*`timon update apply`.*`timon update approve 0\.1\.6`/);
  assert.ok(serviceLag({ platform: 'darwin', packaged: true, cliVersion: '0.1.6', daemonVersion: '0.1.4' }));
});

test('no lag from the sources, on Windows, for the same or an older package, or without a version', () => {
  const base = { platform: 'linux' as const, packaged: true, cliVersion: '0.1.6', daemonVersion: '0.1.4' as unknown };
  assert.equal(serviceLag({ ...base, packaged: false }), null);
  assert.equal(serviceLag({ ...base, platform: 'win32' }), null);
  assert.equal(serviceLag({ ...base, daemonVersion: '0.1.6' }), null);
  assert.equal(serviceLag({ ...base, daemonVersion: '0.1.7' }), null);
  assert.equal(serviceLag({ ...base, daemonVersion: undefined }), null);
});

test('apply runs for a service left on the previous release, or whose daemon does not answer', () => {
  assert.deepEqual(applyDecision(facts()), { run: true });
  assert.deepEqual(applyDecision(facts({ daemonVersion: null })), { run: true });
  // An earlier `service install` marked the new release without restarting the daemon.
  assert.deepEqual(applyDecision(facts({ activeRelease: packagedReleaseId('0.1.6') })), { run: true });
  assert.deepEqual(applyDecision(facts({ platform: 'darwin' })), { run: true });
});

test('apply refuses what it cannot or must not move', () => {
  const refusal = (over: Partial<ApplyFacts>) => {
    const decision = applyDecision(facts(over));
    assert.equal(decision.run, false);
    return decision as { run: false; code: number; message: string };
  };
  assert.equal(refusal({ packaged: false }).code, 1);
  assert.match(refusal({ serviceInstalled: false }).message, /timon service install/);
  assert.match(refusal({ daemonVersion: '0.1.7' }).message, /newer than this package/);
  assert.equal(applyDecision(facts({ daemonVersion: '0.1.7', allowOlder: true })).run, true);
  const done = refusal({ daemonVersion: '0.1.6', activeRelease: packagedReleaseId('0.1.6') });
  assert.equal(done.code, 0);
  assert.match(done.message, /already runs Timon 0\.1\.6/);
  // Windows: nothing left behind, and nothing broken either.
  const windows = refusal({ platform: 'win32' });
  assert.equal(windows.code, 0);
  assert.match(windows.message, /timon service start/);
});

test('linux: the runner gets a transient unit of its own, with the desktop upgrade environment', () => {
  const launch = runnerLaunch(input());
  assert.equal(launch.command, 'systemd-run');
  assert.equal(launch.detached, false);
  const home = input().home;
  assert.ok(launch.args.includes(`--unit=timon-update-${instanceId(home)}-42`));
  assert.equal(launch.unit, `timon-update-${instanceId(home)}-42.service`);
  assert.ok(launch.args.includes(`--property=StandardOutput=append:${applyLogFile(home)}`));
  for (const env of ['TIMON_DESKTOP_UPGRADE=1', 'TIMON_DESKTOP_EMBEDDED=1', 'TIMON_DESKTOP_SERVICE=0',
    'TIMON_DESKTOP_VERSION=0.1.6', `TIMON_HOME=${home}`, 'PORT=3010', 'TIMON_APP_PORT=3110', 'TIMON_APP_ENABLED=1',
    'ELECTRON_RUN_AS_NODE=1', 'PATH=/usr/bin']) {
    assert.ok(launch.args.includes(`--setenv=${env}`), env);
  }
  assert.deepEqual(launch.args.slice(-2), [input().execPath, join(input().installDir, 'dist', 'host', 'packaged-upgrade-runner.js')]);
});

test('macOS: the runner is the package executable in a session of its own', () => {
  const launch = runnerLaunch(input({ platform: 'darwin' }));
  assert.equal(launch.command, input().execPath);
  assert.equal(launch.detached, true);
  assert.equal(launch.env.TIMON_DESKTOP_UPGRADE, '1');
  assert.equal(launch.env.TIMON_DESKTOP_VERSION, '0.1.6');
});

test('a successful run names the next step; a failed one says the data were left alone', async () => {
  let launched: RunnerLaunch | null = null;
  const ok = await applyServiceUpdate(facts(), input(), async (launch) => {
    launched = launch;
    return { code: 0, output: 'service installed (timon-desktop-x)\n    at stack\n' };
  });
  assert.ok(launched);
  assert.equal(ok.code, 0);
  assert.deepEqual(ok.lines.slice(0, 1), ['service installed (timon-desktop-x)']);
  assert.match(ok.lines.join('\n'), /timon update approve 0\.1\.6/);

  const failed = await applyServiceUpdate(facts(), input(), async () => ({ code: 1, output: 'the new release of the service did not answer. The previous service was restored.\n' }));
  assert.equal(failed.code, 1);
  assert.match(failed.lines.join('\n'), /previous service was restored[\s\S]*were not modified/);

  let ran = false;
  const refused = await applyServiceUpdate(facts({ serviceInstalled: false }), input(), async () => { ran = true; return { code: 0, output: '' }; });
  assert.equal(ran, false);
  assert.equal(refused.code, 1);
});

test('the runner output is read back from its log file', async () => {
  const home = mkdtempSync(join(tmpdir(), 'timon-apply-'));
  try {
    const launch: RunnerLaunch = {
      command: process.execPath, args: ['-e', 'console.log("moved"); console.error("warned"); process.exitCode = 2'],
      env: process.env, logFile: applyLogFile(home), detached: true,
    };
    const outcome = await runUpgradeRunner(launch);
    assert.equal(outcome.code, 2);
    assert.match(outcome.output, /moved/);
    assert.match(outcome.output, /warned/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('what the launcher itself prints when it refuses is kept, in the outcome and in the log file', async () => {
  const home = mkdtempSync(join(tmpdir(), 'timon-apply-'));
  try {
    const outcome = await runUpgradeRunner({
      command: process.execPath, args: ['-e', 'console.error("Unknown assignment"); process.exitCode = 1'],
      env: process.env, logFile: applyLogFile(home), detached: false,
    });
    assert.equal(outcome.code, 1);
    assert.match(outcome.output, /Unknown assignment/);
    // `Details: <log file>` must lead somewhere: the file was left empty (Debian 13, 12/12/2026).
    assert.match(readFileSync(applyLogFile(home), 'utf8'), /Unknown assignment/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('linux: the runner is not launched with --wait or --collect, which need the D-Bus user bus or lose the exit status', () => {
  const launch = runnerLaunch(input());
  assert.equal(launch.args.includes('--wait'), false);
  assert.equal(launch.args.includes('--collect'), false);
});

test('linux: XDG_RUNTIME_DIR is given back to systemd-run when the session lacks it, and kept when it has it', () => {
  const missing = runnerLaunch(input({ env: { PATH: '/usr/bin' }, uid: 1000 }));
  assert.equal(missing.env.XDG_RUNTIME_DIR, '/run/user/1000');
  assert.equal(missing.env.PATH, '/usr/bin');
  const present = runnerLaunch(input({ env: { XDG_RUNTIME_DIR: '/custom/run' }, uid: 1000 }));
  assert.equal(present.env.XDG_RUNTIME_DIR, '/custom/run');
  assert.equal(userManagerEnvironment({}, null).XDG_RUNTIME_DIR, undefined);
});

test('the unit state says when the runner ended, and how', () => {
  const state = (text: string) => unitExitCode(parseUnitState(text));
  assert.equal(state('LoadState=loaded\nActiveState=active\nResult=success\nExecMainStatus=0\n'), null);
  assert.equal(state('LoadState=loaded\nActiveState=activating\nResult=success\nExecMainStatus=0\n'), null);
  // A unit that ended well is unloaded at once.
  assert.equal(state('Result=success\nExecMainStatus=0\nLoadState=not-found\nActiveState=inactive\n'), 0);
  assert.equal(state('LoadState=loaded\nActiveState=failed\nResult=exit-code\nExecMainStatus=3\n'), 3);
  assert.equal(state('LoadState=loaded\nActiveState=failed\nResult=signal\nExecMainStatus=0\n'), 1);
  assert.equal(state('LoadState=loaded\nActiveState=inactive\nResult=success\nExecMainStatus=0\n'), 0);
});

type Call = string[];
const fakeWatch = (answers: Array<{ code: number; stdout?: string; stderr?: string }>, calls: Call[]): UnitWatch => ({
  systemctl: async (args) => {
    calls.push(args);
    if (args[0] === 'reset-failed') return { code: 0, stdout: '', stderr: '' };
    const next = answers.shift() ?? { code: 0, stdout: 'LoadState=not-found\nActiveState=inactive\n' };
    return { code: next.code, stdout: next.stdout ?? '', stderr: next.stderr ?? '' };
  },
  sleep: async () => {},
});

test('the CLI follows the unit until it fails, returns its exit status and resets it', async () => {
  const calls: Call[] = [];
  const outcome = await waitForUnit('timon-update-x.service', fakeWatch([
    { code: 0, stdout: 'LoadState=loaded\nActiveState=active\nResult=success\nExecMainStatus=0\n' },
    { code: 0, stdout: 'LoadState=loaded\nActiveState=failed\nResult=exit-code\nExecMainStatus=2\n' },
  ], calls));
  assert.deepEqual(outcome, { code: 2, error: '' });
  assert.deepEqual(calls.at(-1), ['reset-failed', 'timon-update-x.service']);
  assert.equal(calls.filter((args) => args[0] === 'show').length, 2);
});

test('a unit that cannot be followed ends the wait with the reason', async () => {
  const outcome = await waitForUnit('timon-update-x.service', { ...fakeWatch(Array.from({ length: 5 }, () => ({ code: 1, stderr: 'Failed to connect to bus' })), []), maxMisses: 3 });
  assert.equal(outcome.code, 1);
  assert.match(outcome.error, /could not be followed: Failed to connect to bus/);
});

/**
 * Debian 13 right after the package installed `dbus-user-session`: the user
 * manager answers on `$XDG_RUNTIME_DIR/systemd/private`, there is no
 * `$XDG_RUNTIME_DIR/bus` yet, and `systemd-run --wait` insists on the bus.
 */
const FAKE_SYSTEMD_RUN = `
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const dir = process.env.XDG_RUNTIME_DIR;
const needsBus = process.argv.includes('--wait');
const socket = dir && join(dir, needsBus ? 'bus' : join('systemd', 'private'));
if (!socket || !existsSync(socket)) {
  console.error('Failed to connect to user scope bus via local transport: No such file or directory');
  process.exit(1);
}
`;

test('linux: the runner starts and is followed where the user bus is missing but the manager answers', async () => {
  const home = mkdtempSync(join(tmpdir(), 'timon-apply-'));
  try {
    const runtime = join(home, 'run-user');
    mkdirSync(join(runtime, 'systemd'), { recursive: true });
    writeFileSync(join(runtime, 'systemd', 'private'), '');
    const launch = runnerLaunch(input({ home, env: { PATH: process.env.PATH }, uid: 1000 }));
    // The environment Debian's SSH session had, apart from where its runtime directory lives.
    const env = { ...launch.env, XDG_RUNTIME_DIR: runtime };
    const fake: RunnerLaunch = { ...launch, command: process.execPath, args: ['-e', FAKE_SYSTEMD_RUN, '--', ...launch.args], env };
    const calls: Call[] = [];
    const outcome = await runUpgradeRunner(fake, fakeWatch([
      { code: 0, stdout: 'LoadState=loaded\nActiveState=active\nResult=success\nExecMainStatus=0\n' },
    ], calls));
    assert.equal(outcome.code, 0, outcome.output);
    assert.ok(calls.some((args) => args[0] === 'show' && args[1] === launch.unit));

    // The launch this replaces fails there, and now says so in the log.
    const withWait: RunnerLaunch = { ...fake, args: ['-e', FAKE_SYSTEMD_RUN, '--', '--wait', ...launch.args] };
    const refused = await runUpgradeRunner(withWait, fakeWatch([], []));
    assert.equal(refused.code, 1);
    assert.match(readFileSync(applyLogFile(home), 'utf8'), /user scope bus/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
