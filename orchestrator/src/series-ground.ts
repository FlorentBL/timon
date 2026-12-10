/**
 * The series worktrees a mission may write in without a card: the folder
 * `timon pr branch` gave the series it pilots, and, failing that, a series
 * checkout of the very repository of one of its projects.
 *
 * WHY. The pull-request circuit makes a pilot code in a worktree under the
 * Timon home (`series-integration.ts`), outside its working directory: every
 * write there left the mission's ground, so `auto` showed a card on a
 * conversation and refused it outright on a mission nobody watches. The rest
 * of the series root stays outside: another project's series is not this
 * mission's work.
 *
 * Read from the disk alone (a worktree's `.git` file names its repository),
 * so the write judge and the fence ask the same question without the database.
 */
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { isFenceSegment, SERIES_WORKTREES_ENTRY } from './host/isolation.js';
import { TIMON_HOME } from './paths.js';

/** Where the pilots of sequential jobs code, one folder per series (`series-integration.ts`). */
export function seriesWorktreesRoot(): string {
  return join(TIMON_HOME, SERIES_WORKTREES_ENTRY);
}

/** The checkout of the series folder `slot`: `checkout/` inside it, or the folder itself for an older job. */
function checkoutOf(slot: string): string {
  const legacy = lstatSync(join(slot, '.git'), { throwIfNoEntry: false });
  return legacy?.isFile() ? slot : join(slot, 'checkout');
}

/**
 * The repository a linked worktree at `checkout` belongs to, or null when it
 * is none. Its `.git` file points at `<repo>/.git/worktrees/<name>`, whose
 * `commondir` leads back to the repository's own `.git`.
 */
export function worktreeRepository(checkout: string): string | null {
  try {
    const stat = lstatSync(join(checkout, '.git'), { throwIfNoEntry: false });
    if (!stat?.isFile()) return null;
    const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(checkout, '.git'), 'utf8'))?.[1]?.trim();
    if (!pointer) return null;
    const gitDir = isAbsolute(pointer) ? pointer : resolve(checkout, pointer);
    let common = dirname(dirname(gitDir));
    try {
      const declared = readFileSync(join(gitDir, 'commondir'), 'utf8').trim();
      if (declared) common = resolve(gitDir, declared);
    } catch { /* no commondir: the layout git writes for `worktree add` */ }
    return basename(common) === '.git' ? dirname(common) : common;
  } catch {
    return null;
  }
}

/** The series ids of `root` whose checkout is a worktree of a repository `belongs` accepts. */
export function seriesOfRepositories(belongs: (repo: string) => boolean, root: string = seriesWorktreesRoot()): string[] {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return [];
  }
  return entries.filter((id) => {
    if (!isFenceSegment(id)) return false;
    const slot = join(root, id);
    if (!lstatSync(slot, { throwIfNoEntry: false })?.isDirectory()) return false;
    const repo = worktreeRepository(checkoutOf(slot));
    return repo !== null && belongs(repo);
  });
}

/** The repository of the series folder `slot`'s checkout, or null. */
export function seriesSlotRepository(slot: string): string | null {
  return worktreeRepository(checkoutOf(slot));
}
