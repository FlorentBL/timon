/**
 * Page cache and memory map of the main database connection (`db.ts`).
 *
 * Without them the connection kept better-sqlite3's build defaults: a 16 MB
 * page cache and no memory map, for a database that reaches several GB on a
 * long-lived install. Every board, chat or search read then went back to the
 * file through `read()` calls, page by page (perf report of 17/12/2026).
 *
 * Both are read before the database opens, so the `settings` registry cannot
 * resolve them (it lives in that database, and `settings.ts` imports `db.ts`).
 * This module follows the registry's order without it: the environment, then
 * `settings` in `timon.config.json`, then the default. The two keys are also
 * declared in the registry as hidden settings, so a value stored from the UI
 * could never be the one in force. A change applies at the next start.
 *
 * Memory map and the three systems: SQLite maps the database file with
 * `mmap()` on Linux and macOS and `MapViewOfFile()` on Windows, and reads WAL
 * frames through ordinary I/O, so WAL mode is unchanged. better-sqlite3
 * builds SQLite with the same `SQLITE_MAX_MMAP_SIZE` (0x7fff0000, about
 * 2 GB) on every platform; a larger request would be cut down silently, hence
 * the ceiling below. Mapped pages are the OS file cache shared with the
 * process: they show in its RSS but the kernel reclaims them under pressure.
 * The one cost is that a disk error inside the mapped range ends the process
 * (SIGBUS, or an access violation on Windows) instead of returning
 * SQLITE_IOERR; `TIMON_SQLITE_MMAP_MB=0` turns the map off.
 */
import { readFileSync } from 'node:fs';

export const SQLITE_CACHE_SETTING = 'TIMON_SQLITE_CACHE_MB';
export const SQLITE_MMAP_SETTING = 'TIMON_SQLITE_MMAP_MB';

export const SQLITE_CACHE_DEFAULT_MB = 64;
export const SQLITE_MMAP_DEFAULT_MB = 256;

export const SQLITE_CACHE_BOUNDS = { min: 1, max: 4096 } as const;
/** Below better-sqlite3's `SQLITE_MAX_MMAP_SIZE` (0x7fff0000 bytes). */
export const SQLITE_MMAP_BOUNDS = { min: 0, max: 2047 } as const;

const MB = 1024 * 1024;

export type SqliteMemoryLayers = {
  env: NodeJS.ProcessEnv;
  configSettings: Readonly<Record<string, unknown>>;
};

export type SqliteMemoryPragmas = {
  /** Negative: SQLite reads `cache_size` as KiB rather than pages. */
  cacheSize: number;
  mmapSize: number;
};

/** A whole number of MB within bounds, else `null` and the next layer decides. */
function megabytes(raw: unknown, bounds: { min: number; max: number }): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  const whole = Math.trunc(n);
  return whole >= bounds.min && whole <= bounds.max ? whole : null;
}

function resolveMb(key: string, fallback: number, bounds: { min: number; max: number }, layers: SqliteMemoryLayers): number {
  return megabytes(layers.env[key], bounds)
    ?? megabytes(layers.configSettings[key], bounds)
    ?? fallback;
}

export function sqliteMemoryPragmas(layers: SqliteMemoryLayers): SqliteMemoryPragmas {
  const cacheMb = resolveMb(SQLITE_CACHE_SETTING, SQLITE_CACHE_DEFAULT_MB, SQLITE_CACHE_BOUNDS, layers);
  const mmapMb = resolveMb(SQLITE_MMAP_SETTING, SQLITE_MMAP_DEFAULT_MB, SQLITE_MMAP_BOUNDS, layers);
  return { cacheSize: -cacheMb * 1024, mmapSize: mmapMb * MB };
}

/**
 * `settings` of the user's `timon.config.json`, read raw. Not `config()`: it
 * caches the file for the whole process and may rewrite it on a version
 * migration, neither of which opening the database should decide. A missing
 * or unreadable file is no value: the loader reports it when it runs.
 */
export function readConfigFileSettings(configPath: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const settings = (parsed as Record<string, unknown>)['settings'];
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return {};
    return settings as Record<string, unknown>;
  } catch {
    return {};
  }
}
