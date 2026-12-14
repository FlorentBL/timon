/**
 * The files a provider's CLI keeps for one session, found by the session id
 * in their names: Claude Code's `projects/<folder>/<id>.jsonl` (and its
 * `<id>/` folder of sub-agents, its `file-history/<id>/`), Codex's
 * `sessions/YYYY/MM/DD/rollout-…-<id>.jsonl`, and the same shape for the
 * other CLIs. Looked for in every backend's state folder under the home
 * (`.claude`, `.codex`… and the folders providers declared) and in Timon's
 * own sign-in folders (`backend-accounts/<id>`, a CLI's config dir).
 *
 * Read by name, not by format: the formats are each CLI's own and change with
 * its versions, while a session id (a UUID) in a file name is what every one
 * of them uses to find the session again. A per-mission store (a mission's
 * CODEX_HOME) is not looked for here: it goes with the mission's scratch.
 *
 * Bounded: a few levels deep, a capped number of entries, links never
 * followed (a link may lead out of the folder).
 */
import { readdirSync, type Dirent } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { backendStateDirs } from './isolation.js';

/** `projects/<folder>/<id>/subagents/…` sits four levels down; Codex's dated rollouts five. */
const MAX_DEPTH = 6;
const MAX_ENTRIES = 200_000;
/** Below this, a session id could match file names it has nothing to do with. */
const MIN_ID_LENGTH = 16;
const SESSION_ID = /^[A-Za-z0-9_-]+$/;

/** The folders a CLI may keep a session in, for this home and Timon home. */
export function cliSessionRoots(timonHome: string, home: string = homedir()): string[] {
  const roots = backendStateDirs().map((dir) => join(home, ...dir.split('/')));
  const accounts = join(timonHome, 'backend-accounts');
  let entries: Dirent[] = [];
  try { entries = readdirSync(accounts, { withFileTypes: true }); } catch { /* no sign-in kept by Timon */ }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith('.')) roots.push(join(accounts, entry.name));
  }
  return roots;
}

/**
 * The files and folders under `roots` whose name holds `sessionId`. A folder
 * that matches is returned whole, not walked. Empty for an id too short or
 * too odd to be a session's.
 */
export function findCliSessionFiles(sessionId: string, roots: readonly string[]): string[] {
  if (sessionId.length < MIN_ID_LENGTH || !SESSION_ID.test(sessionId)) return [];
  const found: string[] = [];
  let seen = 0;
  const walk = (dir: string, depth: number): void => {
    let entries: Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (++seen > MAX_ENTRIES) return;
      if (entry.isSymbolicLink()) continue;
      const path = join(dir, entry.name);
      if (entry.name.includes(sessionId)) { found.push(path); continue; }
      if (entry.isDirectory() && depth < MAX_DEPTH && entry.name !== 'node_modules') walk(path, depth + 1);
    }
  };
  for (const root of roots) walk(root, 1);
  return found;
}
