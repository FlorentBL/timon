/**
 * Folders a mission can write, as far as the daemon must care when it picks
 * something to EXECUTE (GHSA-f58g, V6 of the mission fence).
 *
 * A mission that can write a folder the daemon later executes from runs code
 * as the daemon, outside any fence a mission is launched in: a `git` planted
 * in a worktree that sits on the daemon's PATH, a relative PATH entry resolved
 * against a mission's cwd. So binary resolution (`binary-path.ts`) and the
 * PATH handed to the daemon's own `git` (`git-neutral.ts`) both skip these.
 *
 * Under `TIMON_HOME` the rule is a whitelist, like the fence's projection:
 * missions write most of it (worktrees, provider scratch, `tmp`, accounts,
 * memory) and a folder added tomorrow must be refused by default. Only what
 * the daemon installs itself and a fenced mission cannot write holds
 * executables: `plugins/` and `providers/` (ACP registry agents).
 *
 * The user's home is NOT refused as a whole: the AI CLIs live there
 * (`~/.local/bin`, nvm, Volta, Git for Windows per-user install), and as long
 * as no fence applies a mission writes the whole home, `timon.config.json`
 * included, so refusing it would break those installs and protect nothing.
 * The fence makes the home read-only except its write list
 * (`resolveFence`): the folders the configuration lets every mission, or
 * some of them, write (`host.isolation.writable` and its exceptions) are
 * refused here too, through `setMissionWritableRootsSource`. With
 * `host.isolation.filesystem` set to `off` there is no fence, so the same
 * reasoning as for the home applies to that list: it is part of a home every
 * mission already writes, and refusing it protects nothing.
 *
 * Not refused, on purpose: the system temporary folders the fence leaves
 * writable, and a backend's own state folder (`~/.claude`…). Neither is on
 * the daemon's PATH, which a mission cannot change, and an older Claude Code
 * install keeps its CLI in the latter. A version manager root may sit in a
 * temporary folder, though: `binary-path.ts` refuses those for the `node` it
 * finds there (`alsoRoots`).
 */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import type { TimonConfig } from '../config/schema.js';
import { TIMON_HOME } from '../paths.js';
import { hostCache } from './host-cache.js';

/** The only folders of `TIMON_HOME` that may hold an executable. */
export const TIMON_HOME_EXECUTABLE_DIRS: readonly string[] = Object.freeze(['plugins', 'providers']);

export type MissionWritableOptions = {
  platform?: NodeJS.Platform;
  /** Stands in for `TIMON_HOME` in tests. */
  timonHome?: string;
  /** More folders a mission writes; defaults to the fence's write list. */
  extraRoots?: readonly string[];
  /** Folders refused on top of `extraRoots` (or its default), each also
   *  compared once its links are resolved. */
  alsoRoots?: readonly string[];
};

let rootsSource: () => readonly string[] = () => [];

/** Where the folders the fence lets missions write come from: the live
 *  configuration, set by `createHost`. */
export function setMissionWritableRootsSource(source: () => readonly string[]): void {
  rootsSource = source;
}

let fencedSystemSource: () => readonly string[] = () => [];

/**
 * Where the system folders the fence leaves writable come from (`/tmp`…),
 * set by `createHost`: empty when no fence is configured. They are no PATH
 * entry, so binary resolution ignores them; a local git remote does not
 * (`git-neutral.ts`): its hooks run on the daemon's side of a push.
 */
export function setFencedSystemFoldersSource(source: () => readonly string[]): void {
  fencedSystemSource = source;
}

/** The system folders a fenced mission writes, as the live configuration says. */
export function fencedSystemFolders(): readonly string[] {
  try { return fencedSystemSource(); } catch { return []; }
}

function expandHome(path: string, home: string): string {
  return resolve(path.startsWith('~/') ? join(home, path.slice(2)) : path);
}

/** Every write-list entry of `host.isolation`, with the configuration key it comes from. */
function writableEntries(config: TimonConfig): { key: string; path: string }[] {
  const iso = config.host.isolation;
  return [
    ...iso.writable.map((path) => ({ key: 'host.isolation.writable', path })),
    ...Object.entries(iso.exceptions.agents).flatMap(([name, e]) =>
      e.writable.map((path) => ({ key: `host.isolation.exceptions.agents.${name}.writable`, path }))),
    ...Object.entries(iso.exceptions.projects).flatMap(([slug, e]) =>
      e.writable.map((path) => ({ key: `host.isolation.exceptions.projects.${slug}.writable`, path }))),
  ];
}

/**
 * The home folders `host.isolation` lets any mission write, `~/` expanded.
 * None when the isolation is off: no fence is applied, every mission writes
 * the whole home, and a folder listed here is no more writable than the rest
 * of it, which binary resolution does not refuse either (see the header).
 * Refusing it anyway left the program an exception covers unusable while the
 * operator had turned the isolation off to get past a fence refusal.
 */
export function fenceWritableRoots(config: TimonConfig, home = homedir()): string[] {
  if (config.host.isolation.filesystem === 'off') return [];
  return [...new Set(writableEntries(config).map((entry) => expandHome(entry.path, home)))];
}

