import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, sep } from 'node:path';
import { z } from 'zod';
import { settingStr, setSetting } from './settings.js';

/** The one external MCP server task agents keep (`TIMON_VAULT_MCP_SERVER`), '' when none. */
export function configuredVaultMcpServer(): string {
  return settingStr('TIMON_VAULT_MCP_SERVER').trim();
}

/** Folders left out of a vault's graph unless the vault declares its own list. */
export const DEFAULT_VAULT_EXCLUDES: readonly string[] = [
  '.git', 'node_modules', '.venv', 'venv', '.obsidian', '.trash', '__pycache__',
];

/** Id of the vault that `TIMON_BRAIN_VAULT` (the single-path setting) stands for. */
export const LEGACY_VAULT_ID = 'default';

export interface VaultDef {
  id: string;
  name: string;
  path: string;
  /** Folder names (any depth) or vault-relative paths; undefined = the defaults. */
  exclude?: string[];
}

export interface ResolvedVault extends VaultDef {
  /** Canonical (symlinks resolved) root: the boundary of every read in this vault. */
  root: string;
  exclude: string[];
}

const VAULT_ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

const vaultDefSchema = z.object({
  id: z.string().regex(VAULT_ID_RE),
  name: z.string().trim().min(1).max(80),
  path: z.string().min(1),
  exclude: z.array(z.string()).optional(),
});

/** Normalises an exclusion entry: posix separators, no surrounding slashes. */
export function normaliseExclude(entry: string): string {
  return entry.split(/[\\/]/).filter(Boolean).join('/');
}

export function cleanExcludes(list: readonly string[]): string[] {
  return [...new Set(list.map(normaliseExclude).filter(Boolean))];
}

/**
 * True when a vault-relative path sits in an excluded folder. An entry without a
 * slash is a folder NAME matched at any depth (`node_modules`); an entry with one
 * is a path from the vault root (`archive/old`).
 */
export function isExcluded(relPath: string, excludes: readonly string[]): boolean {
  const segments = relPath.split(/[\\/]/).filter(Boolean);
  const dirs = segments.slice(0, -1);
  const rel = segments.join('/');
  for (const entry of excludes) {
    if (!entry.includes('/')) {
      if (dirs.includes(entry)) return true;
    } else if (rel === entry || rel.startsWith(`${entry}/`)) { // portability: vault-relative posix path
      return true;
    }
  }
  return false;
}

