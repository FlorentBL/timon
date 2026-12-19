/**
 * A Windows application has two identities, and the allowed list may hold either. Its windows name it by
 * its process (`mspaint.exe`), while Cua Driver's `list_apps` names it by what launches it: a display
 * name and a Store package family (`Paint`, `Microsoft.Paint_8wekyb3d8bbwe`), or the path of a desktop
 * program. This module finds, for an application `list_apps` gave, the process its launch starts, so an
 * application allowed under one identity can be opened under the other.
 *
 * The process name is never guessed from a display name: a Store application's comes from its package
 * manifest, for the exact application its launch path names (`<family>!<application id>`), and a desktop
 * program's from the file name of its executable. Two applications never share a process name by accident,
 * so a name allowed for one never opens a neighbour.
 */
import { win32 } from 'node:path';
import type { SystemCommand } from './computer-use-input.js';
import type { CuaAppEntry } from './computer-use-cua-engine.js';

/** One application of an installed Store package, as its manifest declares it. */
export interface AppxApp { family: string; id: string; exe: string }

/** A package family name: `<name>_<publisher id>`, the publisher id being 13 base32 characters. */
const FAMILY = /^[A-Za-z0-9][A-Za-z0-9.-]{0,63}_[a-z0-9]{13}$/;
/** How Cua launches a Store application: `shell:appsFolder\<family>!<application id>`. */
const APPS_FOLDER = /^shell:appsfolder\\+([^!\\]+)!([A-Za-z0-9._-]{1,64})$/i;

/** The Store package and application a launch path names, or null for anything else. */
export function appxTarget(launchPath: string | undefined): { family: string; id: string } | null {
  const match = APPS_FOLDER.exec(launchPath?.trim() ?? '');
  if (!match || !FAMILY.test(match[1]!)) return null;
  return { family: match[1]!, id: match[2]! };
}

/** The executable's file name when `bundle` is the absolute path of a desktop program, else null. */
export function desktopExe(bundle: string | undefined): string | null {
  const path = bundle?.trim() ?? '';
  if (!/^[A-Za-z]:\\/.test(path) || !/\.exe$/i.test(path)) return null;
  return win32.basename(path);
}

/**
 * Reads the applications of installed Store packages from their manifests: the families listed in
 * `TIMON_CU_APPX` (comma-separated), or every package when it is empty. The families travel in the
 * environment, never spliced into the text, and each one is validated before it is sent.
 */
export const WINDOWS_APPX_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$want = @($env:TIMON_CU_APPX -split ',' | Where-Object { $_ })
$packages = if ($want.Count) { foreach ($f in $want) { Get-AppxPackage -Name ($f -replace '_[^_]*$', '') | Where-Object { $_.PackageFamilyName -eq $f } } } else { Get-AppxPackage }
$out = New-Object System.Collections.ArrayList
foreach ($p in $packages) {
  if ($p.IsFramework -or -not $p.InstallLocation) { continue }
  try { [xml]$m = Get-Content -LiteralPath (Join-Path $p.InstallLocation 'AppxManifest.xml') -Raw -ErrorAction Stop } catch { continue }
  foreach ($a in @($m.Package.Applications.Application)) {
    if ($a -and $a.Executable) { [void]$out.Add(@{ f = [string]$p.PackageFamilyName; a = [string]$a.Id; e = [IO.Path]::GetFileName([string]$a.Executable) }) }
  }
}
Write-Output (ConvertTo-Json -InputObject @($out) -Compress)
`.trim();

/** The command that reads the manifests of `families` (every installed package when empty). */
export function appxCommand(families: readonly string[]): SystemCommand {
  const valid = [...new Set(families.filter((family) => FAMILY.test(family)))];
  return {
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WINDOWS_APPX_SCRIPT, 'utf16le').toString('base64')],
    env: { TIMON_CU_APPX: valid.join(',') },
  };
}

/** The script's answer; anything malformed is dropped, so an unreadable manifest names no process. */
export function parseAppx(stdout: string): AppxApp[] {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout.trim()); } catch { return []; }
  const out: AppxApp[] = [];
  for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!item || typeof item !== 'object') continue;
    const { f, a, e } = item as Record<string, unknown>;
    if (typeof f === 'string' && FAMILY.test(f) && typeof a === 'string' && a && typeof e === 'string' && /^[^\\/]+\.exe$/i.test(e)) out.push({ family: f, id: a, exe: e });
  }
  return out;
}

/** The process an application `list_apps` gave starts, or null when nothing says it for certain. */
export function windowsExeOf(app: Pick<CuaAppEntry, 'bundle' | 'path'>, appx: readonly AppxApp[]): string | null {
  const target = appxTarget(app.path);
  if (target) {
    // A family compares without case, as Windows does; the application id must be the one launched.
    const family = target.family.toLowerCase();
    return appx.find((entry) => entry.family.toLowerCase() === family && entry.id === target.id)?.exe ?? null;
  }
  return desktopExe(app.bundle);
}

/** The Store families whose manifests `windowsExeOf` needs for these applications. */
export function appxFamiliesOf(apps: readonly Pick<CuaAppEntry, 'path'>[]): string[] {
  return apps.map((app) => appxTarget(app.path)?.family).filter((family): family is string => !!family);
}

export const sameExe = (a: string, b: string): boolean => a.trim().toLowerCase().replace(/\.exe$/, '') === b.trim().toLowerCase().replace(/\.exe$/, '');

/** Every application of `list_apps`, read just enough to know what it launches. */
export function listedWindowsApps(data: Record<string, unknown> | null): CuaAppEntry[] {
  const out: CuaAppEntry[] = [];
  for (const item of Array.isArray(data?.apps) ? data.apps : []) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const name = typeof raw.name === 'string' ? raw.name : '';
    const bundle = typeof raw.bundle_id === 'string' && raw.bundle_id ? raw.bundle_id : undefined;
    const path = typeof raw.launch_path === 'string' && raw.launch_path ? raw.launch_path : undefined;
    const pid = typeof raw.pid === 'number' && Number.isSafeInteger(raw.pid) && raw.pid > 0 ? raw.pid : undefined;
    if (!name && !bundle && !path) continue;
    out.push({ name, ...(bundle ? { bundle } : {}), ...(path ? { path } : {}), ...(pid !== undefined ? { pid } : {}), running: raw.running === true });
  }
  return out;
}

/**
 * The applications whose process is `spec` (`mspaint.exe`, or `mspaint`), one per launch target. More
 * than one means the name does not say which application to open.
 */
export function findByExe(apps: readonly CuaAppEntry[], spec: string, appx: readonly AppxApp[]): Array<{ app: CuaAppEntry; exe: string }> {
  const wanted = spec.trim();
  if (!wanted || /[\\/]/.test(wanted)) return [];
  const out: Array<{ app: CuaAppEntry; exe: string }> = [];
  const seen = new Set<string>();
  for (const app of apps) {
    const exe = windowsExeOf(app, appx);
    if (!exe || !sameExe(exe, wanted)) continue;
    const key = `${(app.bundle ?? '').toLowerCase()}\0${(app.path ?? '').toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ app, exe });
  }
  return out;
}

