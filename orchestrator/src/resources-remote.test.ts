/**
 * The launch of a mission another machine caused (`FenceTarget.remote`):
 * refused with a typed cause in each case the strict fence does not fully
 * hold, confined otherwise whoever owns it, and launched as before under the
 * operator's written lift. Each refusal is set beside the same launch for a
 * local mission, which goes through unchanged. The host is simulated.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencePolicy } from './host/isolation.js';
import type { HostFence, HostFenceProbe } from './host/types.js';
import {
  fenceMissionCommand, launchErrorStatus, MissionRemoteExecutionRefusedError, missionLaunchErrorBody, remoteExecutionNow,
} from './resources.js';
import { config, setConfig } from './config/load.js';
import type { TimonConfig } from './config/schema.js';

const ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'fence-remote-')));
const HOME = join(ROOT, 'home');
const TH = join(HOME, '.timon');
const MISSION = 'eeeeeeee-0000-4000-8000-000000000005';
const CWD = join(HOME, 'code', 'app');
mkdirSync(CWD, { recursive: true });
mkdirSync(join(TH, 'backend-accounts', 'acc-bob'), { recursive: true });
const LOCAL = { timonHome: TH, home: HOME, cwd: CWD, missionId: MISSION, platform: 'linux' as const, backend: 'claude', account: 'acc-bob', agent: 'app.coder' };
const REMOTE = { ...LOCAL, remote: { machine: 'studio-mac' } };

function fakeFence(probe: HostFenceProbe, mechanism: 'landlock' | 'seatbelt' = 'landlock'): HostFence & { policies: FencePolicy[] } {
  const policies: FencePolicy[] = [];
  return {
    mechanism,
    policies,
    probe: () => probe,
    wrap: (policy, cmd, args, policyFile) => {
      policies.push(policy);
      return { cmd: '/opt/timon/timon-fence', args: ['--policy', policyFile, '--', cmd, ...args] };
    },
    witness: async () => ({ ran: true, status: 0, stderr: '' }),
  };
}

function withIsolation<T>(patch: Partial<TimonConfig['host']['isolation']>, run: () => T): T {
  const live = config();
  setConfig({ ...live, host: { ...live.host, isolation: { ...live.host.isolation, ...patch } } });
  try {
    return run();
  } finally {
    setConfig(live);
  }
}

const refused = (reason: string, pattern: RegExp = /./) => (err: unknown) => err instanceof MissionRemoteExecutionRefusedError
  && err.reason === reason
  && err.machine === 'studio-mac'
  && /another machine \(studio-mac\) caused it/.test(err.message)
  && pattern.test(err.message);

const READY = () => fakeFence({ available: true, abi: 6 });

test('remote: a ready fence of ABI 3 or later confines the mission, whoever owns it', () => {
  for (const fence of [fakeFence({ available: true, abi: 3 }), READY(), fakeFence({ available: true }, 'seatbelt')]) {
    const launch = fenceMissionCommand('/usr/bin/claude', [], 'u', REMOTE, { mode: 'auto', fence, warn: () => {} });
    assert.equal(launch.fence?.state, 'fenced');
    const policy = fence.policies[0];
    assert.equal(policy?.confined, true, 'the strict fence of a confined mission');
    assert.equal(policy?.unixSockets, 'deny');
    assert.ok(policy?.deny.includes(HOME), 'the home is closed');
  }
});

test('remote: a local mission is unchanged on the same machine', () => {
  const fence = READY();
  const launch = fenceMissionCommand('/usr/bin/claude', [], 'u', LOCAL, { mode: 'auto', fence, warn: () => {} });
  assert.equal(launch.fence?.state, 'fenced');
  assert.equal(fence.policies[0]?.confined, undefined);
  // Without a fence, a local mission still starts unfenced with a warning, as before.
  const none = fakeFence({ available: false, reason: 'kernel without Landlock', abi: 0 });
  assert.equal(fenceMissionCommand('/usr/bin/claude', [], 'u', LOCAL, { mode: 'auto', fence: none, warn: () => {} }).fence?.state, 'unfenced');
});

test('remote refusal 1: no ready fence, whatever the mode, an altered launcher included', () => {
  const none = fakeFence({ available: false, reason: 'kernel without Landlock', abi: 0 });
  for (const mode of ['auto', 'enforce'] as const) {
    assert.throws(() => fenceMissionCommand('/usr/bin/claude', [], 'u', REMOTE, { mode, fence: none, warn: () => {} }), refused('no_fence', /kernel without Landlock/));
  }
  const altered = fakeFence({ available: false, reason: 'the fence launcher is missing', abi: 0, tampered: true });
  assert.throws(() => fenceMissionCommand('/usr/bin/claude', [], 'u', REMOTE, { mode: 'auto', fence: altered, warn: () => {} }), refused('no_fence', /altered/));
});

test('remote refusal 2: Landlock below ABI 3, and the namespace fence', () => {
  assert.throws(
    () => fenceMissionCommand('/usr/bin/claude', [], 'u', REMOTE, { mode: 'auto', fence: fakeFence({ available: true, abi: 2 }), warn: () => {} }),
    refused('landlock_abi', /ABI 2/),
  );
  assert.throws(
    () => fenceMissionCommand('/usr/bin/claude', [], 'u', REMOTE, { mode: 'auto', fence: fakeFence({ available: true, abi: 0, fallback: 'namespaces' }), warn: () => {} }),
    refused('partial_fence', /namespace fence/),
  );
});

test('remote refusal 3: isolation turned off', () => {
  assert.throws(() => fenceMissionCommand('/usr/bin/claude', [], 'u', REMOTE, { mode: 'off', fence: READY(), warn: () => {} }), refused('off'));
  assert.equal(fenceMissionCommand('/usr/bin/claude', [], 'u', LOCAL, { mode: 'off', fence: READY(), warn: () => {} }).fence?.state, 'unfenced');
});

test('remote refusal 4: an agent in bypass, never silently confined instead', () => {
  assert.throws(
    () => fenceMissionCommand('/usr/bin/claude', [], 'u', { ...REMOTE, unguarded: true }, { mode: 'auto', fence: READY(), warn: () => {} }),
    refused('bypass', /bypassPermissions/),
  );
  assert.equal(fenceMissionCommand('/usr/bin/claude', [], 'u', { ...LOCAL, unguarded: true }, { mode: 'auto', fence: READY(), warn: () => {} }).fence?.state, 'fenced');
});

test('remote refusal 5: a Unix socket exception, global, of its agent, or its provider\'s need', () => {
  withIsolation({ unixSockets: 'allow' }, () => {
    assert.throws(() => fenceMissionCommand('/usr/bin/claude', [], 'u', REMOTE, { mode: 'auto', fence: READY(), warn: () => {} }), refused('unix_sockets'));
  });
  withIsolation({ exceptions: { agents: { 'app.coder': { unixSockets: 'allow', writable: [] } }, projects: {} } }, () => {
    assert.throws(() => fenceMissionCommand('/usr/bin/claude', [], 'u', REMOTE, { mode: 'auto', fence: READY(), warn: () => {} }), refused('unix_sockets'));
    assert.equal(fenceMissionCommand('/usr/bin/claude', [], 'u', LOCAL, { mode: 'auto', fence: READY(), warn: () => {} }).fence?.state, 'fenced');
  });
  assert.throws(
    () => fenceMissionCommand('/usr/bin/claude', [], 'u', { ...REMOTE, providerUnixSockets: true }, { mode: 'auto', fence: READY(), warn: () => {} }),
    refused('unix_sockets'),
  );
});

test('remote: Windows refuses it, even under the lift; no fence at all', () => {
  const windows = { ...REMOTE, platform: 'win32' as const };
  assert.throws(() => fenceMissionCommand('claude.exe', [], 'u', windows, { mode: 'auto', fence: undefined, warn: () => {} }), refused('windows', /Windows has no mission fence/));
  withIsolation({ remoteExecution: 'unisolated' }, () => {
    assert.throws(() => fenceMissionCommand('claude.exe', [], 'u', windows, { mode: 'auto', fence: undefined, warn: () => {} }), refused('windows'));
  });
  // A local mission on Windows starts as before.
  assert.equal(fenceMissionCommand('claude.exe', [], 'u', { ...LOCAL, platform: 'win32' }, { mode: 'auto', fence: undefined, warn: () => {} }).fence?.state, 'unfenced');
});

test('remote: what a confined launch refuses, the operator\'s own sign-in and the whole home, is a remote refusal', () => {
  assert.throws(
    () => fenceMissionCommand('/usr/bin/claude', [], 'u', { ...REMOTE, account: undefined }, { mode: 'auto', fence: READY(), warn: () => {} }),
    refused('host_sign_in'),
  );
  assert.throws(() => fenceMissionCommand('/usr/bin/claude', [], 'u', { ...REMOTE, cwd: HOME }, { mode: 'auto', fence: READY(), warn: () => {} }), refused('home_folder'));
});

test('remote: the lift in the configuration launches it like a local mission, and says so', () => {
  withIsolation({ remoteExecution: 'unisolated' }, () => {
    const warnings: string[] = [];
    const none = fakeFence({ available: false, reason: 'kernel without Landlock', abi: 0 });
    const launch = fenceMissionCommand('/usr/bin/claude', [], 'u', { ...REMOTE, unguarded: true }, { mode: 'auto', fence: none, warn: (l) => warnings.push(l) });
    assert.equal(launch.fence?.state, 'unfenced');
    assert.ok(warnings.some((l) => /unisolated execution/.test(l) && /studio-mac/.test(l)));
    const fence = READY();
    assert.equal(fenceMissionCommand('/usr/bin/claude', [], 'u', REMOTE, { mode: 'auto', fence, warn: () => {} }).fence?.state, 'fenced');
    assert.equal(fence.policies[0]?.confined, undefined, 'under the lift, the fence of a local mission');
  });
});

test('remote: the refusal has its own code and the status of a fence refusal', () => {
  const err = new MissionRemoteExecutionRefusedError('landlock_abi', 'ABI 2.', 'studio-mac');
  assert.deepEqual(missionLaunchErrorBody(err), {
    code: 'mission_remote_execution_refused',
    error: 'Mission refused: another machine (studio-mac) caused it, and it runs here only inside a fence this machine fully applies: ABI 2.',
    params: { reason: 'landlock_abi' },
  });
  assert.equal(launchErrorStatus(err, 500), 503);
});

test('remote: the capability this machine publishes reads the same fence as a launch', () => {
  assert.equal(remoteExecutionNow({ fence: READY(), platform: 'linux' }).state, 'qualified');
  assert.equal(remoteExecutionNow({ fence: fakeFence({ available: true, abi: 2 }), platform: 'linux' }).reason, 'landlock_abi');
  assert.equal(remoteExecutionNow({ fence: undefined, platform: 'win32' }).reason, 'windows');
  withIsolation({ filesystem: 'off' }, () => assert.equal(remoteExecutionNow({ fence: READY(), platform: 'linux' }).reason, 'off'));
  withIsolation({ remoteExecution: 'unisolated' }, () => assert.equal(remoteExecutionNow({ fence: undefined, platform: 'linux' }).state, 'unisolated'));
});
