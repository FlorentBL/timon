import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-mission-writable-'));
const HOME = process.env.TIMON_HOME;

const { TimonConfigSchema } = await import('../config/schema.js');
const { fenceWritableRoots, missionWritableCause, missionWritableProblem, setMissionWritableRootsSource, writableRootKeys } = await import('./mission-writable.js');
const { clearHostCaches, HOST_CACHE_TTL_MS, setHostCacheClockForTest } = await import('./host-cache.js');

test('the Timon home holds executables only in the folders the daemon installs', () => {
  assert.equal(missionWritableProblem(join(HOME, 'plugins', 'p', 'bin', 'x')), null);
  assert.equal(missionWritableProblem(join(HOME, 'providers', 'acp-registry', 'agents', 'a', '1', 'x')), null);
  for (const zone of ['worktrees', 'tmp', 'backend-accounts', 'codex-runs', 'agents', 'workspace', 'a-folder-added-later']) {
    assert.ok(missionWritableProblem(join(HOME, zone, 'x')), zone);
  }
  assert.ok(missionWritableProblem('git'));
  assert.ok(missionWritableProblem(''));
  assert.equal(missionWritableProblem(join(tmpdir(), 'elsewhere', 'git')), null);
});

// POSIX paths written out: the arithmetic is the same on Windows.
test('the home folders the fence lets missions write are refused too', { skip: process.platform === 'win32' }, (t) => {
  const config = TimonConfigSchema.parse({
    host: {
      isolation: {
        writable: ['~/shared-bin'],
        exceptions: { agents: { a: { writable: ['/opt/agent-tools'] } }, projects: { p: { writable: ['~/proj-tools'] } } },
      },
    },
  });
  const roots = fenceWritableRoots(config, '/home/u');
  assert.deepEqual(roots, ['/home/u/shared-bin', '/opt/agent-tools', '/home/u/proj-tools']);
  setMissionWritableRootsSource(() => roots);
  t.after(() => setMissionWritableRootsSource(() => []));
  assert.ok(missionWritableProblem('/home/u/shared-bin/git', { platform: 'linux' }));
  assert.ok(missionWritableProblem('/opt/agent-tools/bin/git', { platform: 'linux' }));
  assert.equal(missionWritableProblem('/home/u/.local/bin/git', { platform: 'linux' }), null);
});

// TODO #1277: with no fence, the write list is part of a home every mission already writes.
test('with the isolation off, the write list refuses nothing; on, it still does', { skip: process.platform === 'win32' }, () => {
  const isolation = {
    writable: ['~/shared-bin'],
    exceptions: { agents: { a: { writable: ['/opt/agent-tools'] } }, projects: {} },
  };
  const off = TimonConfigSchema.parse({ host: { isolation: { ...isolation, filesystem: 'off' } } });
  assert.deepEqual(fenceWritableRoots(off, '/home/u'), []);
  for (const filesystem of ['auto', 'enforce'] as const) {
    const on = TimonConfigSchema.parse({ host: { isolation: { ...isolation, filesystem } } });
    assert.deepEqual(fenceWritableRoots(on, '/home/u'), ['/home/u/shared-bin', '/opt/agent-tools'], filesystem);
  }
});

test('a refusal names its cause and the configuration keys that list its folder', { skip: process.platform === 'win32' }, () => {
  const config = TimonConfigSchema.parse({
    host: {
      isolation: {
        writable: ['~/shared'],
        exceptions: { agents: { 'x.coder': { writable: ['~/shared/', '/opt/tools'] } }, projects: { p: { writable: ['~/shared'] } } },
      },
    },
  });
  const roots = fenceWritableRoots(config, '/home/u');
  assert.deepEqual(missionWritableCause('/home/u/shared/bin/tool', { platform: 'linux', extraRoots: roots }), { kind: 'write-list', root: '/home/u/shared' });
  assert.deepEqual(missionWritableCause(join(HOME, 'tmp', 'tool')), { kind: 'timon-home' });
  assert.deepEqual(missionWritableCause('tool'), { kind: 'relative' });
  assert.deepEqual(missionWritableCause('/srv/x/tool', { platform: 'linux', extraRoots: [], alsoRoots: ['/srv/x'] }), { kind: 'also', root: '/srv/x' });
  assert.equal(missionWritableCause('/usr/bin/tool', { platform: 'linux', extraRoots: roots }), null);
  assert.deepEqual(writableRootKeys(config, '/home/u/shared', '/home/u', 'linux'), [
    'host.isolation.writable', 'host.isolation.exceptions.agents.x.coder.writable', 'host.isolation.exceptions.projects.p.writable',
  ]);
  assert.deepEqual(writableRootKeys(config, '/opt/tools', '/home/u', 'linux'), ['host.isolation.exceptions.agents.x.coder.writable']);
  assert.deepEqual(writableRootKeys(config, '/opt', '/home/u', 'linux'), [], 'a parent folder is not the entry');
});