/** The configuration keys whose write-list entry is `root`, as `fenceWritableRoots` returned it. */
export function writableRootKeys(config: TimonConfig, root: string, home = homedir(), platform: NodeJS.Platform = process.platform): string[] {
  const same = (a: string, b: string) => pathWithin(platform, a, b) && pathWithin(platform, b, a);
  return [...new Set(writableEntries(config).filter((entry) => same(expandHome(entry.path, home), root)).map((entry) => entry.key))];
}

function isAbsoluteFor(platform: NodeJS.Platform, path: string): boolean {
  return platform === 'win32' ? win32.isAbsolute(path) : isAbsolute(path);
}

/** `child` equals `parent` or lies beneath it. Case-insensitive on Windows and
 *  macOS, whose default volumes are. */
export function pathWithin(platform: NodeJS.Platform, parent: string, child: string): boolean {
  const fold = (p: string) => (platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p);
  const rel = platform === 'win32'
    ? win32.relative(fold(parent), fold(child))
    : relative(fold(parent), fold(child));
  const separator = platform === 'win32' ? win32.sep : sep;
  return rel === '' || (!rel.startsWith(`..${separator}`) && rel !== '..' && !isAbsoluteFor(platform, rel));
}

/** A configuration that cannot be read yet refuses nothing more: resolution
 *  must not fail because of it. */
function safeRoots(): readonly string[] {
  try { return rootsSource(); } catch { return []; }
}

/** The folders of the fence's write list, as the live configuration gives them now: part of the key of any answer built on this module. */
export function missionWritableRoots(): readonly string[] {
  return safeRoots();
}

/**
 * The links of every path the daemon checks, remembered for one window of
 * `host-cache.ts`: binary resolution checks a dozen candidates per spawn and
 * `neutralGitEnv` every PATH entry per git call, each a `realpath` that walks
 * the path's folders. A link in a folder this module refuses is refused as
 * typed, cached or not. One in a folder it accepts (a system temporary
 * folder, the home without a fence) can be swapped behind a cached answer,
 * but a mission that writes there can already put a program there that the
 * check accepts: the window opens nothing the check left closed. The write
 * list is read live, never cached. A path that does not exist is kept as
 * typed, like before.
 */
const realpaths = hostCache<string>();

function canonical(path: string): string {
  const known = realpaths.get(path);
  if (known !== undefined) return known;
  let resolved = path;
  try { resolved = realpathSync(path); } catch { /* kept as typed */ }
  realpaths.set(path, resolved);
  return resolved;
}

/**
 * Why a path is one a mission can write, as data: a refusal that must say
 * what to change reads it (`backends/launch-binary.ts`).
 *  - `relative`: resolved against whatever cwd the process has;
 *  - `timon-home`: in the Timon home, outside the folders the daemon installs;
 *  - `write-list`: under a folder of the fence's write list (`root`);
 *  - `also`: under a folder the caller refused on top of it (`root`).
 */
export type MissionWritableCause =
  | { readonly kind: 'relative' }
  | { readonly kind: 'timon-home' }
  | { readonly kind: 'write-list'; readonly root: string }
  | { readonly kind: 'also'; readonly root: string };

/**
 * Why `path` (a folder or a file) is one a mission can write, or null. A
 * relative path is refused: resolved against whatever cwd the process has,
 * it can land in a mission's worktree.
 */
export function missionWritableProblem(path: string, options: MissionWritableOptions = {}): string | null {
  const cause = missionWritableCause(path, options);
  if (!cause) return null;
  if (cause.kind === 'relative') return 'relative path';
  if (cause.kind === 'timon-home') return 'inside the Timon home';
  return `inside ${cause.root}`;
}

/** `missionWritableProblem`, as the cause it names. */
export function missionWritableCause(path: string, options: MissionWritableOptions = {}): MissionWritableCause | null {
  const platform = options.platform ?? process.platform;
  if (!path || !isAbsoluteFor(platform, path)) return { kind: 'relative' };
  const home = options.timonHome ?? TIMON_HOME;
  // Both spellings: a symlinked TIMON_HOME (or macOS `/private/var`) must not
  // let the resolved form of a path slip past the typed one.
  const candidates = platform === process.platform ? [path, canonical(path)] : [path];
  const homes = platform === process.platform ? [home, canonical(home)] : [home];
  const pathJoin = platform === 'win32' ? win32.join : (...parts: string[]) => resolve(...parts);
  for (const p of candidates) {
    for (const h of homes) {
      if (!pathWithin(platform, h, p)) continue;
      if (TIMON_HOME_EXECUTABLE_DIRS.some((dir) => pathWithin(platform, pathJoin(h, dir), p))) continue;
      return { kind: 'timon-home' };
    }
    for (const root of options.extraRoots ?? safeRoots()) {
      if (pathWithin(platform, root, p)) return { kind: 'write-list', root };
    }
    for (const root of options.alsoRoots ?? []) {
      const spellings = platform === process.platform ? [root, canonical(root)] : [root];
      if (spellings.some((r) => pathWithin(platform, r, p))) return { kind: 'also', root };
    }
  }
  return null;
}
