/**
 * Mission filesystem isolation (audit finding #4).
 *
 * Two things are tested, and the second one matters more than the first:
 *
 *  1. the directives actually rendered on a launcher that accepts them — the
 *     long `--property=K=V` form, the sensitive paths, and nothing else;
 *  2. the guards that keep the policy from becoming an outage: never mask the
 *     mission's own directory, its backend's credentials, or TIMON_HOME. No
 *     typecheck sees a systemd path list; only these assertions do.
 *
 * And the regression that would hurt the most: the `--scope` line must stay
 * byte-for-byte what it was. A masking directive there is refused by systemd
 * ("Unknown assignment"), `probeWrapper()` marks the whole wrapper unusable,
 * and every mission then launches with no MemoryMax, no nice, no ionice.
 */
import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const HOME = mkdtempSync(join(tmpdir(), 'timon-isolation-test-'));
process.env.TIMON_HOME = HOME;

const { TimonConfigSchema } = await import('../config/schema.js');
const {
  isolationArgsFor, isolationProperties, resolveIsolation, sandboxSupported,
  setDeclaredCredentialDirsSource, PROTECTED_HOME_DIRS,
  BACKEND_HOME_DIRS, MISSION_TIMON_ZONES, isRefusedTimonEntry, timonRefusedPaths, fenceWritesCredentialStore,
} = await import('./isolation.js');

const FAKE_HOME = '/home/tester';
/**
 * These cases spell Linux and macOS paths on purpose (`/home/tester`, a systemd
 * path list), and the module resolves them with the host's own path rules: on
 * Windows `/home/tester` becomes `D:\home\tester` and the fixture no longer says
 * what it means. Neither the masking nor the fence ever runs there.
 */
const POSIX_FIXTURES = process.platform === 'win32' && 'Linux and macOS fixtures, resolved with Windows path rules';

/**
 * The "never" list of the fence framing (§1), copied here on purpose instead of
 * read from `MISSION_TIMON_ZONES.refused`: a test looping over the list it checks
 * passes whatever is removed from it. A `*` of the framing is spelled as the
 * names it must catch, the copies included.
 */
const FRAMING_REFUSED: readonly string[] = [
  'daemon-token',
  'secret-key', 'secret-key.next', 'secret-key.location', 'secret-key.old',
  'plugin-token-key', 'setup-token', 'update-token', 'remote-key', 'remote.db', 'secrets.env',
  'license.jwt', 'license.key', 'license.state.json', 'license.enrollment-secret', 'license.state.json.tmp-7',
  'device-id', 'install-id', 'partner-leads.json', 'partner-leads.json.tmp-7', 'cli-daemons.json',
  'standalone-apps.json', 'standalone-apps.json.tmp-7-0', 'standalone-apps.json.corrupt-1',
  'timon.db', 'timon.db-wal', 'timon.db-shm', 'timon.db-journal',
  'integrations.db', 'integrations.db-wal', 'integrations.db-shm',
  'timon.config.json', 'timon.config.json.bak-20261025',
  'plugins-data', 'browser-profiles', 'browser-native', 'desktop-profile', 'mcp', 'run', 'backups', 'archive',
];
const cfg = (isolation: Record<string, unknown> = {}) =>
  TimonConfigSchema.parse({ host: { isolation } });

test('the rendered directives mask the credential paths, in the long property form', { skip: POSIX_FIXTURES }, () => {
  const args = isolationArgsFor('service', cfg(), { home: FAKE_HOME, backend: 'claude' });
  const masking = args.filter((a) => a.startsWith('--property=InaccessiblePaths='));
  assert.equal(masking.length, 1, 'exactly one InaccessiblePaths directive');
  // Short form `-p=K=V` is rejected by systemd-run and breaks the spawn.
  for (const a of args) assert.match(a, /^--property=/);
  const paths = masking[0]!.slice('--property=InaccessiblePaths='.length).split(' ');
  // public-name-ok: the archive's home is part of the masked list
  for (const expected of ['.ssh', '.gnupg', '.aws', '.pkos', '.codex', '.grok']) {
    assert.ok(
      paths.includes(`${FAKE_HOME}/${expected}`),
      `${expected} must be masked, got ${paths.join(' ')}`,
    );
  }
});

test('the backend actually in use keeps its credentials, the others do not', { skip: POSIX_FIXTURES }, () => {
  for (const [backend, dirs] of Object.entries(BACKEND_HOME_DIRS)) {
    const { deny } = resolveIsolation(cfg(), { home: FAKE_HOME, backend });
    for (const dir of dirs) {
      assert.ok(!deny.includes(`${FAKE_HOME}/${dir}`), `${backend} must keep ~/${dir}`);
    }
    // A neighbour backend's directory is still masked: a codex mission has no
    // business reading the claude subscription.
    const other = backend === 'claude' ? '.codex' : '.claude';
    assert.ok(deny.includes(`${FAKE_HOME}/${other}`), `${backend} must not see ~/${other}`);
  }
});

test('a mission cwd living under a masked path is never masked away', { skip: POSIX_FIXTURES }, () => {
  // Worktrees under a folder the default list masks: masking the ancestor
  // would hide the mission's own repository.
  const { deny } = resolveIsolation(cfg(), {
    home: FAKE_HOME,
    backend: 'claude',
    cwd: `${FAKE_HOME}/.pkos/worktrees/abcd`, // public-name-ok: a masked folder
  });
  assert.ok(!deny.includes(`${FAKE_HOME}/.pkos`), 'an ancestor of the cwd must be spared'); // public-name-ok: a masked folder
  assert.ok(deny.includes(`${FAKE_HOME}/.ssh`), 'the rest of the list still applies');
});

test('TIMON_HOME and its ancestors are never masked, the private files in it always are', { skip: POSIX_FIXTURES }, () => {
  const timonHome = `${FAKE_HOME}/state/timon`;
  const { deny } = resolveIsolation(cfg({ deny: ['~/state'] }), { home: FAKE_HOME, timonHome });
  assert.ok(!deny.includes(`${FAKE_HOME}/state`) && !deny.includes(timonHome), 'the folders themselves stay visible');
  // Guard 3 no longer spares what lives inside: every entry of the framing is masked.
  const withCopies = resolveIsolation(cfg(), { home: FAKE_HOME, timonHome, timonHomeEntries: FRAMING_REFUSED });
  for (const name of FRAMING_REFUSED) {
    assert.ok(withCopies.deny.includes(`${timonHome}/${name}`), `${name} must be masked`);
  }
  assert.deepEqual(
    deny.filter((p) => p.startsWith(`${FAKE_HOME}/state`)).sort(),
    MISSION_TIMON_ZONES.refused.map((name) => `${timonHome}/${name}`).sort(),
    'nothing else under the Timon home is masked by this launcher',
  );
});

test('the masking launcher masks the copies of a private file, listed or read from the folder', { skip: POSIX_FIXTURES }, () => {
  const timonHome = `${FAKE_HOME}/.timon`;
  const listed = resolveIsolation(cfg(), {
    home: FAKE_HOME, timonHome, timonHomeEntries: ['timon.config.json.bak-20261025', 'license.state.json.tmp-7', 'skills'],
  });
  assert.ok(listed.deny.includes(`${timonHome}/timon.config.json.bak-20261025`));
  assert.ok(listed.deny.includes(`${timonHome}/license.state.json.tmp-7`));
  assert.ok(!listed.deny.includes(`${timonHome}/skills`));

  // Without a list, the folder itself is read.
  const real = mkdtempSync(join(tmpdir(), 'timon-isolation-home-'));
  writeFileSync(join(real, 'timon.config.json.bak-pre-x'), '{}');
  writeFileSync(join(real, 'notes.md'), '');
  const read = resolveIsolation(cfg(), { home: FAKE_HOME, timonHome: real });
  assert.ok(read.deny.includes(join(real, 'timon.config.json.bak-pre-x')));
  assert.ok(!read.deny.includes(join(real, 'notes.md')));
});

test('neither the cwd nor allow reopens a private file of the Timon home', { skip: POSIX_FIXTURES }, () => {
  const timonHome = `${FAKE_HOME}/.timon`;
  const { deny, readOnly } = resolveIsolation(
    cfg({ allow: ['~/.timon', '~/.timon/daemon-token'], readOnly: ['~/.timon/secret-key'] }),
    { home: FAKE_HOME, timonHome, cwd: `${timonHome}/backups/x` },
  );
  for (const name of ['daemon-token', 'secret-key', 'timon.db', 'timon.config.json', 'backups']) {
    assert.ok(deny.includes(`${timonHome}/${name}`), `${name} must stay masked`);
  }
  assert.ok(!readOnly.includes(`${timonHome}/secret-key`), 'a masked path is not also listed read-only');
});

test('the refused entries of the Timon home include the copies a prefix catches', () => {
  const paths = timonRefusedPaths('/t', ['timon.config.json.bak-20261025', 'license.state.json.tmp-42', 'skills', 'timon.db-journal']);
  for (const name of ['daemon-token', 'timon.config.json.bak-20261025', 'license.state.json.tmp-42', 'timon.db-journal']) {
    assert.ok(paths.includes(join('/t', name)), `${name} must be refused`);
  }
  assert.ok(!paths.includes(join('/t', 'skills')));
  for (const name of [...MISSION_TIMON_ZONES.writable, ...MISSION_TIMON_ZONES.readable]) {
    assert.equal(isRefusedTimonEntry(name), false, `${name} cannot be both granted and refused`);
  }
});

test('allow wins over the built-in list, deny and readOnly extend it', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveIsolation(
    cfg({ allow: ['~/.ssh'], deny: ['~/secrets'], readOnly: ['/etc'] }),
    { home: FAKE_HOME },
  );
  assert.ok(!policy.deny.includes(`${FAKE_HOME}/.ssh`), 'allow must win');
  assert.ok(policy.deny.includes(`${FAKE_HOME}/secrets`));
  assert.deepEqual(policy.readOnly, ['/etc']);
  assert.ok(
    isolationProperties(policy).includes('--property=ReadOnlyPaths=/etc'),
    'readOnly must render its own directive',
  );
});

test('a path holding a space is quoted, or systemd reads two paths', () => {
  const rendered = isolationProperties({
    deny: ['/home/t/my keys'], readOnly: [], enabled: true,
  });
  assert.deepEqual(rendered, ['--property=InaccessiblePaths="/home/t/my keys"']);
});

test('filesystem: off masks nothing at all', () => {
  const policy = resolveIsolation(cfg({ filesystem: 'off' }), { home: FAKE_HOME });
  assert.equal(policy.enabled, false);
  assert.deepEqual(isolationProperties(policy), []);
  assert.deepEqual(isolationArgsFor('service', cfg({ filesystem: 'off' }), { home: FAKE_HOME }), []);
});

test('a scope carries NO masking directive, whatever the policy says', () => {
  // Hard invariant: systemd answers "Unknown assignment" to Exec* directives
  // on a scope, `probeWrapper()` then disables the whole wrapper and missions
  // lose their memory cap. Never trade the resource guard for an inert sandbox.
  assert.equal(sandboxSupported('scope'), false);
  assert.deepEqual(
    isolationArgsFor('scope', cfg({ deny: ['~/anything'] }), { home: FAKE_HOME }),
    [],
  );
});

