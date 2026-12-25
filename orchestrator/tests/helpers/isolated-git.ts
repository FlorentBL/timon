/**
 * Test-only: makes every `git` of the test process read one known
 * configuration, whatever the machine or the shell that started the run.
 *
 * The Kanban chain fixtures build real repositories, and the daemon code under
 * test runs its own git on them (worktree creation and refresh, merges, code
 * gate) with `process.env`. A contributor's `/etc/gitconfig`, `~/.gitconfig`
 * or an inherited command-scope override (`GIT_CONFIG_PARAMETERS` from a parent
 * `git -c`, `GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n`) would change what those
 * calls do: `merge.ff=only` refuses the refresh merge, `commit.gpgsign` asks
 * for a key, `init.defaultBranch` renames `main`. So, as the module loads:
 *
 * - every `GIT_*` variable of the environment is dropped (the overrides above,
 *   and `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` a hook may leak);
 * - system configuration is off, and the global one is a file of this module
 *   that pins the few settings the fixtures rely on.
 *
 * The test process's `process.env` is changed on purpose: the daemon's git
 * reads it at each call, so the fixtures and the code under test see the same
 * configuration. Import it right after `./test-home.js`, before any git runs.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const folder = mkdtempSync(join(tmpdir(), 'timon-test-gitconfig-'));
const globalConfig = join(folder, 'gitconfig');

writeFileSync(globalConfig, [
  '[user]',
  '\tname = Fixture',
  '\temail = fixture@example.invalid',
  '[init]',
  '\tdefaultBranch = main',
  '[commit]',
  '\tgpgsign = false',
  '[tag]',
  '\tgpgsign = false',
  '[core]',
  '\tautocrlf = false',
  '',
].join('\n'));

for (const key of Object.keys(process.env)) {
  if (key.toUpperCase().startsWith('GIT_')) delete process.env[key];
}
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_GLOBAL = globalConfig;
process.env.GIT_ATTR_NOSYSTEM = '1';
process.env.GIT_TERMINAL_PROMPT = '0';

process.on('exit', () => {
  try { rmSync(folder, { recursive: true, force: true }); } catch { /* left to the system's temp cleanup */ }
});
