/**
 * S3 — `ctx.provider.scratch`: where the daemon keeps a provider plugin's
 * per-mission state (`docs/PROVIDERS-SDK.md` § 6.1, § 8).
 *
 * The product's own providers keep theirs in `codex-runs/`, `grok-runs/`,
 * `copilot-runs/`, `system-prompts/` — each hand-made, each with its own purge.
 * A plugin gets one folder per mission under `<TIMON_HOME>/provider-runs/<plugin>/`:
 * private (0700), namespaced by plugin (one cannot reach another's), created on the
 * first request of a LAUNCH. Whatever the CLI stores there — a session store — lives
 * as long as the conversation can be resumed: a kill keeps it (a terminated mission
 * reopens on the next message, TIM-0111), a backend switch removes it, and
 * `purgeProviderScratch` removes it once the mission has been over for a retention.
 *
 * A probe is not a mission: with no launch in progress nothing is created
 * (`BackendLaunchContext.kind === 'probe'`).
 */

import {
  closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readlinkSync, readSync, renameSync, rmSync, statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, relative, resolve, toNamespacedPath } from 'node:path';
import Database from 'better-sqlite3';
import { protectedHomeDirProblem } from './credential-home-dirs.js';
import { isDirectoryLink, linkDirectory, removeDirectoryLink } from '../host/directory-link.js';
import { TIMON_HOME } from '../paths.js';
import { drain } from '../sliced-work.js';
import { PROVIDER_PROFILES, providerSharedCacheDir } from '../host/isolation.js';
import { holdsSealReference, type LaunchSeal } from './launch-seal.js';
import { forgetProviderMediaRoots } from './provider-media.js';
import { createScratchDir, type ProviderScratchDir } from './scratch-dir.js';

/**
 * The per-mission folders the product's providers kept before they became plugins, by the plugin that
 * took them over. A mission that was open across the update has its CLI's session store in the old
 * folder (`codex exec resume` finds its rollout there, nowhere else): the new folder adopts it, once,
 * the first time the plugin asks for the mission's folder — and is purged with it.
 */
const LEGACY_RUN_DIRS: Readonly<Record<string, string>> = { 'provider-codex': 'codex-runs' };

function legacyMissionDir(pluginId: string, missionId: string): string | null {
  const name = LEGACY_RUN_DIRS[pluginId];
  return name ? join(TIMON_HOME, name, missionId) : null;
}

/**
 * Returns the existing per-mission scratch folder for `pluginId` / `missionId`
 * (checking the legacy pre-plugin folder if the new one does not exist yet), or
 * `undefined` when no scratch folder exists on disk. Read-only: never creates
 * or mutates directories.
 */
export function existingMissionScratchPath(pluginId: string, missionId: string): string | undefined {
  const current = missionScratchPath(pluginId, missionId);
  if (existsSync(current)) return current;
  const legacy = legacyMissionDir(pluginId, missionId);
  return legacy && existsSync(legacy) ? legacy : undefined;
}

/** Moves the mission's old folder to the plugin's, if the plugin has none yet. Best effort: a failed move leaves the CLI a fresh folder, as before this existed. */
function adoptLegacyMissionDir(pluginId: string, missionId: string): void {
  const from = legacyMissionDir(pluginId, missionId);
  const to = missionScratchPath(pluginId, missionId);
  if (!from || existsSync(to) || !existsSync(from)) return;
  try {
    mkdirSync(join(to, '..'), { recursive: true, mode: 0o700 });
    renameSync(from, to);
  } catch (error) {
    console.warn(`[provider-scratch] could not carry ${from} over to ${to}: ${(error as Error).message}`);
  }
}

/**
 * Folders (relative to a mission's folder) a plugin's CLI fills with downloads it can fetch again,
 * that every mission would otherwise keep its own copy of. Codex, given one home per mission, pulls
 * its remote plugin catalog (~65 MB) and the curated plugins (~30 MB) into each: some 95 MB a
 * mission, kept for the whole session retention, against ~5 MB of conversation. They point to one
 * folder per plugin under `providerSharedCacheDir()` instead. Sharing it is safe: Codex writes these files
 * to a temporary name and renames it over the old one, keys its catalog by account, and installs a
 * plugin in a private staging folder before moving it into place.
 */
const MISSION_STORAGE = new Map<string, { shared: readonly string[]; checkpointWal: boolean }>([
  ['provider-codex', { shared: ['cache', 'plugins/cache'], checkpointWal: true }],
]);

