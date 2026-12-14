/**
 * The macOS launcher of a standalone app: a bundle of its own,
 * `~/Applications/Timon Apps/<Name>.app`, so that the app has its own Dock
 * tile, name and icon (docs/MACOS-APP-BUNDLE.md has the spike behind it).
 *
 * A Dock tile is a process, registered under a bundle: the app's window must
 * live in a process started from a bundle with the app's identity. The bundle
 * is assembled from Timon.app itself:
 * - `Contents/MacOS/<Name>`: a copy of Timon's main executable (a small loader);
 * - `Contents/Frameworks/*.framework`: APFS clones of Timon's (no byte copied
 *   where the volume clones; a plain copy elsewhere). Symbolic links do not
 *   work: the sandboxed renderer cannot read a framework outside its bundle;
 * - `Contents/Frameworks/Electron Helper*.app`: Timon's helpers, renamed to
 *   the first name Electron looks for (`Electron Helper`), since the app's
 *   own name is its `CFBundleName` and `Timon Helper` would not be found;
 * - `Contents/Resources`: clones of `app.asar` (the very code Timon runs, which
 *   `ElectronAsarIntegrity` vouches for), its unpacked files and the shell's
 *   languages, plus the app's `app.icns` drawn from its logo;
 * - `Contents/Info.plist`: Timon's runtime keys, the app's identity
 *   (`com.timon.app.<id>`, its name, its icon), and the keys that make the
 *   bundle ours: `TimonAppId`, and `TimonAppSource`, the version of Timon it
 *   was made from (a different one = a stale bundle, rebuilt).
 * The quarantine flag is cleared, every helper then the bundle is signed ad
 * hoc on this Mac, and the signature checked before the bundle is moved in.
 *
 * What is written on the person's system follows the rules of the Linux and
 * Windows launchers (`app-install.ts`): one closed folder (`Timon Apps`), paths
 * built with `node:path` from a checked id or name, never through a symbolic
 * link, a bundle replaced or removed only when it carries the same app id, and
 * a record of what each app got.
 */
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { ICNS_ENTRIES, buildIconSet, encodeIcns, type IconSource, type Rasterize } from './app-icons.js';
import { STANDALONE_LAUNCHER_FOLDER, isStandaloneAppId, standaloneAppNameProblem } from './app-install-format.js';
import {
  AppInstallError, targetIn, type AppLauncherInput, type InstallResult, type UninstallResult,
} from './app-install.js';

// Inside Electron, `node:fs` opens an `.asar` file as a folder: cloned through it,
// Timon's `app.asar` became a folder of extracted files in the bundle, which
// Electron cannot start from. `original-fs` is the file system as it is, for
// everything this module copies, reads or deletes (a bundle holds an `app.asar`).
const {
  chmodSync, constants, copyFileSync, cpSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, rmdirSync, writeFileSync,
}: typeof import('node:fs') = createRequire(import.meta.url)(process.versions.electron ? 'original-fs' : 'node:fs');

/** The `Info.plist` key that names the app a bundle belongs to: how a bundle is known to be ours. */
export const MAC_APP_ID_KEY = 'TimonAppId';
/** The version of Timon a bundle was made from (`macSourceStamp`). */
export const MAC_APP_SOURCE_KEY = 'TimonAppSource';
/** The Timon.app a bundle was made from, and its bundle id: where the app asks Timon to start it. */
export const MAC_APP_HOST_KEY = 'TimonHostApp';
export const MAC_APP_HOST_ID_KEY = 'TimonHostBundleId';
/** Timon's data folder when the bundle was made: an app started by the Dock finds the same one. */
export const MAC_APP_HOME_KEY = 'TimonHome';

/** Bumped when the bundle's layout changes: every bundle made before is then rebuilt. */
export const MAC_BUNDLE_LAYOUT = 1;

/** The first helper name Electron looks for, whatever the bundle's own name. */
export const MAC_HELPER_NAME = 'Electron Helper';

/** What of Timon's `Contents/Resources` the app's process needs, cloned. */
export const MAC_CLONED_RESOURCES = Object.freeze(['app.asar', 'app.asar.unpacked', 'locales'] as const);

/** The icon file of a bundle. */
export const MAC_ICON_FILE = 'app.icns';

/** The bundle id of an app: `com.timon.app.<id>`, the identity frozen with the formats. */
export function macBundleId(id: string): string {
  if (!isStandaloneAppId(id)) throw new Error('invalid standalone app id');
  return `com.timon.app.${id}`;
}

