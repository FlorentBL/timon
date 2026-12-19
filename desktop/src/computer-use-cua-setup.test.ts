// Cua Driver installation, update and permissions, against a scripted CLI. No real installer runs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CuaError, type CuaDeps } from './computer-use-cua.js';
import { cuaEngineProblem, cuaInstallerCommand, cuaProblemSentence, grantCuaPermissions, installCua, readCuaSetup, readUpdate, summariseCuaSetup, updateCua } from './computer-use-cua-setup.js';

const BIN = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';

function fake(options: { installed?: boolean; platform?: NodeJS.Platform; version?: string; update?: boolean; ax?: boolean; screen?: boolean; installerWorks?: boolean } = {}) {
  const state = { installed: options.installed ?? true, telemetry: options.installed === false ? 'enabled' : 'disabled', runs: [] as Array<{ cmd: string; env?: NodeJS.ProcessEnv }> };
  const deps: CuaDeps = {
    environment: { platform: options.platform ?? 'darwin', home: '/Users/x', env: { TIMON_CUA_DRIVER: BIN }, exists: (p) => state.installed && p === BIN },
    run: async (bin, args, _t, env) => {
      state.runs.push({ cmd: `${bin} ${args.join(' ')}`, env });
      if (bin === '/bin/bash' || bin === 'powershell.exe') { if (options.installerWorks ?? true) state.installed = true; return { code: (options.installerWorks ?? true) ? 0 : 1, stdout: '' }; }
      if (args[0] === '--version') return { code: 0, stdout: `cua-driver ${options.version ?? '0.73.7'}` };
      if (args[0] === 'telemetry' && args[1] === 'disable') { state.telemetry = 'disabled'; return { code: 0, stdout: '' }; }
      if (args[0] === 'telemetry') return { code: 0, stdout: `Telemetry: ${state.telemetry} (source: persisted)` };
      if (args[0] === 'check-update') return { code: 0, stdout: JSON.stringify({ update_available: options.update ?? false, latest_version: '0.74.0' }) };
      if (args[0] === 'permissions' && args[1] === 'status') return { code: 0, stdout: JSON.stringify({ accessibility: options.ax ?? true, screen_recording: options.screen ?? true, daemon_running: true, source: { responsible_bundle_id: 'com.trycua.driver' } }) };
      return { code: 0, stdout: '' };
    },
    startDaemon: () => {},
    launchApp: async () => true,
    ensurePrivateDir: () => {},
    request: async () => '',
    sleep: async () => {},
  };
  return { deps, state };
}

test('reads the whole setup state without changing anything', async () => {
  const f = fake({ update: true, screen: false });
  const s = await readCuaSetup(f.deps);
  assert.equal(s.installed, true);
  assert.equal(s.version, '0.73.7');
  assert.equal(s.updateAvailable, true);
  assert.equal(s.latestVersion, '0.74.0');
  assert.equal(s.permissions?.screenRecording, false);
  assert.ok(!f.state.runs.some((r) => /telemetry disable|update --apply|permissions grant/.test(r.cmd)));
  assert.equal(summariseCuaSetup(s, 'darwin').ready, false);
  assert.equal((await readCuaSetup(fake({ installed: false }).deps)).installed, false);
});

test('readUpdate treats a failed check as no update', () => {
  assert.deepEqual(readUpdate('boom'), { available: false, latest: null });
});

test('install and update never run without the person agreeing', async () => {
  const f = fake({ installed: false });
  await assert.rejects(installCua(f.deps), (e: CuaError) => e.detail.refusal === 'consent_required');
  await assert.rejects(updateCua(f.deps), (e: CuaError) => e.detail.refusal === 'consent_required');
  assert.equal(f.state.runs.length, 0);
});

test('installs with the official installer, no connection to other agents, telemetry off', async () => {
  const f = fake({ installed: false });
  const s = await installCua(f.deps, true);
  assert.equal(s.installed, true);
  const installer = f.state.runs[0];
  assert.match(installer.cmd, /curl -fsSL "\$1" \| \/bin\/bash -s -- --no-connect --no-test cua-driver-install https:\/\/cua\.ai\/driver\/install\.sh/);
  assert.equal(installer.env?.CUA_DRIVER_NO_CONNECT, '1');
  assert.equal(installer.env?.CUA_DRIVER_RS_TELEMETRY_ENABLED, '0');
  assert.ok(f.state.runs.some((r) => r.cmd.endsWith('telemetry disable')));
  assert.equal(f.state.telemetry, 'disabled');
});

test('a failed installer is reported with the command to run by hand', async () => {
  await assert.rejects(installCua(fake({ installed: false, installerWorks: false }).deps, true), (e: CuaError) => e.code === 'absent' && /install\.sh/.test(e.detail.hint ?? ''));
});