/** The provider cache tree, outside `provider-runs/`, which the purge reads as mission folders. */
export function providerCacheDir(): string {
  return join(TIMON_HOME, 'provider-cache');
}

function sharedCacheDirs(pluginId: string): readonly string[] {
  return MISSION_STORAGE.get(pluginId)?.shared ?? [];
}

/** The plugin whose missions a folder of `TIMON_HOME` holds: a plugin's folder under `provider-runs/`, or one it took over. */
function pluginOfLegacyDir(name: string): string | null {
  return Object.entries(LEGACY_RUN_DIRS).find(([, dir]) => dir === name)?.[0] ?? null;
}

function inMission(missionDir: string, relativeDir: string): string {
  return join(missionDir, ...relativeDir.split('/'));
}

/**
 * Points a mission's cache slots to the shared downloads. Real folders from
 * older launches are kept until the cache trim. Links to the former shared
 * location are replaced on resume because that location is outside the fence.
 */
function shareMissionCaches(pluginId: string, missionDir: string): void {
  for (const dir of sharedCacheDirs(pluginId)) {
    const at = inMission(missionDir, dir);
    try {
      const name = dir.replaceAll('/', '-');
      const shared = join(providerSharedCacheDir(TIMON_HOME, pluginId), name);
      mkdirSync(shared, { recursive: true, mode: 0o700 });
      const parent = dirname(at);
      if (parent !== missionDir && isDirectoryLink(parent)) continue;
      if (isDirectoryLink(at)) {
        const legacy = join(providerCacheDir(), pluginId, name);
        const target = resolve(parent, readlinkSync(at));
        if (relative(toNamespacedPath(legacy), toNamespacedPath(target)) !== '' && existsSync(at)) continue;
        removeDirectoryLink(at);
      }
      if (existsSync(at)) continue;
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      linkDirectory(shared, at);
    } catch (error) {
      console.warn(`[provider-scratch] could not share ${at}, the mission keeps its own: ${(error as Error).message}`);
    }
  }
}

/**
 * Removes a mission's folder without reaching into the shared caches: their links go first, on
 * their own, so the recursive removal that follows never meets one.
 */
