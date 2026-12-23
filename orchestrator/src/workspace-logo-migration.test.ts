/**
 * A database written before workspaces had a logo gains the column, keeps its
 * rows, and opens again without effect.
 *
 * `npm test -- src/workspace-logo-migration.test.ts`
 */
import Database from 'better-sqlite3';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'timon-workspace-logo-migration-'));
process.env.TIMON_HOME = home;

{
  const legacy = new Database(join(home, 'timon.db'));
  legacy.exec(`
    CREATE TABLE workspaces (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT,
      lead_agent TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO workspaces (slug, name, color, lead_agent, created_at, updated_at)
      VALUES ('perso', 'Perso', '#112233', NULL, 1, 2);
  `);
  legacy.close();
}

const { db, dbApi } = await import('./db.js');

const logoColumns = () => (db.prepare(`PRAGMA table_info(workspaces)`).all() as { name: string }[])
  .filter((column) => column.name === 'logo').length;

test('an existing workspace gains an empty logo and keeps the rest', () => {
  assert.equal(logoColumns(), 1);
  assert.deepEqual(dbApi.getWorkspaceRow('perso'), {
    slug: 'perso', name: 'Perso', color: '#112233', lead_agent: null, logo: null, created_at: 1, updated_at: 2,
  });
});

test('opening the migrated database again changes nothing', () => {
  const module = new URL('./db.ts', import.meta.url).href;
  execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `await import(${JSON.stringify(module)}); process.exit(0);`], {
    env: { ...process.env, TIMON_HOME: home },
    stdio: 'pipe',
    timeout: 60_000,
  });
  assert.equal(logoColumns(), 1);
  assert.equal(dbApi.getWorkspaceRow('perso')?.name, 'Perso');
});