test('the mission wrapper line is unchanged by the isolation wiring', async () => {
  const { wrapMissionLaunch } = await import('../resources.js');
  const { cmd, args } = wrapMissionLaunch('claude', ['--x'], 'aaaaaaaa-0000-4000-8000-000000000000', {
    cwd: '/tmp', backend: 'claude', home: FAKE_HOME,
  });
  if (cmd !== 'systemd-run') return; // no systemd here (CI): nothing to check
  assert.deepEqual(
    args.filter((a) => /InaccessiblePaths|ReadOnlyPaths|ProtectHome/.test(a)),
    [],
    'no masking directive may reach the scope launcher',
  );
});

test('a folder a plugin declared for the running backend is spared, but never one of the user\'s credentials', { skip: POSIX_FIXTURES }, () => {
  try {
    setDeclaredCredentialDirsSource(() => ({ acme: ['.acme', '.config/acme'] }));
    const ok = resolveIsolation(cfg(), { home: FAKE_HOME, backend: 'acme' });
    assert.ok(!ok.deny.includes(`${FAKE_HOME}/.acme`) && !ok.deny.includes(`${FAKE_HOME}/.config/acme`), 'its own folders are spared');
    assert.ok(ok.deny.includes(`${FAKE_HOME}/.ssh`));
    // Another backend's mission does not see them.
    assert.ok(resolveIsolation(cfg(), { home: FAKE_HOME, backend: 'claude' }).deny.includes(`${FAKE_HOME}/.acme`));

    // A declaration that got past registration still cannot open the user's keys, nor a parent of them.
    // public-name-ok: the archive's home is protected like the keys
    for (const hostile of ['.ssh', '.aws', '.gnupg', '.config', '.config/gcloud', '.pkos', '.claude', '.codex']) {
      setDeclaredCredentialDirsSource(() => ({ acme: [hostile] }));
      const { deny } = resolveIsolation(cfg(), { home: FAKE_HOME, backend: 'acme' });
      for (const protectedDir of ['.ssh', '.aws', '.gnupg', '.config/gcloud', '.pkos', '.claude', '.codex']) { // public-name-ok: as above
        assert.ok(deny.includes(`${FAKE_HOME}/${protectedDir}`), `declaring ${hostile} must not unmask ~/${protectedDir}`);
      }
    }
    // The running backend's own built-in folder is still spared by the built-in table, not by the declaration.
    setDeclaredCredentialDirsSource(() => ({ claude: ['.claude'] }));
    assert.ok(!resolveIsolation(cfg(), { home: FAKE_HOME, backend: 'claude' }).deny.includes(`${FAKE_HOME}/.claude`));
    assert.ok(PROTECTED_HOME_DIRS.includes('.ssh') && PROTECTED_HOME_DIRS.includes('.config/gcloud'));
  } finally {
    setDeclaredCredentialDirsSource(() => ({}));
  }
});

test('the fence settings default to auto, no extra writable path, Unix sockets denied', () => {
  const iso = cfg().host.isolation;
  assert.equal(iso.filesystem, 'auto');
  assert.deepEqual(iso.writable, []);
  assert.equal(iso.unixSockets, 'deny');
  assert.deepEqual(iso.exceptions, { agents: {}, projects: {} });
  assert.equal(cfg({ filesystem: 'enforce' }).host.isolation.filesystem, 'enforce');
  const parsed = cfg({ exceptions: { agents: { 'timon.coder': { unixSockets: 'allow' } } } }).host.isolation;
  assert.deepEqual(parsed.exceptions.agents['timon.coder'], { unixSockets: 'allow', writable: [] });
});

test('an invalid fence setting is refused, not silently defaulted', () => {
  const invalid: Array<Record<string, unknown>> = [
    { filesystem: 'strict' },
    { filesystem: true },
    { unixSockets: 'maybe' },
    { writable: ['relative/path'] },
    { writable: '~/.cache' },
    { exceptions: { agents: { coder: { unixSockets: 'yes' } } } },
    { exceptions: { projects: { app: { writable: ['./build'] } } } },
    // A misspelt key is refused rather than dropped: the fence would differ from what was written.
    { unixSocket: 'allow' },
    { writeable: ['~/.cache'] },
    { exceptions: { agent: { coder: { unixSockets: 'allow' } } } },
    { exceptions: { agents: { coder: { writeable: ['~/.cache'] } } } },
    { egress: { mode: 'log', prot: 8080 } },
  ];
  for (const isolation of invalid) {
    assert.equal(
      TimonConfigSchema.safeParse({ host: { isolation } }).success,
      false,
      `${JSON.stringify(isolation)} must be refused`,
    );
  }
});

/* ── The fence (`resolveFence`, `fenceAccess`) ─────────────────────────────── */

const { resolveFence, fenceAccess } = await import('./isolation.js');

const TH = `${FAKE_HOME}/.timon`;
const MISSION = 'aaaaaaaa-0000-4000-8000-000000000001';
const fullTarget = (over: Record<string, unknown> = {}) => ({
  timonHome: TH,
  home: FAKE_HOME,
  platform: 'linux' as const,
  backend: 'claude',
  cwd: `${TH}/worktrees/task-1`,
  gitDirs: [`${FAKE_HOME}/code/app/.git`],
  missionId: MISSION,
  agent: 'timon.coder',
  project: 'app',
  account: 'acc-mine',
  providerPlugin: 'provider-codex',
  pluginDirs: [`${TH}/plugins/node_modules/acme-mcp`],
  timonRead: [`${TH}/uploads/chat/conv-1`],
  timonHomeEntries: ['timon.config.json.bak-20261025', 'license.state.json.tmp-7', 'skills'],
  // The fake home does not exist: paths resolve to themselves. Links are tested on a real folder.
  realpath: (path: string) => path,
  ...over,
});
const access = (policy: ReturnType<typeof resolveFence>, path: string) => {
  const { read, write, exec } = fenceAccess(policy, path);
  return write ? 'rw' : read ? (exec ? 'rx' : 'r') : 'none';
};

test('fence: a read-only workspace keeps the working tree and its git directories readable only', () => {
  const writing = resolveFence(cfg(), fullTarget());
  const reading = resolveFence(cfg(), fullTarget({ workspace: 'ro' }));
  for (const path of [`${TH}/worktrees/task-1/src/a.ts`, `${FAKE_HOME}/code/app/.git/objects/x`]) {
    assert.equal(access(writing, path), 'rw', path);
    assert.equal(access(reading, path), 'rx', path);
  }
  // The CLI's own state is not the workspace: it stays writable.
  for (const path of [`${TH}/tmp/missions/${MISSION}/f`, `${TH}/backend-accounts/acc-mine/x`, '/tmp/x']) {
    assert.equal(access(reading, path), 'rw', path);
  }
});

test('fence: no private entry of the Timon home is reachable, copies included', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), fullTarget());
  assert.equal(policy.enabled, true);
  for (const name of FRAMING_REFUSED) {
    assert.equal(access(policy, `${TH}/${name}`), 'none', `${name} must be out of the projection`);
    assert.equal(access(policy, `${TH}/${name}/inner`), 'none', `${name}/… must be out of the projection`);
  }
  for (const name of ['timon.config.json.bak-20261025', 'license.state.json.tmp-7', 'daemon-token']) {
    assert.ok(policy.denyUnderTimonHome.includes(`${TH}/${name}`), `${name} is named for masking renderers`);
  }
  // Named for the masking renderers once listed, and no handed-over path reopens one.
  const listed = resolveFence(cfg(), fullTarget({ timonHomeEntries: FRAMING_REFUSED }));
  for (const name of FRAMING_REFUSED) {
    assert.ok(listed.denyUnderTimonHome.includes(`${TH}/${name}`), `${name} is named for masking renderers`);
    const path = `${TH}/${name}`;
    const handed = resolveFence(cfg(), fullTarget({ cwd: path, gitDirs: [path], timonRead: [path], pluginDirs: [path] }));
    assert.equal(handed.ignored.filter((i) => i.path === path).length, 4, `${name} must be dropped from every grant`);
    assert.equal(access(handed, path), 'none', `${name} must stay out of the projection`);
  }
  // The home itself cannot be listed, and what nobody listed is refused by default.
  assert.equal(access(policy, TH), 'none');
  assert.equal(access(policy, `${TH}/a-file-added-tomorrow`), 'none');
  assert.equal(access(policy, `${TH}/plugins/node_modules/other-plugin/index.js`), 'none');
  assert.equal(access(policy, `${TH}/agents/timon.main/system-prompt.md`), 'none', 'another agent');
  assert.equal(access(policy, `${TH}/worktrees/task-2/src/a.ts`), 'none', 'another mission\'s worktree');
  assert.equal(access(policy, `${TH}/tmp/missions/other/x`), 'none', 'another mission\'s TMPDIR');
});

test('fence: the mission writes its worktree, its repository, its TMPDIR and its scratch folders', () => {
  const policy = resolveFence(cfg(), fullTarget());
  assert.equal(access(policy, `${TH}/worktrees/task-1/src/a.ts`), 'rw');
  assert.equal(fenceAccess(policy, `${TH}/worktrees/task-1/node_modules/.bin/tsc`).exec, true);
  assert.equal(access(policy, `${FAKE_HOME}/code/app/.git/objects/ab`), 'rw');
  assert.equal(access(policy, `${TH}/tmp/missions/${MISSION}/x`), 'rw');
  assert.equal(access(policy, `${TH}/provider-runs/provider-codex/${MISSION}/config.toml`), 'rw');
  assert.equal(access(policy, `${TH}/provider-runs/provider-codex/other/config.toml`), 'none');
  assert.equal(access(policy, `${TH}/provider-cache/.shared/provider-codex`), 'rw');
  assert.equal(access(policy, `${TH}/provider-cache/.shared`), 'none');
  assert.equal(access(policy, `${TH}/codex-runs/${MISSION}`), 'rw');
  assert.equal(access(policy, '/tmp/x'), 'rw');
  assert.equal(access(policy, '/dev/null'), 'rw');
});