test('the Windows installer is the PowerShell script block, with no connection, no test and no logon task', () => {
  const c = cuaInstallerCommand('win32');
  assert.equal(c.command, 'powershell.exe');
  const script = c.args[c.args.length - 1];
  assert.match(script, /^& \(\[scriptblock\]::Create\(\(irm https:\/\/cua\.ai\/driver\/install\.ps1\)\)\) /);
  for (const flag of ['-NoConnect', '-NoTest', '-NoAutoStart']) assert.ok(script.split(' ').includes(flag), flag);
  // A bare `-AutoStart` would register the RunLevel=Highest task again.
  assert.ok(!/ -AutoStart\b/.test(script));
});

test('a failed Windows installer hints the same switches, never a bare irm | iex', async () => {
  const f = fake({ installed: false, platform: 'win32', installerWorks: false });
  await assert.rejects(installCua(f.deps, true), (e: CuaError) => /-NoAutoStart/.test(e.detail.hint ?? '') && !/\| iex/.test(e.detail.hint ?? ''));
});

test('on Windows, the update reruns the installer with its switches instead of update --apply', async () => {
  const f = fake({ platform: 'win32', update: true });
  await updateCua(f.deps, true);
  assert.ok(!f.state.runs.some((r) => r.cmd.includes('update --apply')));
  const installer = f.state.runs.find((r) => r.cmd.startsWith('powershell.exe'));
  assert.match(installer?.cmd ?? '', /-NoAutoStart/);
  assert.equal(installer?.env?.CUA_DRIVER_NO_CONNECT, '1');
  assert.ok(f.state.runs.some((r) => r.cmd.endsWith('telemetry disable')));
});

test('updates through cua-driver update --apply, then forces telemetry off again', async () => {
  const f = fake({ update: true });
  await updateCua(f.deps, true);
  assert.ok(f.state.runs.some((r) => r.cmd === `${BIN} update --apply` && r.env?.CUA_DRIVER_NO_CONNECT === '1'));
  assert.ok(f.state.runs.some((r) => r.cmd.endsWith('telemetry disable')));
});

test('the permission guide is macOS only and answers with the grants read afterwards', async () => {
  const f = fake({ ax: true, screen: true });
  assert.equal((await grantCuaPermissions(f.deps))?.screenRecording, true);
  assert.ok(f.state.runs.some((r) => r.cmd.endsWith('permissions grant')));
  const linux = fake({ platform: 'linux' });
  assert.equal(await grantCuaPermissions(linux.deps), null);
  assert.equal(linux.state.runs.length, 0);
});

test('the summary is ready only with every grant on macOS, and needs none elsewhere', async () => {
  const mac = summariseCuaSetup(await readCuaSetup(fake().deps), 'darwin');
  assert.equal(mac.ready, true);
  const linuxState = await readCuaSetup(fake({ platform: 'linux' }).deps);
  const linux = summariseCuaSetup(linuxState, 'linux');
  assert.equal(linux.accessibility, null);
});

test('an engine problem makes an installed driver not ready, and is carried as it is', async () => {
  const state = await readCuaSetup(fake({ platform: 'win32' }).deps);
  const problem = cuaEngineProblem(new CuaError('daemon_lost', 'Cua Driver daemon did not start.', { hint: 'Run `cua-driver doctor`.' }));
  const summary = summariseCuaSetup({ ...state, installed: true, versionOk: true }, 'win32', problem);
  assert.equal(summary.ready, false);
  assert.deepEqual(summary.problem, { code: 'daemon_lost', message: 'Cua Driver daemon did not start.', hint: 'Run `cua-driver doctor`.' });
  assert.equal(summariseCuaSetup({ ...state, installed: true, versionOk: true }, 'win32').problem, undefined);
  assert.equal(cuaEngineProblem(new Error('boom')).code, 'protocol', 'an unexpected failure is never echoed');
});

test('each cause reads as its own sentence for the agent', () => {
  assert.equal(cuaProblemSentence(null), 'Cua Driver is not running.');
  const absent = cuaProblemSentence(cuaEngineProblem(new CuaError('absent', 'x', { searched: ['C:\\a\\cua-driver.exe', 'C:\\b\\cua-driver.exe'] })));
  assert.match(absent, /no cua-driver program was found\. Looked for it at: C:\\a\\cua-driver\.exe, C:\\b\\cua-driver\.exe\./);
  assert.match(absent, /"Install Cua Driver"/);
  const version = cuaProblemSentence(cuaEngineProblem(new CuaError('version', 'Cua Driver 0.70.0 is older than the required 0.73.7.')));
  assert.match(version, /^Cua Driver 0\.70\.0 is older than the required 0\.73\.7\. Ask the user to press "Update Cua Driver"/);
  const lost = cuaProblemSentence(cuaEngineProblem(new CuaError('daemon_lost', 'Cua Driver daemon did not start.')));
  assert.match(lost, /background process does not start or does not answer \(Cua Driver daemon did not start\.\)/);
  assert.match(lost, /cua-driver doctor/);
  const refused = cuaProblemSentence(cuaEngineProblem(new CuaError('refused', 'Cua Driver telemetry could not be switched off; refusing to use it.')));
  assert.match(refused, /^Cua Driver cannot be used: Cua Driver telemetry could not be switched off/);
});
