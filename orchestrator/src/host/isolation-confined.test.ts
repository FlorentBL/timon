/**
 * The fence of a confined mission (`FenceTarget.confined`): a mission acting
 * for an account the operator did not trust. Each case sets the confined
 * fence beside the one the same mission gets unconfined, so a pass that only
 * holds because the fixture never opened anything cannot hide.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-isolation-confined-test-'));

const { TimonConfigSchema } = await import('../config/schema.js');
const { resolveFence, fenceAccess, fenceRefusesUnixSockets, fenceConfigWritesCredentialStore, backendHomeStateDirs } = await import('./isolation.js');

// Linux and macOS paths, resolved with the host's own rules: meaningless on Windows, where no fence runs.
const skip = process.platform === 'win32' && 'POSIX fixtures';

const H = '/home/tester';
const TH = `${H}/.timon`;
const MISSION = 'aaaaaaaa-0000-4000-8000-000000000002';
const cfg = (isolation: Record<string, unknown> = {}) => TimonConfigSchema.parse({ host: { isolation } });
const target = (over: Record<string, unknown> = {}) => ({
  timonHome: TH,
  home: H,
  platform: 'linux' as const,
  backend: 'claude',
  cwd: `${H}/code/app`,
  gitDirs: [`${H}/code/app/.git`],
  missionId: MISSION,
  agent: 'app.coder',
  project: 'app',
  account: 'acc-bob',
  timonHomeEntries: [],
  realpath: (path: string) => path,
  ...over,
});
const confined = (over: Record<string, unknown> = {}) => target({
  confined: true,
  toolchain: [`${H}/.nvm/versions/node/v22`, `${H}/.gitconfig`],
  otherProjects: [`${H}/code/secret`, '/srv/repos/payroll'],
  ...over,
});
const access = (policy: ReturnType<typeof resolveFence>, path: string) => {
  const { read, write, exec } = fenceAccess(policy, path);
  return write ? 'rw' : read ? (exec ? 'rx' : 'r') : 'none';
};

test('confined: the home is closed outside the mission\'s own folders; unconfined, it stays readable', { skip }, () => {
  const policy = resolveFence(cfg(), confined());
  assert.equal(policy.confined, true);
  for (const path of [`${H}/Documents/contract.pdf`, `${H}/other-repo/.env`, `${H}/.bash_history`, `${H}/.config/some-app/token`]) {
    assert.equal(access(policy, path), 'none', `${path} must be closed to a confined mission`);
  }
  const open = resolveFence(cfg(), target());
  assert.equal(access(open, `${H}/other-repo/.env`), 'rx', 'the operator\'s own missions read the home, as before');
  assert.equal(open.confined, undefined);
});

test('confined: the working folder, its repository and the system stay as they were', { skip }, () => {
  const policy = resolveFence(cfg(), confined());
  assert.equal(access(policy, `${H}/code/app/src/index.ts`), 'rw');
  assert.equal(access(policy, `${H}/code/app/.git/HEAD`), 'rw');
  assert.equal(access(policy, '/usr/bin/git'), 'rx');
  assert.equal(access(policy, `${TH}/tmp/missions/${MISSION}/x`), 'rw', 'its own temporary folder');
  assert.equal(access(policy, `${TH}/backend-accounts/acc-bob/.credentials.json`), 'rw', 'its own account');
  assert.equal(access(policy, `${TH}/backend-accounts/acc-alice/.credentials.json`), 'none', 'never another account');
  assert.equal(access(policy, `${TH}/timon.db`), 'none');
});

test('confined: where its programs are installed and the git settings are readable and executable, never writable', { skip }, () => {
  const policy = resolveFence(cfg(), confined());
  assert.equal(access(policy, `${H}/.nvm/versions/node/v22/bin/node`), 'rx');
  assert.equal(access(policy, `${H}/.nvm/versions/node/v22/lib/node_modules/@acme/cli/cli.js`), 'rx');
  assert.equal(access(policy, `${H}/.gitconfig`), 'rx');
  assert.equal(access(policy, `${H}/.nvm/versions/node/v20/bin/node`), 'none', 'only the install the mission runs');
});

test('confined: a toolchain entry never reopens credentials nor the Timon home', { skip }, () => {
  const policy = resolveFence(cfg(), confined({ toolchain: [`${H}/.ssh`, `${H}/.aws/bin`, `${TH}/agents`, `${TH}/desktop-runtime/releases/r1`] }));
  assert.equal(access(policy, `${H}/.ssh/id_ed25519`), 'none');
  assert.equal(access(policy, `${H}/.aws/bin/x`), 'none');
  assert.equal(access(policy, `${TH}/agents/other/SOUL.md`), 'none');
  assert.ok(policy.ignored.some((entry) => entry.path === `${H}/.ssh` && /credentials/.test(entry.reason)));
  // The Timon home is left to the runtime and install grants: no noise for it.
  assert.equal(policy.ignored.some((entry) => entry.path.startsWith(TH)), false);
});

test('confined: the other projects are closed, inside the home and out of it; the own one is not', { skip }, () => {
  const policy = resolveFence(cfg(), confined());
  assert.equal(access(policy, `${H}/code/secret/README.md`), 'none');
  assert.equal(access(policy, '/srv/repos/payroll/salaries.csv'), 'none');
  assert.equal(access(policy, '/srv/repos/public/README.md'), 'rx', 'an unregistered folder outside the home keeps the system\'s rule');
  // A registered project at the very folder the mission works in is its own folder.
  const same = resolveFence(cfg(), confined({ otherProjects: [`${H}/code/app`] }));
  assert.equal(access(same, `${H}/code/app/src/index.ts`), 'rw');
  // Unconfined, other projects are readable as the rest of the system.
  assert.equal(access(resolveFence(cfg(), target({ otherProjects: ['/srv/repos/payroll'] })), '/srv/repos/payroll/salaries.csv'), 'rx');
});

test('confined: full access is ignored, the strict fence applies', { skip }, () => {
  const policy = resolveFence(cfg(), confined({ unguarded: true }));
  assert.equal(policy.unguarded, undefined);
  assert.equal(policy.unixSockets, 'deny');
  assert.equal(access(policy, `${H}/.ssh/id_ed25519`), 'none');
  assert.equal(access(policy, `${H}/.bashrc`), 'none');
  assert.equal(access(policy, '/etc/hosts'), 'rx', 'the system is not writable');
  const operator = resolveFence(cfg(), target({ unguarded: true }));
  assert.equal(operator.unguarded, true);
  assert.equal(access(operator, `${H}/.bashrc`), 'rw', 'the operator\'s full access is unchanged');
});

test('confined: Unix sockets stay refused whatever an exception or the provider asks', { skip }, () => {
  const iso = { unixSockets: 'allow', exceptions: { agents: { 'app.coder': { unixSockets: 'allow' } }, projects: {} } };
  assert.equal(resolveFence(cfg(iso), confined({ providerUnixSockets: true })).unixSockets, 'deny');
  assert.equal(fenceRefusesUnixSockets(cfg(iso), { agent: 'app.coder', confined: true, unguarded: true, providerUnixSockets: true }), true);
  assert.equal(resolveFence(cfg(iso), target()).unixSockets, 'allow', 'the exception still holds for the operator');
});

test('confined: the backend\'s own folder of the home is never opened, with or without an account', { skip }, () => {
  assert.deepEqual(backendHomeStateDirs('claude', H), [`${H}/.claude`]);
  assert.deepEqual(backendHomeStateDirs('no-such-backend', H), []);
  const policy = resolveFence(cfg(), confined({ account: undefined }));
  assert.equal(access(policy, `${H}/.claude/projects/other/chat.jsonl`), 'none');
  assert.equal(access(policy, `${H}/.claude.json`), 'none');
  const operator = resolveFence(cfg(), target({ account: undefined }));
  assert.equal(access(operator, `${H}/.claude/projects/other/chat.jsonl`), 'rw', 'the operator\'s missions keep the host sign-in');
});

test('confined: extra folders a person gave and the configuration\'s grants still apply', { skip }, () => {
  const policy = resolveFence(cfg({ writable: ['~/.cache/site-builder'] }), confined({
    extraDirs: [{ path: `${H}/shared/specs`, mode: 'read' }, { path: `${H}/shared/out`, mode: 'write' }],
  }));
  assert.equal(access(policy, `${H}/shared/specs/a.md`), 'rx');
  assert.equal(access(policy, `${H}/shared/out/a.md`), 'rw');
  assert.equal(access(policy, `${H}/.cache/site-builder/x`), 'rw');
  assert.equal(access(policy, `${H}/shared/private/a.md`), 'none', 'a sibling of an extra folder stays closed');
});

test('confined: only an operator\'s allow on the whole home reopens it', { skip }, () => {
  const policy = resolveFence(cfg({ allow: [H] }), confined());
  assert.equal(access(policy, `${H}/other-repo/.env`), 'rx');
});

test('confined: the macOS keychain folder is never written through full access', () => {
  assert.equal(fenceConfigWritesCredentialStore(cfg(), { unguarded: true, confined: true }, 'darwin', H), false);
  assert.equal(fenceConfigWritesCredentialStore(cfg(), { unguarded: true }, 'darwin', H), true);
});

test('confined: macOS fences the home the same way, without case', { skip }, () => {
  const policy = resolveFence(cfg(), confined({ platform: 'darwin', home: '/Users/tester', timonHome: '/Users/tester/.timon', cwd: '/Users/tester/code/app', gitDirs: [], toolchain: [], otherProjects: [] }));
  assert.equal(access(policy, '/Users/tester/Documents/a.txt'), 'none');
  assert.equal(access(policy, '/Users/tester/code/app/a.txt'), 'rw');
});

test('filesystem off still resolves no fence: the launch, not the policy, refuses a confined mission', () => {
  assert.equal(resolveFence(cfg({ filesystem: 'off' }), confined()).enabled, false);
});