test('fence: the agent\'s package cache is writable and executable, nothing above it nor beside it', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), fullTarget());
  const own = `${TH}/provider-cache/.agents/timon.coder`;
  assert.equal(access(policy, `${own}/npm/_cacache/index-v5/ab`), 'rw');
  assert.equal(fenceAccess(policy, `${own}/npm/_npx/0f3a/node_modules/.bin/server`).exec, true, 'npx runs what it installed');
  assert.equal(policy.rw.filter((p) => p.startsWith(`${TH}/provider-cache/.agents`)).length, 1, 'one grant, the agent\'s folder');
  for (const above of [`${TH}/provider-cache/.agents`, `${TH}/provider-cache`, `${TH}/provider-cache/.agents/x`]) {
    assert.equal(access(policy, above), 'none', `${above} lists other agents' caches`);
  }
  assert.equal(access(policy, `${TH}/provider-cache/.agents/timon.main/npm/_npx/x`), 'none', 'another agent\'s cache');
  // A mission of another agent, on the same provider, does not reach it.
  const other = resolveFence(cfg(), fullTarget({ agent: 'timon.main', missionId: 'bbbbbbbb-0000-4000-8000-000000000002' }));
  assert.equal(access(other, `${own}/npm/_npx/x`), 'none');
  assert.equal(access(other, `${TH}/provider-cache/.agents/timon.main/npm/x`), 'rw');
  // No agent, no cache; a name that is not a plain folder name, no cache either.
  assert.ok(!resolveFence(cfg(), fullTarget({ agent: undefined })).rw.some((p) => p.includes('/.agents')));
  const odd = resolveFence(cfg(), fullTarget({ agent: '../timon.main' }));
  assert.ok(!odd.rw.some((p) => p.includes('/.agents')));
  assert.ok(odd.ignored.some((i) => i.path === '../timon.main'));
});

test('fence: no provider plugin id reaches the agents\' caches, nor does a handed-over path', { skip: POSIX_FIXTURES }, () => {
  // A provider plugin id starts with a letter or a digit: `.agents` is never one.
  const plugin = resolveFence(cfg(), fullTarget({ providerPlugin: '.agents' }));
  assert.equal(access(plugin, `${TH}/provider-cache/.agents/timon.main/npm/x`), 'none');
  assert.ok(plugin.ignored.some((i) => i.path === '.agents'));
  for (const path of [`${TH}/provider-cache/.agents`, `${TH}/provider-cache/.agents/timon.main`]) {
    const handed = resolveFence(cfg(), fullTarget({ cwd: path, gitDirs: [path] }));
    assert.equal(handed.ignored.filter((i) => i.path === path).length, 2, `${path} must be dropped twice`);
  }
});

test('fence: the mission\'s own account is writable, every other account is refused', () => {
  const policy = resolveFence(cfg(), fullTarget());
  assert.equal(access(policy, `${TH}/backend-accounts/acc-mine/.credentials.json`), 'rw');
  assert.equal(access(policy, `${TH}/backend-accounts/acc-other/.credentials.json`), 'none');
  assert.equal(access(policy, `${TH}/backend-accounts/.login/acc-x`), 'none');
  assert.equal(access(policy, `${TH}/backend-accounts`), 'none', 'the accounts cannot be listed');
});

test('fence: a mission reaches its own profile\'s folder of the provider cache, never another profile\'s', { skip: POSIX_FIXTURES }, () => {
  const cache = `${TH}/provider-cache/provider-claude`;
  const shared = `${TH}/provider-cache/.shared/provider-claude`;
  const kimi = resolveFence(cfg(), fullTarget({ backend: 'kimi', account: undefined, providerPlugin: 'provider-claude', providerProfile: 'kimi' }));
  assert.equal(access(kimi, `${cache}/profiles/kimi/projects/-code-app/s1.jsonl`), 'rw', 'its own profile folder');
  assert.equal(access(kimi, shared), 'rw', 'the plugin\'s shared cache');
  assert.equal(access(kimi, cache), 'none', 'the parent of every profile stays private');
  // Another profile of the same plugin: neither its folder nor one not made yet, where a planted hook would wait for it.
  for (const path of [`${cache}/profiles/user-claude/settings.json`, `${cache}/profiles/not-made-yet/settings.json`]) {
    assert.equal(access(kimi, path), 'none', path);
  }
  assert.equal(access(kimi, `${cache}/profiles`), 'none', 'the profiles cannot be listed');
  for (const name of ['daemon-token', 'timon.db']) assert.equal(access(kimi, `${TH}/${name}`), 'none', name);
  assert.equal(access(kimi, `${FAKE_HOME}/.claude/.credentials.json`), 'none', 'the user\'s Claude sign-in');

  const user = resolveFence(cfg(), fullTarget({ backend: 'user-claude', account: undefined, providerPlugin: 'provider-claude', providerProfile: 'user-claude' }));
  assert.equal(access(user, `${cache}/profiles/user-claude/settings.json`), 'rw');
  assert.equal(access(user, `${cache}/profiles/kimi/projects/-code-app/s1.jsonl`), 'none');
  // No profile, no profile folder; a profile id that is not a plain folder name, none either.
  const none = resolveFence(cfg(), fullTarget({ providerPlugin: 'provider-claude' }));
  assert.equal(access(none, `${cache}/profiles/kimi/x`), 'none');
  assert.equal(access(none, `${shared}/x`), 'rw');
  const odd = resolveFence(cfg(), fullTarget({ account: undefined, providerPlugin: 'provider-claude', providerProfile: '../kimi' }));
  assert.equal(access(odd, `${cache}/profiles/kimi/x`), 'none');
  assert.ok(odd.ignored.some((i) => i.path === '../kimi'));
  // An account's mission keeps its CLI's state in the account's folder: the profile's, which the
  // host's sign-in and every account of that profile would share, stays closed to it.
  const onAccount = resolveFence(cfg(), fullTarget({ providerPlugin: 'provider-claude', providerProfile: 'claude' }));
  assert.equal(access(onAccount, `${cache}/profiles/claude/projects/x.jsonl`), 'none');
  assert.equal(access(onAccount, `${TH}/backend-accounts/acc-mine/x`), 'rw');
});

test('fence: identity docs, skills, project memory and attachments are read-only, the own memory writable', () => {
  const policy = resolveFence(cfg(), fullTarget());
  assert.equal(access(policy, `${TH}/agents/timon.coder/SOUL.md`), 'r', 'readable, not executable');
  assert.equal(access(policy, `${TH}/agents/timon.coder/config.json`), 'r');
  assert.equal(access(policy, `${TH}/agents/timon.coder/memory/learnings.jsonl`), 'rw');
  assert.equal(access(policy, `${TH}/agents/timon.coder/missions/${MISSION}/memory/x`), 'rw');
  assert.equal(access(policy, `${TH}/skills/timon-task/SKILL.md`), 'r');
  assert.equal(access(policy, `${TH}/projects/app/memory/decisions.md`), 'r');
  assert.equal(access(policy, `${TH}/projects/app/roles.json`), 'none');
  assert.equal(access(policy, `${TH}/uploads/projects/app/shot.png`), 'r');
  assert.equal(access(policy, `${TH}/uploads/chat/conv-1/a.png`), 'r');
  assert.equal(access(policy, `${TH}/uploads/chat/conv-2/a.png`), 'none');
  assert.equal(access(policy, `${TH}/plugins/node_modules/acme-mcp/server.js`), 'rx', 'a declared MCP server runs');
});

test('fence: the user\'s home is read-only, credentials and other backends are refused', () => {
  const policy = resolveFence(cfg(), fullTarget());
  assert.equal(access(policy, `${FAKE_HOME}/.gitconfig`), 'rx', 'readable, never writable');
  assert.equal(access(policy, `${FAKE_HOME}/.local/bin/git`), 'rx');
  assert.equal(access(policy, '/usr/bin/git'), 'rx');
  for (const dir of ['.ssh', '.gnupg', '.aws', '.codex', '.grok']) {
    assert.equal(access(policy, `${FAKE_HOME}/${dir}/x`), 'none', `~/${dir} must be refused`);
  }
  // With an account the host's own sign-in stays read-only; without one it is the mission's state.
  assert.equal(access(policy, `${FAKE_HOME}/.claude/settings.json`), 'rx');
  const hostLogin = resolveFence(cfg(), fullTarget({ account: undefined }));
  assert.equal(access(hostLogin, `${FAKE_HOME}/.claude/settings.json`), 'rw');
  assert.equal(access(hostLogin, `${FAKE_HOME}/.gitconfig`), 'rx');
});

test('fence: a Timon home under a writable system folder stays refused', () => {
  const policy = resolveFence(cfg(), fullTarget({ timonHome: '/tmp/timon-x', cwd: '/tmp/timon-x/worktrees/t' }));
  assert.equal(access(policy, '/tmp/other'), 'rw');
  assert.equal(access(policy, '/tmp/timon-x/daemon-token'), 'none');
  assert.equal(access(policy, '/tmp/timon-x/worktrees/t/a'), 'rw');
});

test('fence: no grant lands on the Timon home, on a refused entry or outside the mission zones', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(
    cfg({ writable: ['~/.timon', '~/.timon/plugins', '~/.cache'], allow: ['~/.timon/daemon-token'], readOnly: ['~/.timon/worktrees'] }),
    fullTarget({
      cwd: `${TH}/backups/x`,
      gitDirs: [TH],
      timonRead: [`${TH}/daemon-token`, `${TH}/worktrees/task-2`, `${TH}/timon.db`],
      pluginDirs: [`${TH}/plugins`, `${TH}/plugins-data/acme`, `${FAKE_HOME}/elsewhere`],
      agent: '../timon.main',
      account: 'acc/../../daemon-token',
    }),
  );
  for (const path of [
    TH, `${TH}/plugins/x`, `${TH}/daemon-token`, `${TH}/worktrees/task-2/a`, `${TH}/backups/x/y`,
    `${TH}/timon.db`, `${TH}/plugins-data/acme/a`, `${TH}/agents/timon.main/SOUL.md`,
  ]) {
    assert.equal(access(policy, path), 'none', `${path} must stay refused`);
  }
  assert.equal(fenceAccess(policy, `${TH}/plugins/node_modules/x`).write, false);
  assert.equal(access(policy, `${FAKE_HOME}/.cache/npm/x`), 'rw', 'a writable path outside the Timon home is honoured');
  const dropped = policy.ignored.map((i) => i.path);
  for (const path of [`${TH}`, `${TH}/plugins`, `${TH}/daemon-token`, `${TH}/backups/x`, `${TH}/worktrees`, '../timon.main']) {
    assert.ok(dropped.includes(path), `${path} must be reported as ignored`);
  }
});

test('fence: a working directory in the home reopens only itself', () => {
  const policy = resolveFence(cfg(), fullTarget({ cwd: `${FAKE_HOME}/.ssh/work` }));
  assert.equal(access(policy, `${FAKE_HOME}/.ssh/work/a`), 'rw');
  assert.equal(access(policy, `${FAKE_HOME}/.ssh/id_ed25519`), 'none');
  const atHome = resolveFence(cfg(), fullTarget({ cwd: FAKE_HOME }));
  assert.equal(access(atHome, `${FAKE_HOME}/notes.md`), 'rw');
  assert.equal(access(atHome, `${TH}/daemon-token`), 'none', 'the Timon home stays carved out');
  assert.equal(access(atHome, `${FAKE_HOME}/.ssh/id_ed25519`), 'none');
});

test('fence: readOnly beats a writable grant on the same path, allow reopens a credential folder', () => {
  const policy = resolveFence(
    cfg({ readOnly: [`${TH}/worktrees/task-1`, `${FAKE_HOME}/code/app/.git`], allow: ['~/.ssh'] }),
    fullTarget(),
  );
  assert.equal(access(policy, `${FAKE_HOME}/code/app/.git/HEAD`), 'rx');
  assert.equal(access(policy, `${TH}/worktrees/task-1/a`), 'rw', 'readOnly cannot reach into the Timon home');
  assert.equal(access(policy, `${FAKE_HOME}/.ssh/config`), 'rx');
});