/** The persisted list; tolerant of garbage so a bad value never breaks the daemon. */
export function parseVaultList(raw: string): VaultDef[] {
  if (!raw.trim()) return [];
  let json: unknown;
  try { json = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(json)) return [];
  const seen = new Set<string>();
  const out: VaultDef[] = [];
  for (const item of json) {
    const parsed = vaultDefSchema.safeParse(item);
    if (!parsed.success || seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    out.push(parsed.data);
  }
  return out;
}

function expandHome(value: string): string {
  return value.startsWith('~/') ? join(homedir(), value.slice(2)) : value;
}

function resolveRoot(value: string): string {
  const path = expandHome(value.trim());
  if (!path || !isAbsolute(path)) return '';
  try { return realpathSync(path); } catch { return ''; }
}

/**
 * Declared vaults: `TIMON_BRAIN_VAULTS` (JSON list), with a pre-existing
 * `TIMON_BRAIN_VAULT` kept as the first one so no configuration breaks.
 */
export function declaredVaults(): VaultDef[] {
  const list = parseVaultList(settingStr('TIMON_BRAIN_VAULTS'));
  const legacy = settingStr('TIMON_BRAIN_VAULT').trim();
  if (!legacy) return list;
  const legacyRoot = resolveRoot(legacy);
  if (legacyRoot) {
    // A stored copy of the legacy vault (it holds its exclusions) stays the first one.
    const at = list.findIndex((v) => resolveRoot(v.path) === legacyRoot);
    if (at === 0) return list;
    if (at > 0) return [list[at]!, ...list.slice(0, at), ...list.slice(at + 1)];
  }
  const id = list.some((v) => v.id === LEGACY_VAULT_ID) ? `${LEGACY_VAULT_ID}-1` : LEGACY_VAULT_ID;
  return [{ id, name: basename(expandHome(legacy)) || 'Vault', path: legacy }, ...list];
}

/** Vaults whose folder exists now; an unreachable one is skipped, never discovered elsewhere. */
export function configuredVaults(): ResolvedVault[] {
  const out: ResolvedVault[] = [];
  for (const def of declaredVaults()) {
    const root = resolveRoot(def.path);
    if (!root) continue;
    out.push({ ...def, root, exclude: cleanExcludes(def.exclude ?? DEFAULT_VAULT_EXCLUDES) });
  }
  return out;
}

/** The first vault's root: what the single-vault consumers (agents, dreaming…) use. */
export function configuredVaultRoot(): string {
  return configuredVaults()[0]?.root ?? '';
}

/** True when `abs` (already canonical) is a file strictly inside `root`. */
export function isInsideRoot(root: string, abs: string): boolean {
  return Boolean(root) && abs.startsWith(root + sep);
}

export type VaultPathCheck = { ok: true; root: string } | { ok: false; error: string };

/** A vault path the daemon accepts: absolute, an existing folder, readable. */
export function checkVaultPath(input: string): VaultPathCheck {
  const path = expandHome(input.trim());
  if (!path) return { ok: false, error: 'path is empty' };
  if (!isAbsolute(path)) return { ok: false, error: 'path must be absolute' };
  let root: string;
  try { root = realpathSync(path); } catch { return { ok: false, error: 'folder does not exist' }; }
  try {
    if (!statSync(root).isDirectory()) return { ok: false, error: 'path is not a folder' };
    accessSync(root, constants.R_OK);
  } catch {
    return { ok: false, error: 'folder is not readable' };
  }
  return { ok: true, root };
}

function slugify(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  return base || 'vault';
}

export type VaultWrite = { ok: true; vault: VaultDef } | { ok: false; error: string };

function persist(list: VaultDef[]): { ok: true } | { ok: false; error: string } {
  return setSetting('TIMON_BRAIN_VAULTS', list.length ? JSON.stringify(list) : null);
}

/** Adds a vault after checking its path. The same folder twice is refused. */
export function addVault(input: { name?: string; path: string; exclude?: string[] }): VaultWrite {
  const check = checkVaultPath(input.path);
  if (!check.ok) return check;
  const existing = declaredVaults();
  if (existing.some((v) => resolveRoot(v.path) === check.root)) {
    return { ok: false, error: 'this folder is already a vault' };
  }
  const name = (input.name ?? '').trim() || basename(check.root) || 'Vault';
  const taken = new Set(existing.map((v) => v.id));
  const base = slugify(name);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  const vault: VaultDef = { id, name: name.slice(0, 80), path: expandHome(input.path.trim()) };
  if (input.exclude) vault.exclude = cleanExcludes(input.exclude);
  // The legacy single path is not part of the persisted list: keep it out so a
  // later removal of the setting does not resurrect a copy.
  const stored = parseVaultList(settingStr('TIMON_BRAIN_VAULTS'));
  const saved = persist([...stored, vault]);
  return saved.ok ? { ok: true, vault } : saved;
}

/** Removes a vault. The legacy one is cleared from `TIMON_BRAIN_VAULT`. */
export function removeVault(id: string): { ok: true } | { ok: false; error: string } {
  if (!declaredVaults().some((v) => v.id === id)) return { ok: false, error: 'unknown vault' };
  const stored = parseVaultList(settingStr('TIMON_BRAIN_VAULTS'));
  const target = declaredVaults().find((v) => v.id === id);
  const targetRoot = target ? resolveRoot(target.path) : '';
  const kept = stored.filter((v) => v.id !== id);
  const saved = kept.length === stored.length ? { ok: true as const } : persist(kept);
  if (!saved.ok) return saved;
  // The single-path setting goes too when it points at the removed folder.
  const legacy = settingStr('TIMON_BRAIN_VAULT').trim();
  if (legacy && resolveRoot(legacy) === targetRoot) return setSetting('TIMON_BRAIN_VAULT', null);
  return saved;
}

/** Replaces the exclusions of one vault (empty list = nothing excluded). */
export function setVaultExcludes(id: string, exclude: string[]): { ok: true } | { ok: false; error: string } {
  const clean = cleanExcludes(exclude);
  const stored = parseVaultList(settingStr('TIMON_BRAIN_VAULTS'));
  const idx = stored.findIndex((v) => v.id === id);
  if (idx >= 0) {
    return persist(stored.map((v, i) => (i === idx ? { ...v, exclude: clean } : v)));
  }
  // The legacy vault gains an entry of its own, which then shadows `TIMON_BRAIN_VAULT`
  // (same root, so `declaredVaults` keeps the stored one).
  const legacy = declaredVaults().find((v) => v.id === id);
  if (!legacy) return { ok: false, error: 'unknown vault' };
  return persist([...stored, { ...legacy, exclude: clean }]);
}
