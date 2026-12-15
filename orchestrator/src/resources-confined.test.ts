/**
 * The launch of a mission that acts for an account Timon confines
 * (`FenceTarget.confined`): never unfenced, whatever the mode; refused on a
 * fence that only partly holds, on the host CLI's own folder and on the whole
 * home as a working folder; fenced with the strict policy otherwise. Each
 * refusal is set beside the same launch for the operator, which goes through.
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
  confinedLaunchProblem, fenceMissionCommand, launchErrorStatus, MissionConfinementRequiredError, MissionFenceRefusedError,
  missionFenceExpected, missionLaunchErrorBody, missionUnixSocketsDenied,
} from './resources.js';
import { config, setConfig } from './config/load.js';

const ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'fence-confined-')));
const HOME = join(ROOT, 'home');
const TH = join(HOME, '.timon');
const MISSION = 'dddddddd-0000-4000-8000-000000000004';
const CWD = join(HOME, 'code', 'app');
mkdirSync(CWD, { recursive: true });
mkdirSync(join(TH, 'backend-accounts', 'acc-bob'), { recursive: true });
const OPERATOR = { timonHome: TH, home: HOME, cwd: CWD, missionId: MISSION, platform: 'linux' as const, backend: 'claude', account: 'acc-bob' };
const CONFINED = { ...OPERATOR, confined: true };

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

const refusedFor = (pattern: RegExp, missing: string) => (err: unknown) => err instanceof MissionConfinementRequiredError
  && err instanceof MissionFenceRefusedError
  && err.missing === missing
  && /it acts for an account that Timon confines/.test(err.message)
  && pattern.test(err.message);

test('confined: auto refuses a mission this machine cannot fence; the operator\'s starts unfenced, with a warning', () => {
  const none = fakeFence({ available: false, reason: 'kernel without Landlock', abi: 0 });
  assert.throws(() => fenceMissionCommand('/usr/bin/claude', [], 'u', CONFINED, { mode: 'auto', fence: none, warn: () => {} }), refusedFor(/cannot fence it: kernel without Landlock/, 'no_fence'));
  // Windows: no fence at all.
  assert.throws(() => fenceMissionCommand('/usr/bin/claude', [], 'u', CONFINED, { mode: 'auto', fence: undefined, warn: () => {} }), refusedFor(/cannot fence it/, 'no_fence'));
  const warnings: string[] = [];
  const operator = fenceMissionCommand('/usr/bin/claude', [], 'u', OPERATOR, { mode: 'auto', fence: none, warn: (l) => warnings.push(l) });
  assert.equal(operator.fence?.state, 'unfenced');
  assert.equal(warnings.length, 1);
});

test('confined: a fence turned off refuses the mission instead of starting it bare', () => {
  assert.throws(
    () => fenceMissionCommand('/usr/bin/claude', [], 'u', CONFINED, { mode: 'off', fence: fakeFence({ available: true, abi: 6 }), warn: () => {} }),
    refusedFor(/host\.isolation\.filesystem is "off"/, 'off'),
  );
  const operator = fenceMissionCommand('/usr/bin/claude', [], 'u', OPERATOR, { mode: 'off', fence: fakeFence({ available: true, abi: 6 }), warn: () => {} });
  assert.deepEqual(operator.fence, { state: 'unfenced', warning: null, tampered: false });
});

test('confined: an altered launcher refuses the mission with its own words', () => {
  const altered = fakeFence({ available: false, reason: 'the fence launcher this release ships (/x) is missing', abi: 0, tampered: true });
  assert.throws(() => fenceMissionCommand('/usr/bin/claude', [], 'u', CONFINED, { mode: 'auto', fence: altered, warn: () => {} }), refusedFor(/altered: reinstall it/, 'no_fence'));
});

test('confined: Landlock ABI 2 is refused, ABI 3 and Seatbelt are fenced with the strict policy', () => {
  assert.throws(
    () => fenceMissionCommand('/usr/bin/claude', [], 'u', CONFINED, { mode: 'auto', fence: fakeFence({ available: true, abi: 2 }), warn: () => {} }),
    refusedFor(/Landlock ABI 2 lets a mission empty files/, 'partial_fence'),
  );
  for (const fence of [fakeFence({ available: true, abi: 3 }), fakeFence({ available: true }, 'seatbelt')]) {
    const launch = fenceMissionCommand('/usr/bin/claude', [], 'u', { ...CONFINED, unguarded: true }, { mode: 'auto', fence, warn: () => {} });
    assert.equal(launch.fence?.state, 'fenced');
    const policy = fence.policies[0];
    assert.equal(policy?.confined, true);
    assert.equal(policy?.unguarded, undefined, 'full access gives way to the strict fence');
    assert.equal(policy?.unixSockets, 'deny');
    assert.ok(policy?.deny.includes(HOME), 'the home is closed');
  }
  // The operator on ABI 2 keeps the partial fence, as before.
  assert.equal(fenceMissionCommand('/usr/bin/claude', [], 'u', OPERATOR, { mode: 'auto', fence: fakeFence({ available: true, abi: 2 }), warn: () => {} }).fence?.state, 'fenced');
});

test('confined: the namespace fence of a kernel without Landlock refuses the mission; the operator\'s is fenced', () => {
  const namespaces = () => fakeFence({ available: true, abi: 0, fallback: 'namespaces' });
  assert.throws(
    () => fenceMissionCommand('/usr/bin/claude', [], 'u', CONFINED, { mode: 'auto', fence: namespaces(), warn: () => {} }),
    refusedFor(/no Landlock, and the namespace fence .* not qualified/, 'partial_fence'),
  );
  assert.equal(fenceMissionCommand('/usr/bin/claude', [], 'u', OPERATOR, { mode: 'auto', fence: namespaces(), warn: () => {} }).fence?.state, 'fenced');
});

test('confined: the host CLI\'s own sign-in is refused, a subscription account is not', () => {
  const fence = fakeFence({ available: true, abi: 6 });
  assert.throws(
    () => fenceMissionCommand('/usr/bin/claude', [], 'u', { ...CONFINED, account: undefined }, { mode: 'auto', fence, warn: () => {} }),
    refusedFor(/own sign-in of claude.*subscription account of its own/, 'host_sign_in'),
  );
  assert.equal(fenceMissionCommand('/usr/bin/claude', [], 'u', CONFINED, { mode: 'auto', fence, warn: () => {} }).fence?.state, 'fenced');
  // A backend with no folder in the home has nothing of the operator's to protect.
  assert.equal(confinedLaunchProblem('landlock', 6, { backend: 'llmtr', home: HOME, cwd: CWD }), null);
});

test('confined: the whole home, or a folder holding it, is no working folder', () => {
  const fence = fakeFence({ available: true, abi: 6 });
  for (const cwd of [HOME, ROOT]) {
    assert.throws(() => fenceMissionCommand('/usr/bin/claude', [], 'u', { ...CONFINED, cwd }, { mode: 'auto', fence, warn: () => {} }), refusedFor(/whole home folder/, 'home_folder'));
  }
  assert.equal(confinedLaunchProblem('landlock', 6, { account: 'a', home: HOME, cwd: join(HOME, 'code') }), null);
});

test('the refusal has its own code, and a status the chat does not queue behind', () => {
  const err = new MissionConfinementRequiredError('no_fence', 'this machine cannot fence it: kernel without Landlock.');
  assert.deepEqual(missionLaunchErrorBody(err), {
    code: 'mission_confinement_required',
    error: 'Mission refused: it acts for an account that Timon confines (host.isolation.accounts is "confined"), and this machine cannot fence it: kernel without Landlock.',
    params: { missing: 'no_fence' },
  });
  assert.equal(launchErrorStatus(err, 500), 503);
  assert.equal(missionLaunchErrorBody(new MissionFenceRefusedError('x')).code, 'mission_fence_refused');
});

test('confined: the provider is told sockets are refused, and full access never reaches the macOS keychain', () => {
  const live = config();
  setConfig({ ...live, host: { ...live.host, isolation: { ...live.host.isolation, filesystem: 'auto', unixSockets: 'allow' } } });
  try {
    const fence = fakeFence({ available: true, abi: 6 });
    assert.equal(missionUnixSocketsDenied({ confined: true, unguarded: true, providerUnixSockets: true }, { fence }), true);
    assert.equal(missionUnixSocketsDenied({ unguarded: false }, { fence }), false, 'the operator keeps the global allow');
    assert.equal(missionFenceExpected({ confined: true, unguarded: true }, { fence, platform: 'darwin', home: HOME }), true);
    assert.equal(missionFenceExpected({ unguarded: true }, { fence, platform: 'darwin', home: HOME }), false);
  } finally {
    setConfig(live);
  }
});