/** Where the bundles go, and the shell's own files about them. */
export interface MacLauncherDirs {
  /** `~/Applications/Timon Apps`. */
  bundles: string;
  /** The data folders of the apps' processes: `<shell userData>/app-profiles`. */
  profiles: string;
  /** The record of the bundles this shell made. */
  record: string;
}

/** The data folder of an app's process, under the shell's own: its lock, its session, its answers. */
export function macAppProfileDir(shellUserData: string, id: string): string {
  if (!isStandaloneAppId(id)) throw new Error('invalid standalone app id');
  return join(shellUserData, 'app-profiles', id);
}

export function macLauncherDirs(input: { home: string; userData: string }): MacLauncherDirs {
  return {
    bundles: join(input.home, 'Applications', STANDALONE_LAUNCHER_FOLDER),
    profiles: join(input.userData, 'app-profiles'),
    record: join(input.userData, 'standalone-launchers.json'),
  };
}

// ---------------------------------------------------------------- Info.plist

export type PlistValue = string | number | boolean | PlistValue[] | { [key: string]: PlistValue };
export type PlistDict = { [key: string]: PlistValue };

const XML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const XML_UNESCAPES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function xmlText(value: string): string {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value) || [0xfffe, 0xffff].some((code) => value.includes(String.fromCharCode(code)))) throw new AppInstallError('invalid_app', 'a property list value holds a character XML cannot carry');
  return value.replace(/[&<>"']/g, (c) => XML_ESCAPES[c] ?? c);
}

function plistValue(value: PlistValue, indent: string): string {
  if (typeof value === 'string') return `${indent}<string>${xmlText(value)}</string>`;
  if (typeof value === 'boolean') return `${indent}<${value ? 'true' : 'false'}/>`;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new AppInstallError('invalid_app', 'a property list number is not finite');
    return Number.isInteger(value) ? `${indent}<integer>${value}</integer>` : `${indent}<real>${value}</real>`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `${indent}<array/>`;
    return [`${indent}<array>`, ...value.map((item) => plistValue(item, `${indent}\t`)), `${indent}</array>`].join('\n');
  }
  const keys = Object.keys(value).sort();
  if (keys.length === 0) return `${indent}<dict/>`;
  const lines = [`${indent}<dict>`];
  for (const key of keys) {
    lines.push(`${indent}\t<key>${xmlText(key)}</key>`, plistValue(value[key] as PlistValue, `${indent}\t`));
  }
  lines.push(`${indent}</dict>`);
  return lines.join('\n');
}

/** An XML property list, keys sorted: the format `plutil -lint` checks and every macOS tool reads. */
export function plistXml(dict: PlistDict): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    plistValue(dict, ''),
    '</plist>',
    '',
  ].join('\n');
}

/**
 * A string of the top-level dictionary of a property list this module wrote,
 * or `null`. Only our own format is read (a bundle's identity is never taken
 * from a list another tool rewrote, binary for instance: such a bundle is
 * simply not recognised as ours).
 */
export function plistString(xml: string, key: string): string | null {
  const lines = xml.split('\n');
  const want = `\t<key>${xmlText(key)}</key>`;
  const at = lines.indexOf(want);
  if (at < 0) return null;
  const match = /^\t<string>([^<]*)<\/string>$/.exec(lines[at + 1] ?? '');
  if (!match) return null;
  const raw = match[1] ?? '';
  if (/&(?!(amp|lt|gt|quot|apos);)/.test(raw)) return null;
  return raw.replace(/&(amp|lt|gt|quot|apos);/g, (_m, name: string) => XML_UNESCAPES[name] ?? '');
}

/** The keys of Timon's `Info.plist` a bundle keeps: what its runtime needs, never Timon's identity, links or documents. */
export const MAC_KEPT_KEYS = Object.freeze([
  'CFBundleDevelopmentRegion', 'CFBundleInfoDictionaryVersion', 'CFBundleShortVersionString', 'CFBundleVersion',
  'ElectronAsarIntegrity', 'LSEnvironment', 'LSMinimumSystemVersion', 'NSAppTransportSecurity', 'NSHighResolutionCapable',
  'NSPrefersDisplaySafeAreaCompatibilityMode', 'NSPrincipalClass', 'NSQuitAlwaysKeepsWindows', 'NSRequiresAquaSystemAppearance',
  'NSSupportsAutomaticGraphicsSwitching',
] as const);