// The links of a path are remembered for one window (`host-cache.ts`): a link
// swapped to point into the Timon home is refused once it has passed, or at
// once when the caches are cleared; the write list is never remembered.
test('a swapped link is refused within one cache window, a write-list change at once', { skip: process.platform === 'win32' }, (t) => {
  let now = 1_000;
  setHostCacheClockForTest(() => now);
  t.after(() => setHostCacheClockForTest(null));
  const root = mkdtempSync(join(tmpdir(), 'timon-mw-link-'));
  const safe = join(root, 'safe');
  const planted = join(HOME, 'worktrees', 'w', 'bin');
  mkdirSync(safe, { recursive: true });
  mkdirSync(planted, { recursive: true });
  const link = join(root, 'bin');
  symlinkSync(safe, link);
  assert.equal(missionWritableProblem(link), null);
  rmSync(link);
  symlinkSync(planted, link);
  assert.equal(missionWritableProblem(link), null, 'within the window, the links read before stand');
  now += HOST_CACHE_TTL_MS;
  assert.equal(missionWritableProblem(link), 'inside the Timon home', 'the window passed: read again');
  rmSync(link);
  symlinkSync(safe, link);
  assert.ok(missionWritableProblem(link), 'cached again for this window');
  clearHostCaches();
  assert.equal(missionWritableProblem(link), null, 'cleared: read again at once');
  setMissionWritableRootsSource(() => [safe]);
  t.after(() => setMissionWritableRootsSource(() => []));
  assert.deepEqual(missionWritableCause(link), { kind: 'write-list', root: safe }, 'the write list is read live');
});

// Pure win32 arithmetic, whatever the system running the test.
test('win32: drive letters, case, another volume, and `~\\` are told apart', () => {
  const win = { platform: 'win32' as const, timonHome: 'C:\\Users\\user\\.timon', extraRoots: ['C:\\Users\\user\\shared-bin'] };
  assert.ok(missionWritableProblem('C:\\Users\\user\\.timon\\worktrees\\t\\git.exe', win));
  assert.ok(missionWritableProblem('c:\\users\\USER\\.TIMON\\Worktrees\\t\\git.exe', win), 'case-insensitive');
  assert.ok(missionWritableProblem('C:/Users/user/.timon/tmp/git.exe', win), 'forward slashes');
  assert.ok(missionWritableProblem('C:\\Users\\user\\.timon\\plugins\\..\\worktrees\\git.exe', win), 'no escape through `..`');
  assert.equal(missionWritableProblem('C:\\Users\\user\\.timon\\plugins\\p\\bin\\x.exe', win), null);
  assert.equal(missionWritableProblem('c:\\USERS\\user\\.timon\\PLUGINS\\p\\x.exe', win), null);
  assert.equal(missionWritableProblem('D:\\Users\\user\\.timon\\worktrees\\git.exe', win), null, 'another volume');
  assert.equal(missionWritableProblem('C:\\Users\\user\\.timon-old\\git.exe', win), null, 'a sibling sharing the prefix');
  assert.equal(missionWritableProblem('\\\\server\\share\\.timon\\worktrees\\git.exe', win), null);
  assert.ok(missionWritableProblem('c:\\users\\user\\SHARED-BIN\\git.exe', win), 'a fence write root, any case');
  assert.equal(missionWritableProblem('C:\\Program Files\\Git\\cmd\\git.exe', win), null);
  for (const relative of ['~\\bin\\git.exe', '~/bin/git.exe', 'C:git.exe', 'bin\\git.exe', '.', '']) {
    assert.ok(missionWritableProblem(relative, win), `relative: ${relative}`);
  }
});