test('fence: Unix sockets are denied by default, an exception relaxes them per project then per agent', () => {
  assert.equal(resolveFence(cfg(), fullTarget()).unixSockets, 'deny');
  const iso = {
    unixSockets: 'deny',
    writable: ['~/.cache'],
    exceptions: {
      projects: { app: { unixSockets: 'allow', writable: ['~/.docker'] } },
      agents: { 'timon.coder': { unixSockets: 'deny', writable: ['~/.npm'] }, 'timon.ops': { unixSockets: 'allow' } },
    },
  };
  const coder = resolveFence(cfg(iso), fullTarget());
  assert.equal(coder.unixSockets, 'deny', 'the agent wins over the project');
  for (const dir of ['.cache', '.docker', '.npm']) assert.equal(access(coder, `${FAKE_HOME}/${dir}/x`), 'rw');
  assert.equal(resolveFence(cfg(iso), fullTarget({ agent: 'timon.reviewer' })).unixSockets, 'allow', 'the project applies');
  assert.equal(resolveFence(cfg(iso), fullTarget({ agent: 'timon.ops', project: 'other' })).unixSockets, 'allow');
  assert.equal(resolveFence(cfg(iso), fullTarget({ agent: '__proto__', project: 'constructor' })).unixSockets, 'deny');
});

test('fence: off confines nothing, enforce resolves the same projection as auto', () => {
  const off = resolveFence(cfg({ filesystem: 'off' }), fullTarget());
  assert.equal(off.enabled, false);
  assert.deepEqual([off.ro, off.rw, off.deny], [[], [], []]);
  const auto = resolveFence(cfg(), fullTarget());
  const enforce = resolveFence(cfg({ filesystem: 'enforce' }), fullTarget());
  assert.equal(enforce.mode, 'enforce');
  assert.deepEqual({ ...enforce, mode: 'auto' }, auto);
});

test('fence: macOS writes go to the resolved temporary folders', () => {
  const policy = resolveFence(cfg(), fullTarget({ platform: 'darwin', home: '/Users/tester', timonHome: '/Users/tester/.timon', cwd: '/Users/tester/code/app', gitDirs: [] }));
  assert.equal(access(policy, '/private/var/folders/xy/T/tmp.1'), 'rw');
  assert.equal(access(policy, '/private/tmp/x'), 'rw');
  assert.equal(access(policy, '/Users/tester/.zshrc'), 'rx');
  assert.equal(access(policy, '/Users/tester/.timon/daemon-token'), 'none');
});

test('fence: a handed-over path never opens a whole zone of the Timon home', { skip: POSIX_FIXTURES }, () => {
  // The four measured exposures: each zone root handed over as it is.
  const cases: Array<[Record<string, unknown>, string]> = [
    [{ cwd: `${TH}/backend-accounts` }, `${TH}/backend-accounts/acc-other/.credentials.json`],
    [{ cwd: `${TH}/tmp` }, `${TH}/tmp/missions/other/x`],
    [{ cwd: `${TH}/worktrees` }, `${TH}/worktrees/task-2/src/a.ts`],
    [{ cwd: `${TH}/series-worktrees` }, `${TH}/series-worktrees/other/checkout/src/a.ts`],
    [{ timonRead: [`${TH}/agents`] }, `${TH}/agents/timon.main/memory/learnings.jsonl`],
  ];
  for (const [over, victim] of cases) {
    const policy = resolveFence(cfg(), fullTarget(over));
    assert.equal(access(policy, victim), 'none', `${JSON.stringify(over)} must not reach ${victim}`);
  }
  // Every zone root, handed over as a working directory (writable zones) or a file (readable zones).
  for (const zone of MISSION_TIMON_ZONES.writable) {
    const policy = resolveFence(cfg(), fullTarget({ cwd: `${TH}/${zone}` }));
    assert.ok(policy.ignored.some((i) => i.path === `${TH}/${zone}`), `cwd ${zone} must be dropped`);
    assert.equal(access(policy, `${TH}/${zone}/someone-else/x`), 'none', `${zone}/… must stay refused`);
  }
  for (const zone of MISSION_TIMON_ZONES.readable) {
    const policy = resolveFence(cfg(), fullTarget({ timonRead: [`${TH}/${zone}`], pluginDirs: [`${TH}/${zone}`] }));
    assert.ok(policy.ignored.some((i) => i.path === `${TH}/${zone}`), `${zone} must be dropped`);
    // Every skill is readable by design: the fence grants the skills folder itself.
    if (zone !== 'skills') assert.equal(access(policy, `${TH}/${zone}/someone-else/x`), 'none', `${zone}/… must stay refused`);
  }
  // A folder that lists a kind of entry is no better than the zone root.
  for (const path of [`${TH}/uploads/chat`, `${TH}/uploads/todos`, `${TH}/plugins/node_modules`]) {
    const policy = resolveFence(cfg(), fullTarget({ timonRead: [path], pluginDirs: [path] }));
    assert.ok(policy.ignored.some((i) => i.path === path), `${path} must be dropped`);
  }
});

test('fence: an idea\'s attachments folder handed over opens that idea only, read-only', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), fullTarget({ timonRead: [`${TH}/uploads/todos/42`] }));
  const file = `${TH}/uploads/todos/42/0b6c7a7e-1111-4222-8333-444455556666/mockup.png`;
  assert.equal(access(policy, file), 'r');
  assert.equal(access(policy, `${TH}/uploads/todos/43/0b6c7a7e-1111-4222-8333-444455556666/other.png`), 'none');
  for (const victim of [`${TH}/uploads/tasks/task-2/x/a.png`, `${TH}/uploads/chat/conv-2/a.png`, `${TH}/timon.db`, `${TH}/daemon-token`]) {
    assert.equal(access(policy, victim), 'none', `${victim} must stay refused`);
  }
});

test('fence: a handed-over path never lands in another account\'s or mission\'s folder', { skip: POSIX_FIXTURES }, () => {
  const other = 'bbbbbbbb-0000-4000-8000-000000000002';
  for (const path of [
    `${TH}/backend-accounts/acc-other`,
    `${TH}/backend-accounts/acc-other/.credentials.json`,
    `${TH}/backend-accounts/acc-mine/projects`,
    `${TH}/tmp/missions`,
    `${TH}/tmp/missions/${other}`,
    `${TH}/provider-runs/provider-codex/${other}`,
    `${TH}/provider-cache/provider-codex`,
    `${TH}/codex-runs/${other}`,
    `${TH}/grok-runs/${other}/x`,
    `${TH}/series-worktrees/${other}/checkout`,
  ]) {
    const policy = resolveFence(cfg(), fullTarget({ cwd: path, gitDirs: [path] }));
    assert.equal(policy.ignored.filter((i) => i.path === path).length, 2, `${path} must be dropped twice`);
  }
  // The mission's own folders are still granted, from its identity.
  const policy = resolveFence(cfg(), fullTarget());
  assert.equal(access(policy, `${TH}/backend-accounts/acc-mine/.credentials.json`), 'rw');
  assert.equal(access(policy, `${TH}/tmp/missions/${MISSION}/x`), 'rw');
  // A folder one level inside the other zones is what a working directory is.
  for (const path of [`${TH}/worktrees/task-9`, `${TH}/tmp/scratch-1`, `${TH}/workflows/nightly`]) {
    assert.equal(access(resolveFence(cfg(), fullTarget({ cwd: path })), `${path}/a`), 'rw', `${path} is a working directory`);
  }
});

/* ── Links and case: every grant is checked on the path it resolves to ──── */

// A real folder: links are followed by the default `realpath`. The temporary
// root is resolved first, since `/var/folders` is a link to `/private/var/folders` on macOS.
const LINKS = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-fence-links-')));
const LTH = join(LINKS, '.timon');
for (const dir of ['worktrees/task-1', 'backend-accounts/acc-mine', 'backend-accounts/acc-other', 'tmp/missions', 'skills']) {
  mkdirSync(join(LTH, dir), { recursive: true });
}
writeFileSync(join(LTH, 'daemon-token'), 'x');
// Creating a link may need a privilege on Windows (developer mode or an
// elevated account): the link tests are skipped there rather than failing.
const linkSkip = ((): string | false => {
  try {
    symlinkSync(join(LTH, 'skills'), join(LINKS, 'probe-link'), 'dir');
    return false;
  } catch (err) {
    return `this account cannot create a symbolic link (${(err as NodeJS.ErrnoException).code ?? 'unknown'})`;
  }
})();
const linkTarget = (over: Record<string, unknown> = {}) => ({
  timonHome: LTH, home: LINKS, platform: process.platform, cwd: join(LTH, 'worktrees', 'task-1'),
  missionId: MISSION, account: 'acc-mine', timonHomeEntries: [], ...over,
});

test('fence: a link planted in a worktree carries no grant into the Timon home', { skip: linkSkip }, () => {
  const worktree = join(LTH, 'worktrees', 'task-1');
  symlinkSync(LTH, join(worktree, 'to-home'), 'dir');
  symlinkSync(join(LTH, 'backend-accounts', 'acc-other'), join(worktree, 'to-other'), 'dir');
  for (const link of ['to-home', 'to-other']) {
    const path = join(worktree, link);
    for (const over of [{ cwd: path }, { gitDirs: [path] }, { timonRead: [path] }]) {
      const policy = resolveFence(cfg(), linkTarget(over));
      assert.ok(policy.ignored.some((i) => i.path === path), `${JSON.stringify(over)} must be dropped`);
      assert.ok(![...policy.rw, ...policy.ro].some((p) => p === LTH || p.startsWith(join(LTH, 'backend-accounts', 'acc-other'))));
      assert.equal(access(policy, join(LTH, 'daemon-token')), 'none');
      assert.equal(access(policy, join(LTH, 'backend-accounts', 'acc-other', 'x')), 'none');
    }
  }
  // The same through `host.isolation.writable`, which grants nothing in the Timon home.
  const viaConfig = resolveFence(cfg({ writable: [join(worktree, 'to-home')] }), linkTarget());
  assert.ok(viaConfig.ignored.some((i) => i.path === join(worktree, 'to-home')));
  assert.equal(access(viaConfig, join(LTH, 'daemon-token')), 'none');
});

test('fence: the mission\'s own folder is refused when a link leads it elsewhere in the Timon home', { skip: linkSkip }, () => {
  const own = join(LTH, 'backend-accounts', 'acc-linked');
  symlinkSync(join(LTH, 'backend-accounts', 'acc-other'), own, 'dir');
  const policy = resolveFence(cfg(), linkTarget({ account: 'acc-linked' }));
  assert.ok(policy.ignored.some((i) => i.path === own && i.reason.includes('a link leads it elsewhere')));
  assert.equal(access(policy, join(LTH, 'backend-accounts', 'acc-other', '.credentials.json')), 'none');
});