function asPlist(value: unknown, depth = 0): PlistValue | undefined {
  if (depth > 8) return undefined;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const out: PlistValue[] = [];
    for (const item of value) {
      const converted = asPlist(item, depth + 1);
      if (converted === undefined) return undefined;
      out.push(converted);
    }
    return out;
  }
  if (value && typeof value === 'object') {
    const out: PlistDict = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const converted = asPlist(item, depth + 1);
      if (converted === undefined) return undefined;
      out[key] = converted;
    }
    return out;
  }
  return undefined;
}

function kept(source: Record<string, unknown>, keys: readonly string[]): PlistDict {
  const out: PlistDict = {};
  for (const key of keys) {
    const value = asPlist(source[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** The asar hash Timon's `Info.plist` vouches for, or `null` (a build without the integrity fuse). */
export function asarIntegrityHash(info: Record<string, unknown>): string | null {
  const integrity = info.ElectronAsarIntegrity;
  if (!integrity || typeof integrity !== 'object') return null;
  const entry = (integrity as Record<string, unknown>)['Resources/app.asar'];
  const hash = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).hash : undefined;
  return typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) ? hash : null;
}

/**
 * What a bundle made from this Timon records about it: the layout, Timon's
 * version and the hash of its code. Any difference with the Timon running now
 * makes the bundle stale.
 */
export function macSourceStamp(info: Record<string, unknown>): string {
  const version = typeof info.CFBundleVersion === 'string' ? info.CFBundleVersion : '?';
  return `layout ${MAC_BUNDLE_LAYOUT}; version ${version}; asar ${asarIntegrityHash(info) ?? 'none'}`;
}

/** The app's `Info.plist`. */
export function macAppInfo(source: Record<string, unknown>, app: {
  id: string; name: string; executable: string; stamp: string; hostApp: string; hostBundleId: string; home: string;
}): PlistDict {
  return {
    ...kept(source, MAC_KEPT_KEYS),
    CFBundleDisplayName: app.name,
    CFBundleExecutable: app.executable,
    CFBundleIconFile: MAC_ICON_FILE,
    CFBundleIdentifier: macBundleId(app.id),
    CFBundleName: app.name,
    CFBundlePackageType: 'APPL',
    CFBundleSignature: '????',
    // `mailto:` listed, as Timon lists it, so the app can become the email app when the person asks.
    CFBundleURLTypes: [{ CFBundleURLName: 'Email link', CFBundleURLSchemes: ['mailto'] }],
    LSApplicationCategoryType: 'public.app-category.productivity',
    NSCameraUsageDescription: `${app.name} can use the camera, with your permission.`,
    NSMicrophoneUsageDescription: `${app.name} can use the microphone, with your permission.`,
    [MAC_APP_ID_KEY]: app.id,
    [MAC_APP_SOURCE_KEY]: app.stamp,
    [MAC_APP_HOST_KEY]: app.hostApp,
    [MAC_APP_HOST_ID_KEY]: app.hostBundleId,
    [MAC_APP_HOME_KEY]: app.home,
  };
}

/** The `Info.plist` of a helper of the app: Timon's helper's runtime keys, renamed. */
export function macHelperInfo(source: Record<string, unknown>, input: { id: string; name: string; suffix: string }): PlistDict {
  const tag = input.suffix.replace(/[^A-Za-z0-9]/g, '');
  return {
    ...kept(source, ['CFBundleInfoDictionaryVersion', 'CFBundleVersion', 'LSEnvironment', 'NSSupportsAutomaticGraphicsSwitching']),
    CFBundleDisplayName: `${input.name} Helper${input.suffix}`,
    CFBundleExecutable: `${MAC_HELPER_NAME}${input.suffix}`,
    CFBundleIdentifier: `${macBundleId(input.id)}.helper${tag ? `.${tag}` : ''}`,
    CFBundleName: `${MAC_HELPER_NAME}${input.suffix}`,
    CFBundlePackageType: 'APPL',
    LSUIElement: true,
  };
}

/**
 * The suffixes of Timon's helpers (`''`, `' (Renderer)'`, …) among the names
 * of its `Contents/Frameworks`: whatever helpers this Electron ships.
 */
export function helperSuffixes(names: readonly string[], sourceName: string): string[] {
  const prefix = `${sourceName} Helper`;
  const out: string[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.app')) continue;
    const suffix = name.slice(prefix.length, -'.app'.length);
    if (suffix === '' || /^ \([A-Za-z0-9 ]{1,32}\)$/.test(suffix)) out.push(suffix);
  }
  return out.sort();
}

/** The app's identity as its own bundle's `Info.plist` gives it, or `null` for any other bundle (Timon's own). */
export function macAppIdentity(xml: string): { id: string; name: string; home: string | null; hostApp: string | null; hostBundleId: string | null } | null {
  const id = plistString(xml, MAC_APP_ID_KEY);
  if (!id || !isStandaloneAppId(id) || plistString(xml, 'CFBundleIdentifier') !== macBundleId(id)) return null;
  const name = plistString(xml, 'CFBundleName');
  if (!name || standaloneAppNameProblem(name) !== null) return null;
  const absolute = (value: string | null): string | null => (value && isAbsolute(value) ? value : null);
  return {
    id,
    name,
    home: absolute(plistString(xml, MAC_APP_HOME_KEY)),
    hostApp: absolute(plistString(xml, MAC_APP_HOST_KEY)),
    hostBundleId: plistString(xml, MAC_APP_HOST_ID_KEY),
  };
}

/** The `.app` folder holding `execPath` (`<bundle>/Contents/MacOS/<exe>`). */
export function bundleOfExecutable(execPath: string): string {
  return resolve(dirname(execPath), '..', '..');
}

// ---------------------------------------------------------------- the lock of a running app

/**
 * The process holding Electron's single-instance lock in `profile`, or
 * `null`: the lock is a symbolic link `SingletonLock` → `<host>-<pid>`.
 * Alive is checked by signal 0 (same user: the app's process is ours).
 */
export function lockHolder(profile: string, alive: (pid: number) => boolean = processAlive): number | null {
  let target: string;
  try { target = readlinkSync(join(profile, 'SingletonLock')); } catch { return null; }
  const match = /-(\d{1,10})$/.exec(target);
  const pid = match ? Number(match[1]) : NaN;
  if (!Number.isInteger(pid) || pid <= 1) return null;
  return alive(pid) ? pid : null;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// ---------------------------------------------------------------- the installer

/** What only macOS does, behind an interface: the tools of the system, faked in tests. */
export interface MacOps {
  /** A property list as JSON (`plutil -convert json`), or `null` when it does not read. */
  readPlist(path: string): Promise<Record<string, unknown> | null>;
  /** Signs a bundle ad hoc (`codesign --force --sign -`); throws when it could not. */
  sign(bundle: string): Promise<void>;
  /** Checks a bundle's signature (`codesign --verify --strict`); throws when it does not hold. */
  verify(bundle: string): Promise<void>;
  /** Clears the quarantine flag a clone may have kept from Timon.app. */
  clearQuarantine(bundle: string): Promise<void>;
  /** Tells LaunchServices a bundle came (`register`) or went; failures are not the install's. */
  register(bundle: string): Promise<void>;
  unregister(bundle: string): Promise<void>;
  /** Asks the app running from `bundle` to quit, and resolves once it did or could not. */
  quit(bundle: string): Promise<void>;
}

export interface MacInstallerDeps {
  dirs: MacLauncherDirs;
  /** The Timon.app the bundles are made from. */
  source: string;
  /** Timon's data folder, written in each bundle. */
  home: string;
  rasterize: Rasterize;
  ops: MacOps;
  log?: (line: string) => void;
  /** Whether the process holding a lock is alive: faked in tests. */
  alive?: (pid: number) => boolean;
}

/** A bundle of this system, as read from the disk. */
export interface MacBundleState {
  /** The bundle's folder. */
  path: string;
  /** The executable Timon starts, inside it. */
  executable: string;
  /** Made from another Timon than the one running. */
  stale: boolean;
  /** Its process runs. */
  running: boolean;
}

interface RecordEntry { name: string; files: string[]; desktopShortcut: boolean }

const RECORD_VERSION = 1;

interface Source {
  info: Record<string, unknown>;
  name: string;
  executable: string;
  stamp: string;
  helpers: { suffix: string; info: Record<string, unknown> }[];
  bundleId: string;
}

type EntryKind = 'absent' | 'folder' | 'link' | 'other';

function entryKind(path: string): EntryKind {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return 'link';
    return st.isDirectory() ? 'folder' : 'other';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    throw error;
  }
}

function readSmall(path: string, max: number): Buffer | null {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > max) return null;
    return readFileSync(path);
  } catch {
    return null;
  }
}