// ── Launching a Store application without Cua Driver ────────────────────────

/** A Store application's activation id: `<package family>!<application id>`. */
const AUMID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,63}_[a-z0-9]{13}![A-Za-z0-9._-]{1,64}$/;

/** One entry of the Start menu: what a person sees, and the id Windows launches it by. */
export interface StartApp { name: string; aumid: string }

/**
 * The Start menu's applications. `Get-StartApps` gives each one's AppID: `<family>!<id>` for a Store
 * application, a path or a GUID for a desktop program (those are left out by `parseStartApps`).
 */
export const WINDOWS_START_APPS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Write-Output (ConvertTo-Json -InputObject @(Get-StartApps | ForEach-Object { @{ n = [string]$_.Name; i = [string]$_.AppID } }) -Compress)
`.trim();

export function startAppsCommand(): SystemCommand {
  return { file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WINDOWS_START_APPS_SCRIPT, 'utf16le').toString('base64')] };
}

/**
 * The Store applications of `Get-StartApps`' answer, or null when the answer is not the script's JSON (the
 * list could not be read: that is not "no such application"). A one-entry list comes out of PowerShell as an
 * object, not an array.
 */
export function parseStartApps(stdout: string): StartApp[] | null {
  let parsed: unknown;
  try { parsed = JSON.parse(stdout.trim()); } catch { return null; }
  if (parsed === null || typeof parsed !== 'object') return null;
  const out: StartApp[] = [];
  for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!item || typeof item !== 'object') continue;
    const { n, i } = item as Record<string, unknown>;
    if (typeof n === 'string' && typeof i === 'string' && n.trim() && AUMID.test(i)) out.push({ name: n.trim(), aumid: i });
  }
  return out;
}

/** The family of an application id. */
const familyOf = (aumid: string): string => aumid.slice(0, aumid.indexOf('!'));

/**
 * The Store application `spec` designates: its Start menu name (any case), its id (bare or as the
 * `shell:appsFolder\` path), or its package family when that package has one application. Several
 * applications behind one spelling are refused rather than picked.
 */
export function findStartApp(apps: readonly StartApp[], spec: string): { app: StartApp } | { ambiguous: string[] } | null {
  const wanted = spec.trim().replace(/^shell:appsfolder\\+/i, '').toLowerCase();
  if (!wanted) return null;
  const byKey = (key: (app: StartApp) => string): StartApp[] => {
    const seen = new Set<string>();
    return apps.filter((app) => key(app).toLowerCase() === wanted && !seen.has(app.aumid.toLowerCase()) && !!seen.add(app.aumid.toLowerCase()));
  };
  for (const hits of [byKey((app) => app.aumid), byKey((app) => app.name), byKey((app) => familyOf(app.aumid))]) {
    if (hits.length === 1) return { app: hits[0]! };
    if (hits.length > 1) return { ambiguous: hits.map((hit) => hit.name).slice(0, 5) };
  }
  return null;
}

/** Explorer activates the application the id names, the way the Start menu does; null for anything that is no Store id. */
export function explorerLaunchCommand(aumid: string): SystemCommand | null {
  return AUMID.test(aumid) ? { file: 'explorer.exe', args: [`shell:AppsFolder\\${aumid}`] } : null;
}

/** The process a Store application's launch starts, read from its package manifest, or null. */
export function windowsStoreExe(aumid: string, appx: readonly AppxApp[]): string | null {
  return windowsExeOf({ path: `shell:appsFolder\\${aumid}` }, appx);
}

/** The package family whose manifest `windowsStoreExe` needs. */
export function storeFamily(aumid: string): string | null {
  return AUMID.test(aumid) ? familyOf(aumid) : null;
}