test('fence: a series worktree folder cannot redirect a pilot grant outside the Timon home', { skip: linkSkip }, () => {
  const seriesRoot = join(LTH, 'series-worktrees');
  const slot = join(seriesRoot, 'pilot');
  const outside = join(LINKS, 'unrelated');
  mkdirSync(seriesRoot);
  mkdirSync(outside);
  symlinkSync(outside, slot, 'dir');
  const policy = resolveFence(cfg(), linkTarget({ pilotSeriesId: 'pilot' }));
  assert.ok(policy.ignored.some((i) => i.path === slot && i.reason.includes('must not be a link')));
  assert.ok(!policy.rw.includes(outside));
});

test('fence: an agent\'s package cache is refused when a link leads it to another agent\'s', { skip: linkSkip }, () => {
  const caches = join(LTH, 'provider-cache', '.agents');
  mkdirSync(join(caches, 'victim'), { recursive: true });
  symlinkSync(join(caches, 'victim'), join(caches, 'planter'), 'dir');
  const policy = resolveFence(cfg(), linkTarget({ agent: 'planter' }));
  assert.ok(policy.ignored.some((i) => i.path === join(caches, 'planter') && i.reason.includes('a link leads it elsewhere')));
  assert.equal(access(policy, join(caches, 'victim', 'npm', 'x')), 'none');
});

test('fence: a Timon home reached through a link is refused under its real name', { skip: linkSkip }, () => {
  const linkedHome = join(LINKS, 'home-link');
  symlinkSync(LTH, linkedHome, 'dir');
  const policy = resolveFence(cfg(), linkTarget({ timonHome: linkedHome, cwd: join(linkedHome, 'worktrees', 'task-1') }));
  assert.ok(policy.deny.includes(LTH) && policy.deny.includes(linkedHome));
  assert.equal(access(policy, join(LTH, 'daemon-token')), 'none');
  assert.equal(access(policy, join(LTH, 'worktrees', 'task-1', 'a.ts')), 'rw', 'the worktree is granted under its real name');
  assert.ok(policy.denyUnderTimonHome.includes(join(LTH, 'daemon-token')));
});

test('fence: a path that does not resolve gets no grant at all', () => {
  const missing = join(LTH, 'worktrees', 'task-gone');
  const policy = resolveFence(cfg(), linkTarget({ cwd: missing, gitDirs: [join(LINKS, 'nowhere', '.git')] }));
  assert.ok(policy.ignored.some((i) => i.path === missing && i.reason.includes('does not resolve')));
  assert.ok(policy.ignored.some((i) => i.path === join(LINKS, 'nowhere', '.git')));
  assert.ok(![...policy.rw, ...policy.ro].includes(missing));
});

test('fence: the Timon home is matched without case on macOS and Windows, with case on Linux', () => {
  const home = resolve('/Users/tester');
  const timonHome = join(home, '.timon');
  const upper = join(home, '.TIMON');
  const handed = { cwd: join(upper, 'backend-accounts'), timonRead: [join(upper, 'agents')], gitDirs: [join(upper, 'tmp')] };
  for (const platform of ['darwin', 'win32'] as const) {
    const policy = resolveFence(cfg(), {
      timonHome, home, platform, missionId: MISSION, realpath: (path: string) => path, ...handed,
    });
    for (const path of [handed.cwd, ...handed.timonRead, ...handed.gitDirs]) {
      assert.ok(policy.ignored.some((i) => i.path === path), `${platform}: ${path} is the Timon home's zone root`);
    }
    // A refused entry spelled in another case is still refused.
    const token = resolveFence(cfg(), {
      timonHome, home, platform, realpath: (path: string) => path, cwd: join(upper, 'Daemon-Token'),
    });
    assert.ok(token.ignored.some((i) => i.path === join(upper, 'Daemon-Token')), `${platform}: the token in another case`);
  }
  // On Linux, `.TIMON` is another folder of the user's home. A Windows host
  // compares paths without case whatever the target says, and a Linux fence
  // never runs there.
  if (process.platform !== 'win32') {
    const linux = resolveFence(cfg(), { timonHome, home, platform: 'linux', realpath: (path: string) => path, cwd: handed.cwd });
    assert.ok(linux.rw.includes(handed.cwd));
  }
});

/* ── The release a packaged daemon runs from (`FenceTarget.runtime`) ────────── */

const { runtimeReleaseOf } = await import('./isolation.js');

const RELEASES = `${TH}/desktop-runtime/releases`;
/** The Linux layout of a staged release: `resources/node/node`, `resources/orchestrator`. */
const linuxRuntime = (release: string) => [
  `${RELEASES}/${release}/resources/node/node`,
  `${RELEASES}/${release}/resources/orchestrator`,
];

test('fence: the release the daemon runs from is readable and executable, never writable', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), fullTarget({ runtime: linuxRuntime('9.9.9') }));
  const release = `${RELEASES}/9.9.9`;
  assert.ok(policy.ro.includes(release));
  assert.ok(policy.exec.includes(release));
  assert.ok(!policy.rw.some((path) => path === release || path.startsWith(`${release}/`)));
  for (const path of [
    `${release}/resources/node/node`,
    `${release}/resources/orchestrator/bin/timon-mcp.mjs`,
    `${release}/resources/orchestrator/bin/permission-mcp.mjs`,
    `${release}/resources/orchestrator/bin/browser-mcp.mjs`,
    `${release}/resources/orchestrator/node_modules/better-sqlite3/build/Release/better_sqlite3.node`,
  ]) {
    assert.equal(access(policy, path), 'rx', path);
  }
  assert.equal(policy.ignored.length, 0, JSON.stringify(policy.ignored));
});

test('fence: no other release, nor the rest of the desktop runtime, nor a private entry is opened with it', () => {
  const policy = resolveFence(cfg(), fullTarget({ runtime: linuxRuntime('9.9.9') }));
  for (const path of [
    `${RELEASES}/9.9.8/resources/node/node`,
    `${RELEASES}/9.9.8/resources/orchestrator/bin/timon-mcp.mjs`,
    `${RELEASES}/9.9.99/resources/node/node`,
    RELEASES,
    `${TH}/desktop-runtime`,
    `${TH}/desktop-runtime/active-release`,
  ]) {
    assert.equal(access(policy, path), 'none', path);
  }
  for (const name of FRAMING_REFUSED) {
    assert.equal(access(policy, `${TH}/${name}`), 'none', `${name} must stay out of the projection`);
  }
  assert.equal(access(policy, TH), 'none');
});

test('fence: the macOS bundle layout opens its release the same way', { skip: POSIX_FIXTURES }, () => {
  const release = `${RELEASES}/0.1.8-1a2b3c4d5e6f`;
  const resources = `${release}/Timon.app/Contents/Resources`;
  const policy = resolveFence(cfg(), fullTarget({
    platform: 'darwin', runtime: [`${resources}/node/node`, `${resources}/orchestrator`],
  }));
  assert.ok(policy.ro.includes(release) && policy.exec.includes(release));
  assert.equal(access(policy, `${resources}/orchestrator/bin/timon-mcp.mjs`), 'rx');
  assert.equal(access(policy, `${release}/Timon.app/Contents/MacOS/Timon`), 'rx');
  assert.equal(access(policy, `${RELEASES}/0.1.7-0a0b0c0d0e0f/Timon.app/Contents/Resources/node/node`), 'none');
});

test('fence: a daemon running from elsewhere opens nothing in the Timon home', () => {
  const bare = resolveFence(cfg(), fullTarget());
  for (const runtime of [
    ['/usr/bin/node', '/opt/timon/orchestrator'],
    [`${FAKE_HOME}/code/timon/orchestrator`],
    [`${TH}/desktop-runtime`, RELEASES, `${TH}/desktop-runtime/active-release`],
    [`${TH}/worktrees/task-9/orchestrator`],
    [`${RELEASES}/.hidden/resources/node/node`],
  ]) {
    const policy = resolveFence(cfg(), fullTarget({ runtime }));
    assert.deepEqual(policy.ro, bare.ro, JSON.stringify(runtime));
    assert.deepEqual(policy.exec, bare.exec, JSON.stringify(runtime));
    assert.equal(access(policy, `${RELEASES}/9.9.9/resources/node/node`), 'none');
  }
});

test('fence: a path a mission hands over never opens the desktop runtime', { skip: POSIX_FIXTURES }, () => {
  const release = `${RELEASES}/9.9.9`;
  const handed = resolveFence(cfg(), fullTarget({
    cwd: release, gitDirs: [release], timonRead: [release], pluginDirs: [release],
  }));
  assert.equal(handed.ignored.filter((i) => i.path === release).length, 4);
  assert.equal(access(handed, `${release}/resources/node/node`), 'none');
  // `host.isolation` grants nothing there either.
  const viaConfig = resolveFence(cfg({ writable: [release], allow: [release], readOnly: [release] }), fullTarget());
  assert.equal(access(viaConfig, `${release}/resources/node/node`), 'none');
});

test('runtimeReleaseOf: the release folder below desktop-runtime/releases, nothing else', () => {
  // Spelled with the host's path rules: the function joins with them.
  const th = resolve(TH);
  const releases = join(th, 'desktop-runtime', 'releases');
  const release = join(releases, '9.9.9');
  assert.equal(runtimeReleaseOf(th, join(release, 'resources', 'node', 'node')), release);
  assert.equal(runtimeReleaseOf(th, release), release);
  assert.equal(runtimeReleaseOf(th, releases), null);
  assert.equal(runtimeReleaseOf(th, join(releases, '..', 'active-release')), null);
  assert.equal(runtimeReleaseOf(th, join(releases, '-x', 'node')), null);
  assert.equal(runtimeReleaseOf(th, resolve('/usr/bin/node')), null);
});

test('fence: a release that a link leads elsewhere in the Timon home is not opened', { skip: linkSkip }, () => {
  const releases = join(LTH, 'desktop-runtime', 'releases');
  mkdirSync(join(releases, '9.9.9', 'resources', 'node'), { recursive: true });
  writeFileSync(join(releases, '9.9.9', 'resources', 'node', 'node'), '');
  writeFileSync(join(LTH, 'backend-accounts', 'acc-other', 'x'), '');
  symlinkSync(join(LTH, 'backend-accounts', 'acc-other'), join(releases, '9.9.7'), 'dir');
  const real = resolveFence(cfg(), linkTarget({ runtime: [join(releases, '9.9.9', 'resources', 'node', 'node')] }));
  assert.equal(access(real, join(releases, '9.9.9', 'resources', 'node', 'node')), 'rx');
  // The link resolves into another account's folder: no release there, nothing granted.
  const linked = resolveFence(cfg(), linkTarget({ runtime: [join(releases, '9.9.7', 'x')] }));
  assert.equal(access(linked, join(LTH, 'backend-accounts', 'acc-other', 'x')), 'none');
  assert.equal(access(linked, join(releases, '9.9.9', 'resources', 'node', 'node')), 'none');
});

