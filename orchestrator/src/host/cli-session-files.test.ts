/**
 * A CLI's session files are found by the session id in their names, in every
 * backend's state folder and in Timon's sign-in folders, without following a
 * link and without matching an id too short to be a session's.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliSessionRoots, findCliSessionFiles } from './cli-session-files.js';

test('the files and folders of a session are found by name, a link is never followed', () => {
  const root = mkdtempSync(join(tmpdir(), 'cli-sessions-'));
  const id = randomUUID();
  const project = join(root, 'projects', 'home-rom-app');
  mkdirSync(join(project, id, 'subagents'), { recursive: true });
  writeFileSync(join(project, `${id}.jsonl`), '{}\n');
  writeFileSync(join(project, `${randomUUID()}.jsonl`), '{}\n');
  const dated = join(root, 'sessions', '2026', '12', '04');
  mkdirSync(dated, { recursive: true });
  writeFileSync(join(dated, `rollout-2026-12-04T10-00-00-${id}.jsonl`), '{}\n');
  const elsewhere = mkdtempSync(join(tmpdir(), 'cli-elsewhere-'));
  writeFileSync(join(elsewhere, `${id}.jsonl`), '{}\n');
  try {
    symlinkSync(elsewhere, join(root, 'linked'), 'junction');
  } catch { /* links need a privilege on some Windows setups: the walk is the same without */ }

  const found = findCliSessionFiles(id, [root]).sort();
  assert.deepEqual(found, [
    join(project, id),
    join(project, `${id}.jsonl`),
    join(dated, `rollout-2026-12-04T10-00-00-${id}.jsonl`),
  ].sort());
  assert.deepEqual(findCliSessionFiles('abc', [root]), [], 'too short to be a session id');
  assert.deepEqual(findCliSessionFiles('../../etc', [root]), []);
});

test("the roots are the backends' folders under the home and Timon's sign-in folders", () => {
  const timonHome = mkdtempSync(join(tmpdir(), 'cli-timon-'));
  mkdirSync(join(timonHome, 'backend-accounts', 'acc1'), { recursive: true });
  mkdirSync(join(timonHome, 'backend-accounts', '.login'), { recursive: true });
  const home = mkdtempSync(join(tmpdir(), 'cli-home-'));
  const roots = cliSessionRoots(timonHome, home);
  assert.ok(roots.includes(join(home, '.claude')));
  assert.ok(roots.includes(join(home, '.codex')));
  assert.ok(roots.includes(join(timonHome, 'backend-accounts', 'acc1')));
  assert.equal(roots.includes(join(timonHome, 'backend-accounts', '.login')), false);
});
