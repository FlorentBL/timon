/**
 * Every mission's own temporary folder, fenced or not: where it lives, the
 * variables that point a CLI at it on each system, and its removal once the
 * mission is over, which owes nothing to the fence.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { missionTempEnv, missionTmpPath, prepareMissionTmpDir } from './mission-tmp.js';
import { purgeMissionTmpDirs } from './mission-fence-target.js';
import { outsideProjectPaths } from './cross-project-writes.js';

const home = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'mission-tmp-')));

test('a mission\'s temporary folder is created under the Timon home, owner-only', () => {
  const th = home();
  const dir = prepareMissionTmpDir(th, 'a1b2c3d4-0000-4000-8000-000000000001');
  assert.equal(dir, join(th, 'tmp', 'missions', 'a1b2c3d4-0000-4000-8000-000000000001'));
  assert.ok(existsSync(dir));
  if (process.platform !== 'win32') assert.equal(statSync(dir).mode & 0o777, 0o700);
  // Twice is harmless: the fence prepares the same folder for a fenced launch.
  assert.equal(prepareMissionTmpDir(th, 'a1b2c3d4-0000-4000-8000-000000000001'), dir);
});

test('an id that cannot name a folder gets none', () => {
  const th = home();
  for (const id of ['', '..', 'a/b', 'a\\b']) {
    assert.equal(missionTmpPath(th, id), null, id);
    assert.equal(prepareMissionTmpDir(th, id), null, id);
  }
  assert.equal(existsSync(join(th, 'tmp')), false);
});

test('TMPDIR everywhere, TEMP and TMP too on Windows', () => {
  const dir = join('C:', 'Users', 'me', '.timon', 'tmp', 'missions', 'm-1');
  assert.deepEqual(missionTempEnv(dir, 'win32'), { TMPDIR: dir, TEMP: dir, TMP: dir });
  for (const platform of ['linux', 'darwin'] as const) {
    assert.deepEqual(missionTempEnv('/home/me/.timon/tmp/missions/m-1', platform), { TMPDIR: '/home/me/.timon/tmp/missions/m-1' });
  }
});

test('the folder of a mission over is removed with what it holds, fence or not', () => {
  const th = home();
  const done = prepareMissionTmpDir(th, 'mission-done')!;
  const live = prepareMissionTmpDir(th, 'mission-live')!;
  writeFileSync(join(done, 'probe.txt'), 'scratch');
  writeFileSync(join(live, 'probe.txt'), 'scratch');
  const removed = purgeMissionTmpDirs(th, (id) => ({ live: id === 'mission-live' }));
  assert.deepEqual(removed, ['mission-done']);
  assert.equal(existsSync(done), false);
  assert.ok(existsSync(join(live, 'probe.txt')), 'a running mission keeps its files');
});

test('a write in the mission\'s own temporary folder is inside its ground; another mission\'s is not', () => {
  const th = home();
  const own = prepareMissionTmpDir(th, 'mission-own')!;
  const other = prepareMissionTmpDir(th, 'mission-other')!;
  const scope = { cwd: join(th, 'work'), projects: [], extraDirs: [], tmpDir: own };
  const temp = join(th, 'system-tmp');
  assert.deepEqual(outsideProjectPaths(scope, [join(own, 'probe', 'a.txt')], [], process.platform, temp), []);
  assert.deepEqual(outsideProjectPaths(scope, [join(other, 'a.txt')], [], process.platform, temp), [join(other, 'a.txt')]);
  // Without the folder in its scope (a scope read before this change), the same write is outside.
  assert.deepEqual(outsideProjectPaths({ ...scope, tmpDir: null }, [join(own, 'a.txt')], [], process.platform, temp), [join(own, 'a.txt')]);
});