function removeMissionDir(missionDir: string, pluginId: string | null): void {
  if (pluginId) {
    for (const dir of sharedCacheDirs(pluginId)) {
      const at = inMission(missionDir, dir);
      if (isDirectoryLink(at)) removeDirectoryLink(at);
    }
  }
  rmSync(missionDir, { recursive: true, force: true });
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function providerRunsDir(): string {
  return join(TIMON_HOME, 'provider-runs');
}

/** Where `openMissionScratch` puts the folder of `missionId` for `pluginId` (nothing is created). */
export function missionScratchPath(pluginId: string, missionId: string): string {
  return join(providerRunsDir(), segment('plugin id', pluginId), segment('mission id', missionId));
}

function segment(kind: string, value: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new Error(`${kind} \`${value.slice(0, 40)}\` is not a safe folder name`);
  return value;
}

/** Thrown when a scratch folder is asked for outside a launch: there is no mission to keep it for. */
export class ScratchWithoutLaunchError extends Error {
  constructor() {
    super('ctx.provider.scratch needs a launch in progress (call it from buildSpawn/launch or openSession): a probe has no mission to keep a folder for');
    this.name = 'ScratchWithoutLaunchError';
  }
}

/**
 * The folders the operator pointed a CLI's sign-in to by environment (`CODEX_AUTH_DIR`), as the
 * places `link` may take a source from. A folder of its own, never the home folder, a parent of
 * it, or a filesystem root: those would let a link reach every credential of the user.
 */
export function envCredentialRoots(names: readonly string[], env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  return names.flatMap((name) => {
    const value = env[name];
    if (!value || !isAbsolute(value)) return [];
    const dir = resolve(value);
    const fromDir = relative(dir, home);
    const homeIsInside = fromDir === '' || (!fromDir.startsWith('..') && !isAbsolute(fromDir));
    return homeIsInside || dir === parse(dir).root ? [] : [dir];
  });
}

/**
 * The scratch folder of `missionId` for plugin `pluginId`. `seal` is the launch in
 * progress — its references are written back as values inside the files — and
 * `credentialDirs` the folders (relative to the home) the plugin's providers
 * declared, the only places `link` takes a source from.
 */
export function openMissionScratch(input: {
  pluginId: string;
  missionId: string;
  seal: LaunchSeal | undefined;
  credentialDirs: readonly string[];
  /** Absolute folders, beyond the home-relative `credentialDirs`, `link` may take a source from: the account folders of this plugin's backends, the folders an operator variable names. */
  extraLinkRoots?: readonly string[];
  home?: string;
}): ProviderScratchDir {
  if (!input.seal) throw new ScratchWithoutLaunchError();
  const { seal } = input;
  adoptLegacyMissionDir(input.pluginId, input.missionId);
  const home = input.home ?? homedir();
  const scratch = createScratchDir({
    root: missionScratchPath(input.pluginId, input.missionId),
    swap: (text, escape) => seal.swap(text, escape),
    // Second lock: a folder registration would refuse is not a root even if it got into the list another way.
    linkRoots: [
      ...input.credentialDirs.filter((dir) => protectedHomeDirProblem(dir) === null).map((dir) => join(home, ...dir.split('/'))),
      ...(input.extraLinkRoots ?? []),
    ],
  });
  shareMissionCaches(input.pluginId, scratch.path);
  return scratch;
}

/** Where `openProfileScratch` puts the folder of `profileId` for `pluginId` (nothing is created). */
export function profileScratchPath(pluginId: string, profileId: string): string {
  return join(providerCacheDir(), segment('plugin id', pluginId), PROVIDER_PROFILES, segment('profile id', profileId));
}

/** Thrown when a text for a profile's folder carries a launch's reference: swapped back, it would stay on disk for good. */
export class ProfileScratchReferenceError extends Error {
  constructor() {
    super('this text carries a launch\'s reference, and a profile\'s folder outlives the mission: write it in scratch.mission() instead');
    this.name = 'ProfileScratchReferenceError';
  }
}

/**
 * The folder `pluginId` keeps for one profile it launches, across that profile's missions
 * (`ctx.provider.scratch.profile`): under `provider-cache/`, so that neither the retention
 * purge nor the cache trim, which read `provider-runs/` only, ever reaches it, and a backend
 * switch leaves it alone. The fence opens it to that profile's missions only. Nothing a
 * launch minted is written into it, and `link` takes no source: it outlives every mission.
 */
export function openProfileScratch(pluginId: string, profileId: string): ProviderScratchDir {
  return createScratchDir({
    root: profileScratchPath(pluginId, profileId),
    swap: (text) => {
      if (holdsSealReference(text)) throw new ProfileScratchReferenceError();
      return text;
    },
  });
}

/** The mission is explicitly done with: every plugin's folder for it goes, with the CLI's session store inside. */
export function disposeProviderScratch(missionId: string): void {
  if (!SAFE_SEGMENT.test(missionId)) return;
  forgetProviderMediaRoots(missionId);
  for (const pluginId of Object.keys(LEGACY_RUN_DIRS)) {
    const legacy = legacyMissionDir(pluginId, missionId);
    if (legacy) try { removeMissionDir(legacy, pluginId); } catch { /* best effort */ }
  }
  const base = providerRunsDir();
  if (!existsSync(base)) return;
  for (const plugin of readdirSync(base)) {
    try { removeMissionDir(join(base, plugin, missionId), plugin); } catch { /* best effort, like every dispose */ }
  }
}

/** A parked folder stays a sibling of the live ones: named after no mission, the retention purge dates it by itself if a daemon dies before settling it. */
const PARKED_SUFFIX = '.handover';

export type ParkedProviderScratch = {
  /** The launch failed: drops what it wrote and puts the folders back. */
  restore(): void;
  /** The new backend took over: the folders are of no further use. */
  drop(): void;
};

/**
 * `disposeProviderScratch` that can be taken back. A backend switch empties the
 * mission's folders before its launch, since the new CLI may be served by the
 * same plugin, but a launch that fails must leave the old session resumable.
 */
export function parkProviderScratch(missionId: string): ParkedProviderScratch {
  if (!SAFE_SEGMENT.test(missionId)) return { restore() {}, drop() {} };
  forgetProviderMediaRoots(missionId);
  const legacy = Object.keys(LEGACY_RUN_DIRS).flatMap((pluginId) => {
    const dir = legacyMissionDir(pluginId, missionId);
    return dir ? [{ dir, pluginId }] : [];
  });
  const base = providerRunsDir();
  const parked: Array<{ dir: string; pluginId: string }> = [];
  for (const entry of [...legacy, ...listDir(base).map((plugin) => ({ dir: join(base, plugin, missionId), pluginId: plugin }))]) {
    const { dir, pluginId } = entry;
    if (!existsSync(dir)) continue;
    try {
      removeMissionDir(`${dir}${PARKED_SUFFIX}`, pluginId);
      renameSync(dir, `${dir}${PARKED_SUFFIX}`);
      parked.push(entry);
    } catch {
      // A folder that cannot move (a file still held on Windows) goes the way of
      // a dispose: the new CLI must not inherit it. This session is then lost.
      try { removeMissionDir(dir, pluginId); } catch { /* best effort, like every dispose */ }
    }
  }
  return {
    restore() {
      disposeProviderScratch(missionId);
      for (const { dir } of parked) {
        try { renameSync(`${dir}${PARKED_SUFFIX}`, dir); } catch (error) {
          console.warn(`[provider-scratch] could not put ${dir} back: ${(error as Error).message}`);
        }
      }
    },
    drop() {
      for (const { dir, pluginId } of parked) {
        try { removeMissionDir(`${dir}${PARKED_SUFFIX}`, pluginId); } catch { /* the retention purge takes it */ }
      }
    },
  };
}

/** Folders no provider writes any more, left on the disk of an install older than the provider plugins. */
const RETIRED_RUN_DIRS: readonly string[] = ['grok-runs'];

/** What the database says of a mission, for the purge: `live` = running, or reopened by a resume. */
export type ScratchMissionLifetime = { live: boolean; endedAt: number | null };

export type ScratchPurgeOutcome = { removed: string[]; keptLive: number; keptRecent: number };

/**
 * Removes the per-mission folders — every plugin's, and the ones the product's providers kept
 * before they became plugins — of missions over for at least `ttlMs`.
 *
 * Never on age alone: a folder is named after its mission and `lifetimeOf` reads the database.
 * A running mission, including one a resume brought back (`reopenMission` clears `ended_at`), is
 * never touched whatever its age: its folder may hold the thread it is about to resume. A folder
 * with no mission row (a one-shot launch, a purged row) falls back on its own date.
 */
export function purgeProviderScratch(
  lifetimeOf: (missionId: string) => ScratchMissionLifetime | null,
  ttlMs: number,
  now: number = Date.now(),
): ScratchPurgeOutcome {
  return drain(purgeProviderScratchSteps(lifetimeOf, ttlMs, now));
}

/** `purgeProviderScratch` one folder per step: a folder's decision and its removal stay in the same step. */
export function* purgeProviderScratchSteps(
  lifetimeOf: (missionId: string) => ScratchMissionLifetime | null,
  ttlMs: number,
  now: number = Date.now(),
): Generator<void, ScratchPurgeOutcome> {
  const out: ScratchPurgeOutcome = { removed: [], keptLive: 0, keptRecent: 0 };
  for (const { root, pluginId } of missionRoots()) {
    for (const missionId of listDir(root)) {
      yield;
      const dir = join(root, missionId);
      let since: number | null;
      try {
        if (!statSync(dir).isDirectory()) continue;
        const life = lifetimeOf(missionId);
        if (life?.live) { out.keptLive += 1; continue; }
        since = life?.endedAt ?? statSync(dir).mtimeMs;
      } catch { continue; }
      if (now - since < ttlMs) { out.keptRecent += 1; continue; }
      try {
        removeMissionDir(dir, pluginId);
        forgetProviderMediaRoots(missionId);
        out.removed.push(missionId);
      } catch (error) {
        console.warn(`[provider-scratch] could not purge ${dir}: ${(error as Error).message}`);
      }
    }
  }
  return out;
}

/** A folder with no mission row (a one-shot launch) may belong to a CLI still running: its caches wait this long. */
const UNKNOWN_MISSION_CACHE_GRACE_MS = 24 * 60 * 60 * 1000;

export type CacheTrimOutcome = { missions: number; bytes: number };

/**
 * Removes, from the folders of missions that are over, the caches their CLI can download again
 * and checkpoints stranded SQLite logs where requested, without waiting for the session retention.
 * A resumed mission is linked to the shared caches on its next turn. A running mission
 * is never touched. A link costs nothing and stays; what goes is a
 * real folder a mission filled before the caches were shared, which is how an existing install
 * gets its disk back on the first pass.
 */
export function trimProviderCaches(
  lifetimeOf: (missionId: string) => ScratchMissionLifetime | null,
  now: number = Date.now(),
): CacheTrimOutcome {
  return drain(trimProviderCachesSteps(lifetimeOf, now));
}

/** `trimProviderCaches` one mission per step: a mission's decision and its trim stay in the same step. */
export function* trimProviderCachesSteps(
  lifetimeOf: (missionId: string) => ScratchMissionLifetime | null,
  now: number = Date.now(),
): Generator<void, CacheTrimOutcome> {
  const out: CacheTrimOutcome = { missions: 0, bytes: 0 };
  for (const { root, pluginId } of missionRoots()) {
    const storage = pluginId && MISSION_STORAGE.get(pluginId);
    if (!storage) continue;
    for (const missionId of listDir(root)) {
      yield;
      const missionDir = join(root, missionId);
      try {
        if (!lstatSync(root).isDirectory() || isDirectoryLink(dirname(root))) break;
        const stat = lstatSync(missionDir);
        if (!stat.isDirectory()) continue;
        const life = lifetimeOf(missionId);
        if (life?.live) continue;
        if (!life && now - stat.mtimeMs < UNKNOWN_MISSION_CACHE_GRACE_MS) continue;
        // Even an old folder without a mission row may belong to a running one-shot.
        if (storage.checkpointWal && life?.endedAt != null) checkpointMissionStores(missionDir);
      } catch { continue; }
      let trimmed = false;
      for (const dir of storage.shared) {
        const at = inMission(missionDir, dir);
        try {
          if (isDirectoryLink(dirname(at)) || !lstatSync(at).isDirectory()) continue;
        } catch { continue; }
        const bytes = treeBytes(at);
        try {
          rmSync(at, { recursive: true, force: true });
          out.bytes += bytes;
          trimmed = true;
        } catch (error) {
          console.warn(`[provider-scratch] could not trim ${at}: ${(error as Error).message}`);
        }
      }
      if (trimmed) out.missions += 1;
    }
  }
  return out;
}

/** SQLite can discard a stray -wal on open. Check both file signatures before giving it the pair. */
function readHeader(path: string, size: number): Buffer {
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(size);
    return header.subarray(0, readSync(fd, header));
  } finally { closeSync(fd); }
}