/** A plain file name: what a bundle's `CFBundleExecutable` must be before it is joined to a path. */
function plainName(name: string | null): name is string {
  return !!name && name !== '.' && name !== '..' && name === basename(name) && !/[\\/\u0000]/.test(name);
}

/** Installs, repairs and removes the bundles of standalone apps; one operation at a time. */
export class MacAppBundleInstaller {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly allowed: ReadonlySet<string>;
  private source: Promise<Source> | null = null;

  constructor(private readonly deps: MacInstallerDeps) {
    this.allowed = new Set([resolve(deps.dirs.bundles)]);
  }

  install(app: AppLauncherInput, _opts: { desktopShortcut?: boolean } = {}): Promise<InstallResult> {
    return this.serial(() => this.installNow(app, { quitIfStale: true }));
  }

  uninstall(app: { id: string; name?: string }): Promise<UninstallResult> {
    return this.serial(() => this.uninstallNow(app));
  }

  /**
   * Rebuilds the bundles a person deleted, whose app was renamed, or that an
   * update of Timon left stale, for the apps this system installed. A stale
   * bundle whose app runs is left for later: its helpers would change version
   * under it.
   */
  repair(apps: readonly AppLauncherInput[]): Promise<{ repaired: string[]; failed: { id: string; error: string }[] }> {
    return this.serial(async () => {
      const record = this.readRecord();
      const repaired: string[] = [];
      const failed: { id: string; error: string }[] = [];
      for (const app of apps) {
        const entry = record.get(app.id);
        if (!entry) continue;
        try {
          const state = await this.stateNow(app.id);
          const renamed = entry.name !== app.name.normalize('NFC');
          if (state && !state.stale && !renamed) continue;
          if (state?.running) {
            this.deps.log?.(`[standalone] ${app.id}: its bundle is out of date but the app runs, rebuilt at its next start`);
            continue;
          }
          await this.installNow(app, { quitIfStale: false });
          repaired.push(app.id);
        } catch (error) {
          failed.push({ id: app.id, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return { repaired, failed };
    });
  }

  installed(): string[] {
    return [...this.readRecord().keys()];
  }

  status(id: string): { installed: boolean; missing: boolean; desktopShortcut: boolean } {
    const entry = isStandaloneAppId(id) ? this.readRecord().get(id) : undefined;
    if (!entry) return { installed: false, missing: false, desktopShortcut: false };
    return { installed: true, missing: entry.files.some((file) => entryKind(file) !== 'folder'), desktopShortcut: false };
  }

  /** The app's bundle on this system, or `null` when it has none (or one that is not ours any more). */
  state(id: string): Promise<MacBundleState | null> {
    return this.serial(() => this.stateNow(id));
  }

  /**
   * The bundle to start for `id`: rebuilt first when it is stale or missing
   * and its app does not run, with `app` (its name and logo) when Timon could
   * read it. `null` when the app has no bundle here.
   */
  ready(id: string, app: AppLauncherInput | null): Promise<MacBundleState | null> {
    return this.serial(async () => {
      if (!this.readRecord().has(id)) return null;
      const state = await this.stateNow(id);
      if (state && (!state.stale || state.running)) return state;
      if (!app) return state;
      try {
        await this.installNow(app, { quitIfStale: false });
      } catch (error) {
        this.deps.log?.(`[standalone] ${id}: the bundle could not be rebuilt (${error instanceof Error ? error.message : String(error)})`);
        return state;
      }
      return this.stateNow(id);
    });
  }

  /** Whether the app's process runs. */
  running(id: string): boolean {
    if (!isStandaloneAppId(id)) return false;
    return lockHolder(join(this.deps.dirs.profiles, id), this.deps.alive) !== null;
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private readSource(): Promise<Source> {
    this.source ??= (async () => {
      const contents = join(this.deps.source, 'Contents');
      const info = await this.deps.ops.readPlist(join(contents, 'Info.plist'));
      if (!info) throw new AppInstallError('unsafe_path', `${this.deps.source} has no readable Info.plist`);
      const name = typeof info.CFBundleName === 'string' ? info.CFBundleName : null;
      const executable = typeof info.CFBundleExecutable === 'string' ? info.CFBundleExecutable : null;
      const bundleId = typeof info.CFBundleIdentifier === 'string' ? info.CFBundleIdentifier : null;
      if (!plainName(name) || !plainName(executable) || !bundleId) throw new AppInstallError('unsafe_path', `${this.deps.source} is not an app bundle`);
      const suffixes = helperSuffixes(readdirSync(join(contents, 'Frameworks')), name);
      if (!suffixes.includes('')) throw new AppInstallError('unsafe_path', `${this.deps.source} has no helper`);
      const helpers: Source['helpers'] = [];
      for (const suffix of suffixes) {
        const helperInfo = await this.deps.ops.readPlist(join(contents, 'Frameworks', `${name} Helper${suffix}.app`, 'Contents', 'Info.plist'));
        if (!helperInfo) throw new AppInstallError('unsafe_path', `the helper${suffix} of ${this.deps.source} has no readable Info.plist`);
        helpers.push({ suffix, info: helperInfo });
      }
      return { info, name, executable, stamp: macSourceStamp(info), helpers, bundleId };
    })();
    // A failed read is tried again next time (Timon.app being replaced by an update, say).
    this.source.catch(() => { this.source = null; });
    return this.source;
  }

  private async stateNow(id: string): Promise<MacBundleState | null> {
    if (!isStandaloneAppId(id)) return null;
    const entry = this.readRecord().get(id);
    const path = entry?.files[0];
    if (!path || !this.owns(id, path)) return null;
    const xml = readSmall(join(path, 'Contents', 'Info.plist'), 256 * 1024)?.toString('utf8') ?? '';
    const executable = plistString(xml, 'CFBundleExecutable');
    if (!plainName(executable)) return null;
    let stale = true;
    try { stale = plistString(xml, MAC_APP_SOURCE_KEY) !== (await this.readSource()).stamp; } catch { /* Timon.app unreadable: rebuilt once it reads */ }
    return { path, executable: join(path, 'Contents', 'MacOS', executable), stale, running: this.running(id) };
  }

  private async installNow(app: AppLauncherInput, opts: { quitIfStale: boolean }): Promise<InstallResult> {
    if (!isStandaloneAppId(app.id)) throw new AppInstallError('invalid_app', 'invalid standalone app id');
    const name = app.name.normalize('NFC');
    const problem = standaloneAppNameProblem(name);
    if (problem) throw new AppInstallError('invalid_app', problem);
    const { dirs, ops } = this.deps;
    const target = targetIn(this.allowed, dirs.bundles, `${name}.app`);
    // Every check before the first write: a conflict leaves the system as it was.
    this.assertReplaceable(app.id, target);
    const source = await this.readSource();
    const record = this.readRecord();
    // The app's other bundles: the one before a rename, a copy the person renamed in the folder.
    const others = [...new Set([...(record.get(app.id)?.files ?? []), ...this.bundleNames().map((entry) => join(dirs.bundles, entry))])]
      .filter((file) => resolve(file) !== resolve(target) && this.owns(app.id, file));
    this.ensureBundlesFolder();
    const staging = join(dirs.bundles, `.${app.id}-${randomBytes(6).toString('hex')}.app`);
    let iconSource: IconSource;
    try {
      iconSource = await this.assemble(staging, source, { id: app.id, name, logo: app.logo });
      await ops.clearQuarantine(staging);
      for (const { suffix } of source.helpers) await ops.sign(join(staging, 'Contents', 'Frameworks', `${MAC_HELPER_NAME}${suffix}.app`));
      await ops.sign(staging);
      await ops.verify(staging);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
    // A running app keeps its bundle while it runs, unless the new one is the very same build
    // at the same place: its helpers are started from that path for as long as it runs.
    if (this.running(app.id)) {
      const xml = readSmall(join(target, 'Contents', 'Info.plist'), 256 * 1024)?.toString('utf8') ?? '';
      const sameBuild = entryKind(target) !== 'folder' || plistString(xml, MAC_APP_SOURCE_KEY) === source.stamp;
      if (!sameBuild || others.length > 0) {
        if (opts.quitIfStale) await ops.quit(entryKind(target) === 'folder' ? target : (others[0] ?? target));
        if (this.running(app.id)) {
          rmSync(staging, { recursive: true, force: true });
          throw new AppInstallError('launcher_conflict', `${app.id} runs from its current bundle: it is rebuilt once it quits`);
        }
      }
    }
    this.swapIn(staging, target, app.id);
    for (const other of others) {
      if (!this.owns(app.id, other)) continue;
      this.removeBundle(other);
      await ops.unregister(other).catch(() => undefined);
    }
    await ops.register(target).catch(() => undefined);
    record.set(app.id, { name, files: [target], desktopShortcut: false });
    this.writeRecord(record);
    this.deps.log?.(`[standalone] ${app.id}: bundle ${basename(target)} written (${source.stamp})`);
    return { id: app.id, files: [target], iconSource };
  }

  /** The bundle, in `staging`. */
  private async assemble(staging: string, source: Source, app: { id: string; name: string; logo: string | null }): Promise<IconSource> {
    const from = join(this.deps.source, 'Contents');
    const to = join(staging, 'Contents');
    for (const dir of ['MacOS', 'Frameworks', 'Resources']) mkdirSync(join(to, dir), { recursive: true, mode: 0o755 });
    // The app's name is its executable's too: what Activity Monitor and `ps` show.
    copyFileSync(join(from, 'MacOS', source.executable), join(to, 'MacOS', app.name));
    chmodSync(join(to, 'MacOS', app.name), 0o755);
    const clone = (src: string, dst: string): void => {
      // A clone where the volume makes one (APFS): no byte copied; a plain copy elsewhere.
      cpSync(src, dst, { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true, errorOnExist: true, force: false });
    };
    for (const name of readdirSync(join(from, 'Frameworks'))) {
      if (name.endsWith('.framework')) clone(join(from, 'Frameworks', name), join(to, 'Frameworks', name));
    }
    for (const { suffix, info } of source.helpers) {
      const helper = join(to, 'Frameworks', `${MAC_HELPER_NAME}${suffix}.app`, 'Contents');
      mkdirSync(join(helper, 'MacOS'), { recursive: true, mode: 0o755 });
      const helperExecutable = join(helper, 'MacOS', `${MAC_HELPER_NAME}${suffix}`);
      copyFileSync(join(from, 'Frameworks', `${source.name} Helper${suffix}.app`, 'Contents', 'MacOS', `${source.name} Helper${suffix}`), helperExecutable);
      chmodSync(helperExecutable, 0o755);
      writeFileSync(join(helper, 'Info.plist'), plistXml(macHelperInfo(info, { id: app.id, name: app.name, suffix })), { mode: 0o644 });
      writeFileSync(join(helper, 'PkgInfo'), 'APPL????', { mode: 0o644 });
    }
    for (const name of MAC_CLONED_RESOURCES) {
      if (entryKind(join(from, 'Resources', name)) !== 'absent') clone(join(from, 'Resources', name), join(to, 'Resources', name));
    }
    // The localizations macOS picks the app's language from (its menus, its dialogs), empty:
    // Timon's InfoPlist.strings would put Timon's name in the app's usage descriptions.
    for (const name of readdirSync(join(from, 'Resources'))) {
      if (/^[A-Za-z0-9_-]{1,32}\.lproj$/.test(name)) mkdirSync(join(to, 'Resources', name), { mode: 0o755 });
    }
    const sizes = [...new Set(ICNS_ENTRIES.map(([, size]) => size))];
    const { set, source: iconSource } = await buildIconSet(app, this.deps.rasterize, sizes);
    writeFileSync(join(to, 'Resources', MAC_ICON_FILE), encodeIcns(set), { mode: 0o644 });
    writeFileSync(join(to, 'Info.plist'), plistXml(macAppInfo(source.info, {
      id: app.id, name: app.name, executable: app.name, stamp: source.stamp, hostApp: resolve(this.deps.source), hostBundleId: source.bundleId, home: this.deps.home,
    })), { mode: 0o644 });
    writeFileSync(join(to, 'PkgInfo'), 'APPL????', { mode: 0o644 });
    return iconSource;
  }

  /** Moves `staging` to `target`, the bundle there first set aside: never half an app at the person's path. */
  private swapIn(staging: string, target: string, id: string): void {
    if (entryKind(target) === 'absent') {
      renameSync(staging, target);
      return;
    }
    if (!this.owns(id, target)) {
      rmSync(staging, { recursive: true, force: true });
      throw new AppInstallError('launcher_conflict', `${target} exists and is not this app's bundle`);
    }
    const aside = join(dirname(target), `.${id}-${randomBytes(6).toString('hex')}.old.app`);
    renameSync(target, aside);
    try {
      renameSync(staging, target);
    } catch (error) {
      renameSync(aside, target);
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
    rmSync(aside, { recursive: true, force: true });
  }

  private async uninstallNow(app: { id: string; name?: string }): Promise<UninstallResult> {
    if (!isStandaloneAppId(app.id)) throw new AppInstallError('invalid_app', 'invalid standalone app id');
    const { dirs, ops } = this.deps;
    const record = this.readRecord();
    const candidates = new Set(record.get(app.id)?.files ?? []);
    const name = app.name?.normalize('NFC');
    if (name && standaloneAppNameProblem(name) === null) candidates.add(targetIn(this.allowed, dirs.bundles, `${name}.app`));
    // A bundle the person renamed in the folder is still found by its id.
    for (const entry of this.bundleNames()) candidates.add(join(dirs.bundles, entry));
    const removed: string[] = [];
    const kept: string[] = [];
    for (const path of candidates) {
      if (!this.allowed.has(dirname(resolve(path))) || entryKind(path) === 'absent') continue;
      if (!this.owns(app.id, path)) {
        // Only what stands where this app's bundle was: another app's bundle in the folder is not news.
        if (record.get(app.id)?.files.includes(path) || basename(path) === `${name}.app`) kept.push(path);
        continue;
      }
      if (this.running(app.id)) await ops.quit(path);
      this.removeBundle(path);
      await ops.unregister(path).catch(() => undefined);
      removed.push(path);
    }
    // The app's process data: its session, its answers. Only its own folder, never through a link.
    const profile = join(dirs.profiles, app.id);
    if (entryKind(profile) === 'folder' && !this.running(app.id)) rmSync(profile, { recursive: true, force: true });
    if (record.delete(app.id)) this.writeRecord(record);
    if (entryKind(dirs.bundles) === 'folder') {
      try { rmdirSync(dirs.bundles); } catch { /* not empty, or already gone */ }
    }
    return { id: app.id, removed, kept };
  }

  /** The visible `.app` folders of `Timon Apps`. */
  private bundleNames(): string[] {
    try {
      return readdirSync(this.deps.dirs.bundles).filter((name) => name.endsWith('.app') && !name.startsWith('.'));
    } catch {
      return [];
    }
  }

  /** Sets a bundle aside under a hidden name, then deletes it. */
  private removeBundle(path: string): void {
    const aside = join(dirname(path), `.${basename(path, '.app')}-${randomBytes(6).toString('hex')}.gone.app`);
    renameSync(path, aside);
    rmSync(aside, { recursive: true, force: true });
  }

  /** Whether `path` is a real folder in `Timon Apps` whose `Info.plist` names this app. */
  private owns(id: string, path: string): boolean {
    if (!this.allowed.has(dirname(resolve(path))) || entryKind(path) !== 'folder') return false;
    if (entryKind(join(path, 'Contents')) !== 'folder') return false;
    const xml = readSmall(join(path, 'Contents', 'Info.plist'), 256 * 1024);
    return xml !== null && macAppIdentity(xml.toString('utf8'))?.id === id;
  }

  private assertReplaceable(id: string, path: string): void {
    const kind = entryKind(path);
    if (kind === 'absent') return;
    if (kind !== 'folder') throw new AppInstallError('unsafe_path', `${path} is not a folder`);
    if (!this.owns(id, path)) throw new AppInstallError('launcher_conflict', `${path} exists and is not this app's bundle`);
  }

  /** `~/Applications` taken as the system has it (created when absent); `Timon Apps` must be a real folder. */
  private ensureBundlesFolder(): void {
    const { bundles } = this.deps.dirs;
    mkdirSync(dirname(bundles), { recursive: true, mode: 0o755 });
    const kind = entryKind(bundles);
    if (kind === 'absent') mkdirSync(bundles, { mode: 0o755 });
    else if (kind !== 'folder') throw new AppInstallError('unsafe_path', `${bundles} is not a real folder`);
  }

  private readRecord(): Map<string, RecordEntry> {
    const out = new Map<string, RecordEntry>();
    const bytes = readSmall(this.deps.dirs.record, 1024 * 1024);
    if (!bytes) return out;
    let parsed: unknown;
    try { parsed = JSON.parse(bytes.toString('utf8')); } catch { return out; }
    if (!parsed || typeof parsed !== 'object') return out;
    const { version, apps } = parsed as { version?: unknown; apps?: unknown };
    if (version !== RECORD_VERSION || !apps || typeof apps !== 'object') return out;
    for (const [id, value] of Object.entries(apps as Record<string, unknown>)) {
      if (!isStandaloneAppId(id) || !value || typeof value !== 'object') continue;
      const { name, files } = value as Record<string, unknown>;
      if (typeof name !== 'string' || !Array.isArray(files) || files.length !== 1) continue;
      const [file] = files as unknown[];
      // A record edited by hand names nothing outside the bundles folder.
      if (typeof file !== 'string' || !isAbsolute(file) || !this.allowed.has(dirname(resolve(file))) || !file.endsWith('.app')) continue;
      out.set(id, { name, files: [file], desktopShortcut: false });
    }
    return out;
  }

  private writeRecord(record: Map<string, RecordEntry>): void {
    const path = this.deps.dirs.record;
    mkdirSync(dirname(path), { recursive: true });
    const apps = Object.fromEntries([...record].sort(([a], [b]) => a.localeCompare(b)));
    const temporary = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}.tmp`);
    writeFileSync(temporary, `${JSON.stringify({ version: RECORD_VERSION, apps }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  }
}