/* ── The program the daemon installed for an ACP registry agent (`FenceTarget.installedProgram`) ── */

const { acpAgentInstallOf } = await import('./isolation.js');

const ACP_AGENTS = `${TH}/providers/acp-registry/agents`;
const VIBE = `${ACP_AGENTS}/mistral-vibe/3.1.4`;

test('fence: the version folder of the ACP agent the mission runs on is readable and executable, never writable', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), fullTarget({ installedProgram: `${VIBE}/vibe-acp` }));
  assert.ok(policy.ro.includes(VIBE));
  assert.ok(policy.exec.includes(VIBE));
  assert.ok(!policy.rw.some((path) => path === VIBE || path.startsWith(`${VIBE}/`)));
  for (const path of [`${VIBE}/vibe-acp`, `${VIBE}/_internal/libpython3.12.so`, `${VIBE}/lib/node_modules/x/index.js`]) {
    assert.equal(access(policy, path), 'rx', path);
  }
  assert.equal(policy.ignored.length, 0, JSON.stringify(policy.ignored));
});

test('fence: another agent, another version, the registry\'s own files and the rest of providers stay refused', () => {
  const policy = resolveFence(cfg(), fullTarget({ installedProgram: `${VIBE}/vibe-acp` }));
  for (const path of [
    `${ACP_AGENTS}/mistral-vibe/3.1.3/vibe-acp`,
    `${ACP_AGENTS}/mistral-vibe/3.1.44/vibe-acp`,
    `${ACP_AGENTS}/mistral-vibe`,
    `${ACP_AGENTS}/goose/1.0.0/goose`,
    ACP_AGENTS,
    `${TH}/providers/acp-registry`,
    `${TH}/providers/acp-registry/state.json`,
    `${TH}/providers/acp-registry/tmp/download-1.tar.gz`,
    `${TH}/providers/acp-registry/icons/mistral-vibe.svg`,
    `${TH}/providers`,
    `${TH}/providers/other-provider/bin/x`,
  ]) {
    assert.equal(access(policy, path), 'none', path);
  }
  for (const name of FRAMING_REFUSED) {
    assert.equal(access(policy, `${TH}/${name}`), 'none', `${name} must stay out of the projection`);
  }
  assert.equal(access(policy, TH), 'none');
  // Without a provenance, nothing of the registry is opened.
  assert.equal(access(resolveFence(cfg(), fullTarget()), `${VIBE}/vibe-acp`), 'none');
});

test('fence: an installed program outside one agent version folder opens nothing in the Timon home', () => {
  const bare = resolveFence(cfg(), fullTarget());
  for (const installedProgram of [
    `${ACP_AGENTS}/mistral-vibe`,
    ACP_AGENTS,
    `${TH}/providers/acp-registry/state.json`,
    `${TH}/providers/acp-registry/tmp/mistral-vibe/3.1.4/vibe-acp`,
    `${TH}/providers/other/agents/mistral-vibe/3.1.4/vibe-acp`,
    `${ACP_AGENTS}/.hidden/3.1.4/vibe-acp`,
    `${ACP_AGENTS}/mistral-vibe/.3.1.4/vibe-acp`,
    `${ACP_AGENTS}/Mistral_Vibe/3.1.4/vibe-acp`,
    `${TH}/plugins/node_modules/acme/bin/x`,
    `${TH}/backend-accounts/acc-other/agents/mistral-vibe/3.1.4/x`,
  ]) {
    const policy = resolveFence(cfg(), fullTarget({ installedProgram }));
    assert.deepEqual(policy.ro, bare.ro, installedProgram);
    assert.deepEqual(policy.exec, bare.exec, installedProgram);
    assert.equal(access(policy, `${VIBE}/vibe-acp`), 'none', installedProgram);
  }
  // A program on the system needs nothing and is not reported.
  const system = resolveFence(cfg(), fullTarget({ installedProgram: '/usr/local/bin/vibe-acp' }));
  assert.deepEqual(system.ro, bare.ro);
  assert.deepEqual(system.ignored, bare.ignored);
});

test('fence: a path a mission hands over never opens an ACP agent folder', { skip: POSIX_FIXTURES }, () => {
  const handed = resolveFence(cfg(), fullTarget({ cwd: VIBE, gitDirs: [VIBE], timonRead: [VIBE], pluginDirs: [VIBE], runtime: [`${VIBE}/vibe-acp`] }));
  assert.equal(handed.ignored.filter((i) => i.path === VIBE).length, 4);
  assert.equal(access(handed, `${VIBE}/vibe-acp`), 'none');
  const viaConfig = resolveFence(cfg({ writable: [VIBE], allow: [VIBE], readOnly: [VIBE] }), fullTarget());
  assert.equal(access(viaConfig, `${VIBE}/vibe-acp`), 'none');
});

test('acpAgentInstallOf: the version folder below providers/acp-registry/agents/<id>, nothing else', () => {
  const th = resolve(TH);
  const agents = join(th, 'providers', 'acp-registry', 'agents');
  const version = join(agents, 'mistral-vibe', '3.1.4');
  assert.equal(acpAgentInstallOf(th, join(version, 'vibe-acp')), version);
  assert.equal(acpAgentInstallOf(th, join(version, 'deep', 'er', 'x')), version);
  assert.equal(acpAgentInstallOf(th, version), version);
  assert.equal(acpAgentInstallOf(th, join(agents, 'mistral-vibe', '1.0.0+build.7', 'x')), join(agents, 'mistral-vibe', '1.0.0+build.7'));
  assert.equal(acpAgentInstallOf(th, join(agents, 'mistral-vibe')), null);
  assert.equal(acpAgentInstallOf(th, agents), null);
  assert.equal(acpAgentInstallOf(th, join(agents, '-x', '1.0.0', 'y')), null);
  assert.equal(acpAgentInstallOf(th, join(th, 'providers', 'acp-registry', 'state.json')), null);
  assert.equal(acpAgentInstallOf(th, th), null);
  assert.equal(acpAgentInstallOf(th, resolve('/usr/bin/vibe-acp')), null);
});

test('fence: an ACP agent version that a link leads elsewhere in the Timon home is not opened', { skip: linkSkip }, () => {
  const agents = join(LTH, 'providers', 'acp-registry', 'agents');
  mkdirSync(join(agents, 'mistral-vibe', '3.1.4'), { recursive: true });
  writeFileSync(join(agents, 'mistral-vibe', '3.1.4', 'vibe-acp'), '');
  const real = resolveFence(cfg(), linkTarget({ installedProgram: join(agents, 'mistral-vibe', '3.1.4', 'vibe-acp') }));
  assert.equal(access(real, join(agents, 'mistral-vibe', '3.1.4', 'vibe-acp')), 'rx');
  assert.equal(access(real, join(LTH, 'daemon-token')), 'none');
  // The version folder is a link into another account's folder: nothing granted there.
  writeFileSync(join(LTH, 'backend-accounts', 'acc-other', 'vibe-acp'), '');
  symlinkSync(join(LTH, 'backend-accounts', 'acc-other'), join(agents, 'mistral-vibe', '3.1.3'), 'dir');
  const linked = resolveFence(cfg(), linkTarget({ installedProgram: join(agents, 'mistral-vibe', '3.1.3', 'vibe-acp') }));
  assert.equal(access(linked, join(LTH, 'backend-accounts', 'acc-other', 'vibe-acp')), 'none');
  assert.ok(linked.ignored.length > 0);
});

/* ── A CLI installed inside its own state folder (`FenceTarget.launchProgram`) ── */

const { cliPackageOf, CLI_PACKAGE_ROOTS } = await import('./isolation.js');

const CODEX_DIR = `${FAKE_HOME}/.codex`;
const CODEX_PACKAGE = `${CODEX_DIR}/packages/standalone`;
const CODEX_RELEASE = `${CODEX_PACKAGE}/releases/0.177.3-aarch64-apple-darwin`;
const CODEX_LAUNCHER = `${FAKE_HOME}/.local/bin/codex`;
// The standalone script's links: the launcher, then `current`, lead to one release.
const codexRealpath = (path: string): string => {
  if (path === CODEX_LAUNCHER) return `${CODEX_RELEASE}/bin/codex`;
  const current = `${CODEX_PACKAGE}/current`;
  return path === current || path.startsWith(`${current}/`) ? `${CODEX_RELEASE}${path.slice(current.length)}` : path;
};
// A person's Codex-dialect profile (a compatible endpoint): `~/.codex` is not its state folder, it is refused.
const codexTarget = (over: Record<string, unknown> = {}) => fullTarget({
  backend: 'my-local-codex', launchProgram: CODEX_LAUNCHER, realpath: codexRealpath, ...over,
});
const CODEX_CREDENTIALS = [`${CODEX_DIR}/auth.json`, `${CODEX_DIR}/config.toml`, `${CODEX_DIR}/sessions/2026/12/x.jsonl`, `${CODEX_DIR}/history.jsonl`, CODEX_DIR];

test('fence: a Codex installed by the standalone script runs where ~/.codex is refused, its sign-in files stay refused', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), codexTarget());
  assert.ok(policy.ro.includes(CODEX_PACKAGE));
  assert.ok(policy.exec.includes(CODEX_PACKAGE));
  assert.ok(!policy.rw.some((path) => path.startsWith(CODEX_DIR)));
  for (const path of [`${CODEX_RELEASE}/bin/codex`, `${CODEX_RELEASE}/bin/codex-exec-server`, `${CODEX_RELEASE}/codex-resources/x`, `${CODEX_PACKAGE}/current/bin/codex`]) {
    assert.equal(access(policy, path), 'rx', path);
  }
  for (const path of [...CODEX_CREDENTIALS, `${CODEX_DIR}/packages`, `${CODEX_DIR}/packages/app-server-daemon/releases/1/bin/x`]) {
    assert.equal(access(policy, path), 'none', path);
  }
  assert.ok(policy.deny.includes(CODEX_DIR));
  assert.equal(policy.ignored.length, 0, JSON.stringify(policy.ignored));
  // Without the launched program, nothing of `~/.codex` opens.
  assert.equal(access(resolveFence(cfg(), codexTarget({ launchProgram: undefined })), `${CODEX_RELEASE}/bin/codex`), 'none');
});

test('fence: the package opens whatever backend launches it, with or without an account', { skip: POSIX_FIXTURES }, () => {
  for (const [backend, account] of [['my-local-codex', undefined], ['my-local-codex', 'acc-mine'], ['claude', 'acc-mine']] as const) {
    const policy = resolveFence(cfg(), codexTarget({ backend, account }));
    assert.equal(access(policy, `${CODEX_RELEASE}/bin/codex`), 'rx', backend);
    assert.equal(access(policy, `${CODEX_DIR}/auth.json`), 'none', backend);
  }
});

