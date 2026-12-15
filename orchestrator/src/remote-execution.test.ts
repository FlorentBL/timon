/**
 * Whether a mission another machine causes may run here. The refusals matter
 * more than the passes: a remote mission that slips through runs with the
 * whole OS account of this machine, for a brief its operator never read.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-remote-execution-test-'));

const { TimonConfigSchema } = await import('./config/schema.js');
const { remoteExecutionCapability, remoteLaunchRefusal, remoteRunsConfined } = await import('./remote-execution.js');
type Machine = Parameters<typeof remoteExecutionCapability>[0];
type FenceStatus = Machine['status'];

const READY: FenceStatus = { state: 'ready', binary: 'landlock', abi: 6, seccomp: true };
const isolation = (patch: Partial<Machine['isolation']> = {}): Machine['isolation'] => ({
  filesystem: 'auto', unixSockets: 'deny', remoteExecution: 'isolated', ...patch,
});
const linux = (status: FenceStatus = READY, patch: Partial<Machine['isolation']> = {}): Machine => ({
  platform: 'linux', isolation: isolation(patch), status, mechanism: 'landlock',
});
const launch = (machine: Machine, patch: { unguarded?: boolean; unixSocketsAllowed?: boolean } = {}) => ({
  ...machine, unguarded: false, unixSocketsAllowed: false, ...patch,
});

test('the configuration defaults to isolated remote execution and refuses an unknown value', () => {
  assert.equal(TimonConfigSchema.parse({}).host.isolation.remoteExecution, 'isolated');
  assert.equal(TimonConfigSchema.parse({ host: { isolation: { remoteExecution: 'unisolated' } } }).host.isolation.remoteExecution, 'unisolated');
  assert.equal(TimonConfigSchema.safeParse({ host: { isolation: { remoteExecution: 'open' } } }).success, false);
  assert.equal(remoteRunsConfined({}), true);
  assert.equal(remoteRunsConfined({ remoteExecution: 'isolated' }), true);
  assert.equal(remoteRunsConfined({ remoteExecution: 'unisolated' }), false);
});

test('a ready Landlock fence of ABI 3 or later qualifies, and so does Seatbelt', () => {
  assert.deepEqual(remoteExecutionCapability(linux()), { state: 'qualified', policy: 'isolated', reason: null, detail: null });
  assert.equal(remoteExecutionCapability(linux({ ...READY, abi: 3 })).state, 'qualified');
  const mac: Machine = { platform: 'darwin', isolation: isolation(), status: { state: 'ready', binary: 'seatbelt', abi: 0, seccomp: true }, mechanism: 'seatbelt' };
  assert.equal(remoteExecutionCapability(mac).state, 'qualified');
  assert.equal(remoteLaunchRefusal(launch(mac)), null);
  assert.equal(remoteLaunchRefusal(launch(linux())), null);
});

test('Windows refuses remote execution, read-only or not, whatever the configuration says', () => {
  for (const remoteExecution of ['isolated', 'unisolated'] as const) {
    const windows: Machine = {
      platform: 'win32', isolation: isolation({ remoteExecution }), mechanism: null,
      status: { state: 'unsupported', reason: 'no mission fence on this OS', abi: 0 },
    };
    const capability = remoteExecutionCapability(windows);
    assert.equal(capability.state, 'refused');
    assert.equal(capability.reason, 'windows');
    assert.equal(remoteLaunchRefusal(launch(windows))?.reason, 'windows');
  }
});

test('the five refusals: fence not ready, Landlock below ABI 3, off, bypass, a Unix socket exception', () => {
  const unsupported: FenceStatus = { state: 'unsupported', reason: 'kernel without Landlock', abi: 0 };
  assert.equal(remoteExecutionCapability(linux(unsupported)).reason, 'no_fence');
  assert.equal(remoteLaunchRefusal(launch(linux(unsupported)))?.reason, 'no_fence');
  const tampered: FenceStatus = { state: 'tampered', reason: 'the fence launcher is missing', abi: 0 };
  assert.match(remoteLaunchRefusal(launch(linux(tampered)))?.detail ?? '', /altered/);
  // No fence on the OS at all, even if the status were read as ready.
  assert.equal(remoteLaunchRefusal(launch({ ...linux(), mechanism: null }))?.reason, 'no_fence');

  assert.equal(remoteExecutionCapability(linux({ ...READY, abi: 2 })).reason, 'landlock_abi');
  assert.match(remoteLaunchRefusal(launch(linux({ ...READY, abi: 2 })))?.detail ?? '', /ABI 2/);
  // The namespace fence reports ABI 0 and is refused with its own cause.
  assert.equal(remoteLaunchRefusal(launch(linux({ ...READY, abi: 0, fallback: 'namespaces' })))?.reason, 'partial_fence');

  assert.equal(remoteExecutionCapability(linux(READY, { filesystem: 'off' })).reason, 'off');
  assert.equal(remoteLaunchRefusal(launch(linux(READY, { filesystem: 'off' })))?.reason, 'off');

  assert.equal(remoteExecutionCapability(linux()).state, 'qualified', 'bypass is a property of the mission, not of the machine');
  assert.equal(remoteLaunchRefusal(launch(linux(), { unguarded: true }))?.reason, 'bypass');

  assert.equal(remoteExecutionCapability(linux(READY, { unixSockets: 'allow' })).reason, 'unix_sockets');
  assert.equal(remoteLaunchRefusal(launch(linux(), { unixSocketsAllowed: true }))?.reason, 'unix_sockets');
});

test('enforce changes nothing: the remote guarantee is the same whatever the mode, but off', () => {
  assert.equal(remoteExecutionCapability(linux(READY, { filesystem: 'enforce' })).state, 'qualified');
  assert.equal(remoteExecutionCapability(linux({ state: 'unsupported', reason: 'x', abi: 0 }, { filesystem: 'enforce' })).reason, 'no_fence');
});

test('what a confined launch refuses is a remote refusal too', () => {
  const refusal = remoteLaunchRefusal({ ...launch(linux()), confinedProblem: { missing: 'host_sign_in', detail: 'the operator\'s sign-in' } });
  assert.deepEqual(refusal, { reason: 'host_sign_in', detail: 'the operator\'s sign-in' });
});

test('the lift is unisolated execution, said as such, and opens every refusal but Windows', () => {
  const lifted = linux({ state: 'unsupported', reason: 'kernel without Landlock', abi: 0 }, { remoteExecution: 'unisolated', filesystem: 'off', unixSockets: 'allow' });
  const capability = remoteExecutionCapability(lifted);
  assert.equal(capability.state, 'unisolated');
  assert.match(capability.detail ?? '', /unisolated execution/);
  assert.equal(remoteLaunchRefusal(launch(lifted, { unguarded: true, unixSocketsAllowed: true })), null);
});