/**
 * An interrupted CLI can leave committed pages only in the WAL. Let SQLite fold them back,
 * never unlink a sidecar by hand. The next sweep retries busy stores without blocking a resume.
 */
function checkpointMissionStores(dir: string): void {
  for (const name of listDir(dir)) {
    if (!/^[a-zA-Z0-9_-]+\.sqlite-wal$/.test(name)) continue;
    const file = join(dir, name.slice(0, -4));
    try {
      // The CLI controls this directory. SQLite opens its companions by name too.
      const main = lstatSync(file);
      const wal = lstatSync(`${file}-wal`);
      const shm = lstatSync(`${file}-shm`, { throwIfNoEntry: false });
      if (!main.isFile() || main.nlink !== 1 || main.size < 100
          || !wal.isFile() || wal.nlink !== 1 || wal.size <= 32
          || (shm && (!shm.isFile() || shm.nlink !== 1))
          || lstatSync(`${file}-journal`, { throwIfNoEntry: false })) continue;
      if (readHeader(file, 16).toString('latin1') !== 'SQLite format 3\0') continue;
      // The last bit of the WAL magic selects the checksum byte order.
      const magic = readHeader(`${file}-wal`, 4).readUInt32BE();
      if (magic !== 0x377f0682 && magic !== 0x377f0683) continue;
      const db = new Database(file, { fileMustExist: true, timeout: 0 });
      try {
        db.pragma('trusted_schema = OFF');
        db.pragma('wal_checkpoint(TRUNCATE)');
      } finally { db.close(); }
    } catch { /* A missing or unreadable store must not prevent cleanup of its siblings. */ }
  }
}

/** The size of what is under `path`, links counted as themselves: a link to a shared folder is not this folder's. */
function treeBytes(path: string): number {
  let total = 0;
  const pending = [path];
  while (pending.length) {
    const current = pending.pop() as string;
    try {
      const stat = lstatSync(current);
      if (stat.isDirectory()) pending.push(...listDir(current).map((name) => join(current, name)));
      else if (stat.isFile()) total += stat.size;
    } catch { /* gone meanwhile */ }
  }
  return total;
}

/** Every folder that holds per-mission folders, with the plugin whose missions they are (`null`: a retired provider's). */
function missionRoots(): Array<{ root: string; pluginId: string | null }> {
  const roots = [
    ...Object.values(LEGACY_RUN_DIRS).map((name) => ({ root: join(TIMON_HOME, name), pluginId: pluginOfLegacyDir(name) })),
    ...RETIRED_RUN_DIRS.map((name) => ({ root: join(TIMON_HOME, name), pluginId: null })),
  ];
  const base = providerRunsDir();
  for (const plugin of listDir(base)) roots.push({ root: join(base, plugin), pluginId: plugin });
  return roots;
}

function listDir(dir: string): string[] {
  try { return readdirSync(dir); } catch { return []; }
}