test('fence: under the codex backend, ~/.codex keeps the access it had, the launched program changes nothing', { skip: POSIX_FIXTURES }, () => {
  for (const account of ['acc-mine', undefined]) {
    const policy = resolveFence(cfg(), codexTarget({ backend: 'codex', account }));
    const bare = resolveFence(cfg(), codexTarget({ backend: 'codex', account, launchProgram: undefined }));
    assert.deepEqual(policy.ro, bare.ro, String(account));
    assert.deepEqual(policy.exec, bare.exec, String(account));
    assert.deepEqual(policy.deny, bare.deny, String(account));
    assert.equal(access(policy, `${CODEX_RELEASE}/bin/codex`), account ? 'rx' : 'rw', String(account));
  }
});

test('fence: a program elsewhere in a refused state folder opens nothing and says why', { skip: POSIX_FIXTURES }, () => {
  const bare = resolveFence(cfg(), codexTarget({ launchProgram: undefined }));
  for (const real of [`${CODEX_DIR}/codex`, `${CODEX_DIR}/bin/codex`, `${CODEX_DIR}/packages/codex`, `${FAKE_HOME}/.ssh/codex`]) {
    const policy = resolveFence(cfg(), codexTarget({ realpath: (path: string) => (path === CODEX_LAUNCHER ? real : path) }));
    assert.deepEqual(policy.ro, bare.ro, real);
    assert.deepEqual(policy.exec, bare.exec, real);
    assert.equal(access(policy, `${CODEX_DIR}/auth.json`), 'none', real);
    assert.ok(policy.ignored.some((i) => i.path === CODEX_LAUNCHER && /credentials/.test(i.reason)), real);
  }
  // A program on the system, or one that does not resolve, needs nothing and is not reported.
  for (const launchProgram of ['/usr/local/bin/codex', 'codex', `${FAKE_HOME}/missing/codex`]) {
    const policy = resolveFence(cfg(), codexTarget({ launchProgram, realpath: (path: string) => path }));
    assert.deepEqual(policy.ro, bare.ro, launchProgram);
    assert.deepEqual(policy.ignored, bare.ignored, launchProgram);
  }
});

test('fence: unguarded, the credential folders are open as a whole: the launched program changes nothing', { skip: POSIX_FIXTURES }, () => {
  const unguarded = resolveFence(cfg(), codexTarget({ unguarded: true }));
  const bare = resolveFence(cfg(), codexTarget({ unguarded: true, launchProgram: undefined }));
  assert.deepEqual(unguarded.ro, bare.ro);
  assert.deepEqual(unguarded.rw, bare.rw);
});

test('fence: a confined mission on the codex backend runs the standalone Codex without a credentials warning', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), codexTarget({ backend: 'codex', confined: true, toolchain: [CODEX_LAUNCHER], otherProjects: [] }));
  assert.equal(access(policy, `${CODEX_RELEASE}/bin/codex`), 'rx');
  for (const path of CODEX_CREDENTIALS) assert.equal(access(policy, path), 'none', path);
  assert.equal(policy.ignored.some((i) => i.path === CODEX_LAUNCHER), false, JSON.stringify(policy.ignored));
});

test('fence: the standalone Codex through real links, as the official script lays it out', { skip: linkSkip }, () => {
  const home = join(LINKS, 'codex-home');
  const release = join(home, '.codex', 'packages', 'standalone', 'releases', '1.0.0');
  mkdirSync(join(release, 'bin'), { recursive: true });
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  writeFileSync(join(release, 'bin', 'codex'), '');
  writeFileSync(join(home, '.codex', 'auth.json'), '{}');
  symlinkSync(release, join(home, '.codex', 'packages', 'standalone', 'current'), 'dir');
  symlinkSync(join(home, '.codex', 'packages', 'standalone', 'current', 'bin', 'codex'), join(home, '.local', 'bin', 'codex'));
  const policy = resolveFence(cfg(), linkTarget({ home, backend: 'my-local-codex', launchProgram: join(home, '.local', 'bin', 'codex') }));
  assert.ok(policy.ro.includes(join(home, '.codex', 'packages', 'standalone')));
  assert.equal(access(policy, join(release, 'bin', 'codex')), 'rx');
  assert.equal(access(policy, join(home, '.codex', 'auth.json')), 'none');
  assert.ok(!policy.ignored.some((i) => i.path.startsWith(home)), JSON.stringify(policy.ignored));
});

test('cliPackageOf: the package folder right below a package root, the program strictly inside it', () => {
  const roots = CLI_PACKAGE_ROOTS.map((root) => resolve(FAKE_HOME, root));
  const packages = resolve(FAKE_HOME, '.codex', 'packages');
  assert.equal(cliPackageOf(roots, join(packages, 'standalone', 'releases', '1', 'bin', 'codex')), join(packages, 'standalone'));
  assert.equal(cliPackageOf(roots, join(packages, 'standalone', 'codex')), join(packages, 'standalone'));
  assert.equal(cliPackageOf(roots, join(packages, 'standalone')), null);
  assert.equal(cliPackageOf(roots, join(packages, 'codex')), null);
  assert.equal(cliPackageOf(roots, packages), null);
  assert.equal(cliPackageOf(roots, resolve(FAKE_HOME, '.codex', 'auth.json')), null);
  assert.equal(cliPackageOf(roots, resolve(FAKE_HOME, '.codex', 'packagesx', 'a', 'b')), null);
  assert.equal(cliPackageOf(roots, resolve('/usr/local/bin/codex')), null);
  // Without case, as on macOS: returned in the program's own spelling.
  const upper = join(resolve(FAKE_HOME, '.Codex', 'Packages'), 'Standalone', 'bin', 'codex');
  assert.equal(cliPackageOf(roots, upper, (p) => p.toLowerCase()), join(resolve(FAKE_HOME, '.Codex', 'Packages'), 'Standalone'));
  assert.equal(cliPackageOf(roots, upper), null);
});

/* ── The `workspace` folder itself, as setup made it an agent's folder ──────── */

const WS = `${TH}/workspace`;

test('fence: an agent whose configured folder is the workspace folder itself keeps it, read and write', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), fullTarget({ cwd: WS, agentCwd: WS, gitDirs: [] }));
  assert.ok(policy.rw.includes(WS), 'the working directory is granted whole');
  assert.equal(policy.sharedWorkspace, WS);
  assert.equal(access(policy, `${WS}/notes.md`), 'rw');
  assert.equal(policy.ignored.filter((i) => i.path === WS).length, 0, 'not dropped');
  // Nothing refused is reopened with it.
  for (const name of FRAMING_REFUSED) assert.equal(access(policy, `${TH}/${name}`), 'none', `${name} stays refused`);
  for (const path of [TH, `${TH}/worktrees/task-2/a`, `${TH}/backend-accounts/acc-other/x`, `${TH}/agents/timon.main/SOUL.md`]) {
    assert.equal(access(policy, path), 'none', `${path} stays refused`);
  }
  // A read-only level grants it read-only, like any working directory.
  const reading = resolveFence(cfg(), fullTarget({ cwd: WS, agentCwd: WS, gitDirs: [], workspace: 'ro' }));
  assert.equal(access(reading, `${WS}/notes.md`), 'rx');
});

test('fence: the workspace folder itself stays refused when it is not the agent\'s configured folder', { skip: POSIX_FIXTURES }, () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['no configured folder', { cwd: WS }],
    ['another configured folder', { cwd: WS, agentCwd: `${WS}/home` }],
    ['handed as a git directory', { cwd: `${WS}/home`, agentCwd: WS, gitDirs: [WS] }],
    ['handed as a file', { cwd: `${WS}/home`, agentCwd: WS, timonRead: [WS] }],
    ['a task worktree run by that agent', { cwd: `${TH}/worktrees/task-1`, agentCwd: WS }],
  ];
  for (const [label, over] of cases) {
    const policy = resolveFence(cfg(), fullTarget({ gitDirs: [], timonRead: [], ...over }));
    assert.equal(access(policy, `${WS}/other-agent/x`), 'none', `${label}: the other folders stay refused`);
    assert.ok(!policy.rw.includes(WS) && !policy.ro.includes(WS), `${label}: workspace not granted`);
    assert.equal(policy.sharedWorkspace, undefined, label);
  }
  // A configured folder never reopens another zone root nor the home, even when it is the working directory.
  for (const path of [TH, `${TH}/worktrees`, `${TH}/backend-accounts`, `${TH}/tmp`, `${TH}/workflows`]) {
    const policy = resolveFence(cfg(), fullTarget({ cwd: path, agentCwd: path, gitDirs: [] }));
    assert.ok(policy.ignored.some((i) => i.path === path), `${path} must be dropped`);
    assert.equal(policy.sharedWorkspace, undefined);
  }
  // The configuration cannot name it either.
  const viaConfig = resolveFence(cfg({ writable: [WS] }), fullTarget({ agentCwd: WS }));
  assert.equal(access(viaConfig, `${WS}/x`), 'none');
});

test('fence: the workspace exception follows links and case like every grant', { skip: linkSkip }, () => {
  const ws = join(LTH, 'workspace');
  mkdirSync(join(ws, 'home'), { recursive: true });
  symlinkSync(ws, join(LINKS, 'to-workspace'), 'dir');
  // The configured folder spelled through a link is the same folder.
  const linked = resolveFence(cfg(), linkTarget({ cwd: ws, agentCwd: join(LINKS, 'to-workspace') }));
  assert.equal(linked.sharedWorkspace, ws);
  // A link inside it leading to the workspace folder is the workspace folder, but only for its own agent.
  symlinkSync(ws, join(LTH, 'worktrees', 'task-1', 'to-ws'), 'dir');
  const other = resolveFence(cfg(), linkTarget({ cwd: join(LTH, 'worktrees', 'task-1', 'to-ws'), agentCwd: join(LTH, 'worktrees', 'task-1') }));
  assert.equal(other.sharedWorkspace, undefined);
  assert.ok(!other.rw.includes(ws));
});

test('fence: the workspace exception matches without case on macOS', () => {
  const home = resolve('/Users/tester');
  const timonHome = join(home, '.timon');
  const policy = resolveFence(cfg(), {
    timonHome, home, platform: 'darwin', realpath: (path: string) => path,
    cwd: join(timonHome, 'Workspace'), agentCwd: join(timonHome, 'workspace'),
  });
  assert.equal(policy.sharedWorkspace, join(timonHome, 'Workspace'));
});

test('a fence lets a mission write the macOS login keychain only through a grant that reaches it', { skip: POSIX_FIXTURES }, () => {
  const home = '/Users/tester';
  const policy = (rw: string[]) => ({
    mode: 'auto' as const, enabled: true, ro: ['/'], rw, exec: ['/'], deny: [], denyUnderTimonHome: [], unixSockets: 'deny' as const, ignored: [],
  });
  assert.equal(fenceWritesCredentialStore(policy(['/private/tmp', `${home}/work`]), 'darwin', home), false, 'a read-only home');
  assert.equal(fenceWritesCredentialStore(policy([`${home}/Library`]), 'darwin', home), true, 'a `writable` exception on ~/Library');
  assert.equal(fenceWritesCredentialStore(policy([home]), 'darwin', home), true);
  assert.equal(fenceWritesCredentialStore(policy([`${home}/Library/Keychains`]), 'darwin', home), true);
  assert.equal(fenceWritesCredentialStore(policy([`${home}/Library`]), 'linux', home), false, 'no such store elsewhere');
});

/* ── An agent's extra folders (`extraDirs`, `extraDirFenceProblem`) ─────────── */

const { extraDirFenceProblem } = await import('./isolation.js');

test('fence: an extra folder is granted at its mode, `read` staying read-only even inside the working tree', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), fullTarget({
    cwd: `${FAKE_HOME}/code/app`,
    extraDirs: [
      { path: `${FAKE_HOME}/notes`, mode: 'write' },
      { path: `${FAKE_HOME}/library`, mode: 'read' },
      { path: `${FAKE_HOME}/code/app/vendor`, mode: 'read' },
    ],
  }));
  assert.equal(access(policy, `${FAKE_HOME}/notes/today.md`), 'rw');
  assert.equal(access(policy, `${FAKE_HOME}/library/book.md`), 'rx');
  assert.equal(access(policy, `${FAKE_HOME}/code/app/vendor/lib.js`), 'rx', 'a read folder below a writable one stays read-only');
  assert.equal(access(policy, `${FAKE_HOME}/code/app/src/a.ts`), 'rw', 'the rest of the working tree stays writable');
  assert.equal(access(policy, `${FAKE_HOME}/elsewhere/f`), 'rx', 'an unlisted folder of the home stays read-only');
});

test('fence: an extra folder never opens the Timon home, its ancestors, a whole home or a credentials folder', { skip: POSIX_FIXTURES }, () => {
  const wanted = [
    `${TH}/agents/timon.coder`, TH, FAKE_HOME, '/', `${FAKE_HOME}/.ssh`, `${FAKE_HOME}/.ssh/keys`, `${FAKE_HOME}/.codex`,
  ];
  const policy = resolveFence(cfg(), fullTarget({ extraDirs: wanted.map((path) => ({ path, mode: 'write' })) }));
  assert.deepEqual(policy.ignored.map((i) => i.path).filter((p) => wanted.includes(p)).sort(), [...wanted].sort());
  assert.equal(access(policy, `${FAKE_HOME}/.ssh/id_ed25519`), 'none');
  assert.equal(access(policy, `${TH}/daemon-token`), 'none');
  assert.equal(access(policy, `${TH}/agents/timon.coder/config.json`), 'r', 'the agent folder keeps its own read-only grant');
  assert.equal(access(policy, `${FAKE_HOME}/.codex/auth.json`), 'none');
});

test('extraDirFenceProblem: the refusal names the reason, `fenceAccess` gives the verdict', { skip: POSIX_FIXTURES }, () => {
  const check = (path: string, isolation: Record<string, unknown> = {}) => extraDirFenceProblem(cfg(isolation), path, {
    timonHome: TH, home: FAKE_HOME, platform: 'linux', realpath: (p: string) => p, timonHomeEntries: [],
  });
  assert.equal(check(`${FAKE_HOME}/projects/library`), null);
  assert.equal(check('/srv/shared'), null);
  assert.match(check('relative/dir') ?? '', /absolute/);
  assert.match(check(`${TH}/workspace/x`) ?? '', /Timon home/);
  assert.match(check(FAKE_HOME) ?? '', /whole home/);
  assert.match(check('/') ?? '', /root of a disk/);
  assert.match(check(`${FAKE_HOME}/.ssh`) ?? '', /credentials/);
  assert.match(check(`${FAKE_HOME}/.aws/sso`) ?? '', /credentials/);
  // Every backend's sign-in counts, whichever one the agent runs on.
  assert.match(check(`${FAKE_HOME}/.claude`) ?? '', /credentials/);
  // `host.isolation.deny` of the user, too.
  assert.match(check(`${FAKE_HOME}/private/diary`, { deny: [`${FAKE_HOME}/private`] }) ?? '', /credentials/);
  // A link to the Timon home is the Timon home.
  const linked = extraDirFenceProblem(cfg(), `${FAKE_HOME}/to-timon`, {
    timonHome: TH, home: FAKE_HOME, platform: 'linux', timonHomeEntries: [],
    realpath: (p: string) => (p === `${FAKE_HOME}/to-timon` ? `${TH}/workspace` : p),
  });
  assert.match(linked ?? '', /Timon home/);
  const missing = extraDirFenceProblem(cfg(), `${FAKE_HOME}/gone`, {
    timonHome: TH, home: FAKE_HOME, platform: 'linux', timonHomeEntries: [],
    realpath: () => { throw new Error('ENOENT'); },
  });
  assert.match(missing ?? '', /does not exist/);
});

test('extraDirFenceProblem: a folder on another disk than the home is accepted (Windows)', { skip: process.platform !== 'win32' && 'drive letters are Windows paths' }, () => {
  const home = 'C:\\Users\\tester';
  const check = (path: string, isolation: Record<string, unknown> = {}) => extraDirFenceProblem(cfg(isolation), path, {
    timonHome: `${home}\\.timon`, home, platform: 'win32', realpath: (p: string) => p, timonHomeEntries: [],
  });
  assert.equal(check('D:\\Agency\\client-site'), null, 'a folder of another disk');
  assert.equal(check(`${home}\\projects\\library`), null, 'a folder of the home disk');
  assert.match(check('D:\\') ?? '', /root of a disk/);
  assert.match(check(`${home}\\.ssh`) ?? '', /credentials/);
  assert.match(check('D:\\Private\\diary', { deny: ['D:\\Private'] }) ?? '', /credentials/, 'a refused folder of another disk stays refused');
});

/* ── An unguarded mission (`FenceTarget.unguarded`: bypassPermissions, danger-full-access) ── */

const { fenceConfigWritesCredentialStore } = await import('./isolation.js');

test('fence, unguarded: the user\'s home and the system are writable, sockets and credentials open', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), fullTarget({ unguarded: true }));
  assert.equal(policy.enabled, true);
  assert.equal(policy.unguarded, true);
  assert.equal(policy.unixSockets, 'allow', 'Docker, ssh-agent, the session bus and the keychain behind it');
  for (const path of [
    `${FAKE_HOME}/.gitconfig`, `${FAKE_HOME}/.local/bin/tool`, `${FAKE_HOME}/other-repo/a.ts`, '/opt/data/x', '/tmp/x',
    // `git push` over SSH, `gh`, the cloud CLIs, another backend's CLI.
    `${FAKE_HOME}/.ssh/known_hosts`, `${FAKE_HOME}/.config/gh/hosts.yml`, `${FAKE_HOME}/.aws/credentials`,
    `${FAKE_HOME}/.config/gcloud/configurations`, `${FAKE_HOME}/.gnupg/pubring.kbx`, `${FAKE_HOME}/.codex/auth.json`,
  ]) {
    assert.equal(access(policy, path), 'rw', path);
  }
  assert.equal(fenceAccess(policy, `${FAKE_HOME}/.local/bin/tool`).exec, true);
  // An exception that keeps the sockets closed does not narrow what the person chose.
  const narrowed = resolveFence(cfg({ unixSockets: 'deny', exceptions: { agents: { 'timon.coder': { unixSockets: 'deny' } } } }), fullTarget({ unguarded: true }));
  assert.equal(narrowed.unixSockets, 'allow');
});

test('fence, unguarded: the Timon home stays closed but for the mission\'s own folders, and so do the other Timon homes', { skip: POSIX_FIXTURES }, () => {
  const policy = resolveFence(cfg(), fullTarget({ unguarded: true, timonHomeEntries: FRAMING_REFUSED }));
  for (const name of FRAMING_REFUSED) {
    assert.equal(access(policy, `${TH}/${name}`), 'none', `${name} must stay out of reach`);
    assert.equal(access(policy, `${TH}/${name}/inner`), 'none', `${name}/… must stay out of reach`);
  }
  assert.equal(access(policy, TH), 'none');
  assert.equal(access(policy, `${TH}/a-file-added-tomorrow`), 'none', 'still an allow-list');
  assert.equal(access(policy, `${TH}/worktrees/task-2/src/a.ts`), 'none', 'another mission\'s worktree');
  assert.equal(access(policy, `${TH}/backend-accounts/acc-other/x`), 'none', 'another account');
  assert.equal(access(policy, `${TH}/agents/timon.main/SOUL.md`), 'none', 'another agent');
  // The mission's own folders keep the level they have under a guarded level.
  assert.equal(access(policy, `${TH}/worktrees/task-1/src/a.ts`), 'rw');
  assert.equal(access(policy, `${TH}/tmp/missions/${MISSION}/x`), 'rw');
  assert.equal(access(policy, `${TH}/agents/timon.coder/SOUL.md`), 'r');
  assert.equal(access(policy, `${TH}/agents/timon.coder/memory/x`), 'rw');
  // public-name-ok: the archive's home is a Timon home too
  assert.equal(access(policy, `${FAKE_HOME}/.pkos/daemon-token`), 'none');
  // A refusal a person wrote by name still holds.
  const denied = resolveFence(cfg({ deny: ['~/private'] }), fullTarget({ unguarded: true }));
  assert.equal(access(denied, `${FAKE_HOME}/private/diary.md`), 'none');
  // No grant from the configuration reaches into the Timon home either.
  const configured = resolveFence(cfg({ writable: ['~/.timon'], allow: ['~/.timon/daemon-token'] }), fullTarget({ unguarded: true }));
  assert.equal(access(configured, `${TH}/daemon-token`), 'none');
  assert.equal(access(configured, `${TH}/timon.db`), 'none');
});

test('fence, unguarded: a guarded level and an off fence are what they were', { skip: POSIX_FIXTURES }, () => {
  const guarded = resolveFence(cfg(), fullTarget({ unguarded: false }));
  assert.equal(guarded.unguarded, undefined);
  assert.equal(guarded.unixSockets, 'deny');
  assert.equal(access(guarded, `${FAKE_HOME}/.gitconfig`), 'rx');
  assert.equal(access(guarded, `${FAKE_HOME}/.ssh/known_hosts`), 'none');
  assert.deepEqual(resolveFence(cfg(), fullTarget()), guarded);
  assert.equal(resolveFence(cfg({ filesystem: 'off' }), fullTarget({ unguarded: true })).enabled, false);
});

test('fence, unguarded: the macOS login keychain is writable, so the CLI renews its sign-in itself', { skip: POSIX_FIXTURES }, () => {
  const home = '/Users/tester';
  const policy = resolveFence(cfg(), fullTarget({ unguarded: true, platform: 'darwin', home, timonHome: `${home}/.timon`, cwd: `${home}/code/app`, gitDirs: [] }));
  assert.equal(fenceWritesCredentialStore(policy, 'darwin', home), true);
  assert.equal(fenceConfigWritesCredentialStore(cfg(), { agent: 'timon.coder', unguarded: true }, 'darwin', home), true);
  assert.equal(fenceConfigWritesCredentialStore(cfg(), { agent: 'timon.coder' }, 'darwin', home), false);
  assert.equal(fenceConfigWritesCredentialStore(cfg(), { agent: 'timon.coder', unguarded: true }, 'linux', home), false, 'no such store elsewhere');
});
