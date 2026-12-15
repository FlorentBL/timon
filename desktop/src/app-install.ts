/**
 * The system launchers of standalone apps, on Linux and Windows (the macOS
 * launcher is a bundle of its own, written by its own module).
 *
 * Linux: a `.desktop` entry in `$XDG_DATA_HOME/applications`
 * (`timon-app-<id>.desktop`: named by the id, a rename rewrites it in place)
 * and its PNG icons under `$XDG_DATA_HOME/icons/hicolor/<size>/apps`.
 * Windows: a Start menu shortcut in `Programs/Timon Apps/<name>.lnk`, with
 * the app's AppUserModelId and a multi-size `.ico` kept in the shell's own
 * folder, and on request a copy on the Desktop. Both open
 * `timon://app/<id>?window=1` through Timon's own executable.
 *
 * What is written on a person's system follows four rules:
 * - every file goes to a closed list of folders (`writableDirs`), its path
 *   built with `node:path` from a checked id or name, never by concatenation;
 * - an existing file is replaced or removed only when it carries the same app
 *   id: the `X-Timon-App-Id` key of a `.desktop`, a `tEXt` chunk of a PNG, the
 *   link in a shortcut's arguments. A launcher a person made, or one this shell
 *   wrote and the person renamed, is never touched;
 * - a symbolic link is never followed: the shell refuses to write through one
 *   and never deletes one, and the folders it creates under the icon theme and
 *   its own data folder must be real ones (the XDG roots are taken as they are);
 * - a record (`standalone-launchers.json`, in the shell's data folder) keeps
 *   which files each app got, so a rename moves the shortcut and an uninstall
 *   finds it again. Installing twice is a repair; uninstalling twice is a no-op.
 */
import { randomBytes } from 'node:crypto';
import { closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  ICO_SIZES, LINUX_ICON_SIZES, buildIconSet, encodeIco, pngTextValue, withPngText, type IconSource, type Rasterize,
} from './app-icons.js';
import {
  STANDALONE_LAUNCHER_FOLDER, isStandaloneAppId, linuxWmClass, standaloneAppLink, standaloneAppNameProblem, windowsAppUserModelId,
} from './app-install-format.js';

export type LauncherPlatform = 'linux' | 'win32';

/** Where the launchers of this system go; `null` for a folder the platform has no use for. */
export interface LauncherDirs {
  platform: LauncherPlatform;
  /** Linux: `$XDG_DATA_HOME/applications`. */
  applications: string | null;
  /** Linux: `$XDG_DATA_HOME/icons/hicolor`. */
  iconTheme: string | null;
  /** Windows: `Start Menu/Programs/Timon Apps`. */
  startMenu: string | null;
  /** Windows: the Desktop, for the copy a person asks for. */
  desktop: string | null;
  /** The shell's folder for what a shortcut points at: the `.ico` files. */
  iconStore: string;
  /** The record of the launchers this shell wrote. */
  record: string;
}

/** The shell's own folder of the apps' `.ico` files, under its data folder: a window shows the same icon as its shortcut. */
export function appIconStoreIn(userData: string): string {
  return join(userData, 'app-icons');
}

export function launcherDirs(input: {
  platform: LauncherPlatform;
  env: NodeJS.ProcessEnv;
  home: string;
  /** Electron's `appData`: `%APPDATA%` on Windows. */
  appData: string;
  /** Electron's `desktop`. */
  desktop: string;
  /** Electron's `userData`. */
  userData: string;
}): LauncherDirs {
  const own = { iconStore: appIconStoreIn(input.userData), record: join(input.userData, 'standalone-launchers.json') };
  if (input.platform === 'win32') {
    return {
      platform: 'win32', applications: null, iconTheme: null,
      startMenu: join(input.appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', STANDALONE_LAUNCHER_FOLDER),
      desktop: input.desktop, ...own,
    };
  }
  // The XDG Base Directory specification ignores a relative value.
  const xdg = input.env.XDG_DATA_HOME;
  const dataHome = xdg && isAbsolute(xdg) ? xdg : join(input.home, '.local', 'share');
  return {
    platform: 'linux', applications: join(dataHome, 'applications'), iconTheme: join(dataHome, 'icons', 'hicolor'),
    startMenu: null, desktop: null, ...own,
  };
}

/**
 * The closed list of folders the installer writes launchers in, and removes
 * them from. The record is not in it: it is one fixed file of the shell's data
 * folder, and the rest of that folder is none of the installer's business.
 */
export function writableDirs(dirs: LauncherDirs): ReadonlySet<string> {
  const out = [dirs.iconStore];
  if (dirs.platform === 'linux' && dirs.applications && dirs.iconTheme) {
    out.push(dirs.applications, ...LINUX_ICON_SIZES.map((size) => linuxIconDir(dirs.iconTheme as string, size)));
  }
  if (dirs.platform === 'win32' && dirs.startMenu) {
    out.push(dirs.startMenu);
    if (dirs.desktop) out.push(dirs.desktop);
  }
  return new Set(out.map((dir) => resolve(dir)));
}

/**
 * Whether two paths name the same file on `platform`: Windows folds case (NTFS
 * as Windows opens it), Linux does not.
 */
export function samePath(platform: LauncherPlatform, a: string, b: string): boolean {
  const left = resolve(a);
  const right = resolve(b);
  return platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function linuxIconDir(iconTheme: string, size: number): string {
  return join(iconTheme, `${size}x${size}`, 'apps');
}

export type AppInstallErrorCode = 'invalid_app' | 'launcher_conflict' | 'unsafe_path';

export class AppInstallError extends Error {
  constructor(readonly code: AppInstallErrorCode, message: string) {
    super(message);
    this.name = 'AppInstallError';
  }
}

/** The path of `fileName` in `dir`, refused unless `dir` is one of `allowed` and the name a single plain segment. */
export function targetIn(allowed: ReadonlySet<string>, dir: string, fileName: string): string {
  if (!fileName || fileName === '.' || fileName === '..' || fileName !== basename(fileName) || /[\\/\u0000]/.test(fileName)) {
    throw new AppInstallError('unsafe_path', 'a launcher file name is not a plain name');
  }
  const folder = resolve(dir);
  const target = join(folder, fileName);
  if (!allowed.has(folder) || dirname(target) !== folder) throw new AppInstallError('unsafe_path', `${folder} is not a launcher folder`);
  return target;
}

/** How the shell starts itself: a launcher runs this, followed by the app's link. */
export interface LaunchCommand {
  file: string;
  args: string[];
}

/**
 * The command a launcher runs. A package starts its executable (on Linux the
 * AppImage file itself, never its mount point, which changes at each run); a
 * shell run from the sources starts Electron with the app's folder.
 */
export function launchCommand(input: { packaged: boolean; execPath: string; appPath: string; appImage?: string | undefined }): LaunchCommand {
  if (!input.packaged) return { file: input.execPath, args: [input.appPath] };
  if (input.appImage && isAbsolute(input.appImage)) return { file: input.appImage, args: [] };
  return { file: input.execPath, args: [] };
}

/**
 * One argument of a `.desktop` `Exec` line (Desktop Entry Specification,
 * "The Exec key"): left bare when it holds only plain path characters,
 * otherwise quoted with `"`, `` ` ``, `$` and `\` escaped; `%` doubled so it
 * is never read as a field code. A control character cannot be written: refused.
 */
export function desktopExecArg(arg: string): string {
  if (arg.length === 0 || /[\u0000-\u001f\u007f]/.test(arg)) {
    throw new AppInstallError('unsafe_path', 'a launcher command is empty or holds a control character');
  }
  const percent = arg.replaceAll('%', '%%');
  if (/^[A-Za-z0-9_/.+,:=@-]+$/.test(percent)) return percent;
  return `"${percent.replace(/(["`$\\])/g, '\\$1')}"`;
}

/** A `.desktop` string value: the backslash escaped, which the spec applies before the `Exec` quoting. */
function desktopString(value: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new AppInstallError('invalid_app', 'a launcher value holds a control character');
  return value.replaceAll('\\', '\\\\');
}

/** The key a launcher's `.desktop` names its app by. */
export const DESKTOP_APP_ID_KEY = 'X-Timon-App-Id';

/** The `tEXt` key a launcher's PNG icons name their app by. */
export const PNG_APP_ID_KEY = 'Timon-App';

/** The `.desktop` entry of an app. */
export function desktopEntryText(input: { id: string; name: string; command: LaunchCommand }): string {
  const exec = [input.command.file, ...input.command.args, standaloneAppLink(input.id, { window: true })].map(desktopExecArg).join(' ');
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.5',
    `Name=${desktopString(input.name)}`,
    'Comment=Timon app',
    `Exec=${desktopString(exec)}`,
    `Icon=${linuxWmClass(input.id)}`,
    'Terminal=false',
    'Categories=Utility;X-Timon-Apps;',
    `StartupWMClass=${linuxWmClass(input.id)}`,
    'StartupNotify=true',
    `${DESKTOP_APP_ID_KEY}=${input.id}`,
    '',
  ].join('\n');
}

/** The app id a `.desktop` entry claims (`X-Timon-App-Id` of its `[Desktop Entry]` group), or `null`. */
export function desktopEntryAppId(text: string): string | null {
  let inMain = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inMain = line === '[Desktop Entry]';
      continue;
    }
    if (!inMain) continue;
    const eq = line.indexOf('=');
    if (eq > 0 && line.slice(0, eq).trim() === DESKTOP_APP_ID_KEY) {
      const value = line.slice(eq + 1).trim();
      return isStandaloneAppId(value) ? value : null;
    }
  }
  return null;
}

/** Arguments of a Windows shortcut: each quoted when it holds a space; a `"` is refused (no Windows path or link holds one). */
export function windowsArgs(args: readonly string[]): string {
  return args.map((arg) => {
    if (arg.length === 0 || /["\u0000-\u001f]/.test(arg)) throw new AppInstallError('unsafe_path', 'a shortcut argument is empty or holds a quote');
    return /\s/.test(arg) ? `"${arg}"` : arg;
  }).join(' ');
}

/** A Windows shortcut, as Electron's `shell.writeShortcutLink` takes it. */
export interface WindowsShortcut {
  target: string;
  args: string;
  appUserModelId: string;
  icon: string;
  iconIndex: number;
  description: string;
  cwd: string;
}

/** Reading and writing `.lnk` files: Electron's `shell` on Windows, a fake in tests. */
export interface ShortcutOps {
  /** Creates or overwrites the shortcut; throws when it could not. */
  write(path: string, shortcut: WindowsShortcut): void;
  /** The shortcut's arguments and AppUserModelId, or `null` when it cannot be read. */
  read(path: string): { args: string; appUserModelId: string } | null;
}

/** Whether a shortcut's arguments end with this app's link: how the shell knows a `.lnk` it wrote. */
export function shortcutIsOf(id: string, shortcut: { args: string } | null): boolean {
  if (!shortcut) return false;
  const link = standaloneAppLink(id, { window: true });
  const args = shortcut.args.trim();
  return args === link || args.endsWith(` ${link}`);
}

type EntryKind = 'absent' | 'file' | 'link' | 'other';

function entryKind(path: string): EntryKind {
  try {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) return 'link';
    return st.isFile() ? 'file' : 'other';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    throw error;
  }
}

/**
 * Creates `dir` under `root` one folder at a time, each checked before the
 * next is made in it: a link or a file on the way is refused before anything
 * lands through it. `root` itself is taken as the system has it (a person may
 * well keep `~/.local/share` on another disk through a link).
 */
function ensureOwnDir(dir: string, root: string): void {
  const top = resolve(root);
  const rel = relative(top, resolve(dir));
  if (rel.startsWith('..') || isAbsolute(rel)) throw new AppInstallError('unsafe_path', `${dir} is not under ${root}`);
  mkdirSync(top, { recursive: true, mode: 0o755 });
  let at = top;
  for (const part of rel.split(sep).filter(Boolean)) {
    at = join(at, part);
    const kind = folderKind(at);
    if (kind === 'absent') mkdirSync(at, { mode: 0o755 });
    else if (kind !== 'folder') throw new AppInstallError('unsafe_path', `${at} is not a real folder`);
  }
}

function folderKind(path: string): 'absent' | 'folder' | 'other' {
  try {
    const st = lstatSync(path);
    return st.isDirectory() && !st.isSymbolicLink() ? 'folder' : 'other';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
    throw error;
  }
}

/** Writes through a new file renamed over the target: never through a link, never half a file. */
function writeAtomic(target: string, data: Buffer | string, mode: number): void {
  const kind = entryKind(target);
  if (kind === 'link' || kind === 'other') throw new AppInstallError('unsafe_path', `${target} is not a plain file`);
  const temporary = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
  // O_EXCL refuses a name that exists, a link included; O_NOFOLLOW does not exist on Windows.
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), mode);
  try {
    writeFileSync(fd, data);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Reads a plain file of at most `max` bytes, or `null`. */
function readSmall(path: string, max: number): Buffer | null {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > max) return null;
    return readFileSync(path);
  } catch {
    return null;
  }
}

/** A record of the launchers each app got on this system. */
interface RecordEntry {
  name: string;
  files: string[];
  desktopShortcut: boolean;
}

const RECORD_VERSION = 1;

/** What an install did. */
export interface InstallResult {
  id: string;
  files: string[];
  iconSource: IconSource;
}

/** What an uninstall did: `kept` lists files that stand where a launcher was but are not this app's. */
export interface UninstallResult {
  id: string;
  removed: string[];
  kept: string[];
}

export interface AppInstallerDeps {
  dirs: LauncherDirs;
  command: LaunchCommand;
  rasterize: Rasterize;
  /** Windows only. */
  shortcuts?: ShortcutOps;
  /** Linux only: refreshes the menu's and the icon theme's caches; failures are the caller's to swallow. */
  refreshCaches?: (input: { applications: string; iconTheme: string; iconCache: boolean }) => Promise<void>;
}

export interface AppLauncherInput {
  id: string;
  name: string;
  logo: string | null;
}

/** Installs, repairs and removes the launchers of standalone apps; one operation at a time. */
export class AppLauncherInstaller {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly allowed: ReadonlySet<string>;

  constructor(private readonly deps: AppInstallerDeps) {
    this.allowed = writableDirs(deps.dirs);
  }

  /** Writes (or rewrites) the launchers of `app`. `desktopShortcut` unset keeps the previous choice. */
  install(app: AppLauncherInput, opts: { desktopShortcut?: boolean } = {}): Promise<InstallResult> {
    return this.serial(() => this.installNow(app, opts));
  }

  /** Removes the launchers of `id`. `name` finds a Windows shortcut the record lost. */
  uninstall(app: { id: string; name?: string }): Promise<UninstallResult> {
    return this.serial(() => this.uninstallNow(app));
  }

  /**
   * Rewrites the launchers a person deleted by hand, or whose name changed,
   * for the apps of `apps` this system installed. An app this system never
   * installed gets nothing: a launcher is a choice made on each machine.
   */
  repair(apps: readonly AppLauncherInput[]): Promise<{ repaired: string[]; failed: { id: string; error: string }[] }> {
    return this.serial(async () => {
      const record = this.readRecord();
      const repaired: string[] = [];
      const failed: { id: string; error: string }[] = [];
      for (const app of apps) {
        const entry = record.get(app.id);
        if (!entry) continue;
        const missing = entry.files.some((file) => entryKind(file) === 'absent');
        if (!missing && entry.name === app.name.normalize('NFC')) continue;
        try {
          await this.installNow(app, {});
          repaired.push(app.id);
        } catch (error) {
          failed.push({ id: app.id, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return { repaired, failed };
    });
  }

  /** The ids of the apps this system has launchers for. */
  installed(): string[] {
    return [...this.readRecord().keys()];
  }

  /** Whether `id` has launchers here, and whether one of them disappeared since (a "Repair" to offer). */
  status(id: string): { installed: boolean; missing: boolean; desktopShortcut: boolean } {
    const entry = isStandaloneAppId(id) ? this.readRecord().get(id) : undefined;
    if (!entry) return { installed: false, missing: false, desktopShortcut: false };
    return { installed: true, missing: entry.files.some((file) => entryKind(file) === 'absent'), desktopShortcut: entry.desktopShortcut };
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async installNow(app: AppLauncherInput, opts: { desktopShortcut?: boolean }): Promise<InstallResult> {
    if (!isStandaloneAppId(app.id)) throw new AppInstallError('invalid_app', 'invalid standalone app id');
    const name = app.name.normalize('NFC');
    const problem = standaloneAppNameProblem(name);
    if (problem) throw new AppInstallError('invalid_app', problem);
    const record = this.readRecord();
    const previous = record.get(app.id);
    const { dirs } = this.deps;
    let files: string[];
    let iconSource: IconSource;
    let desktopShortcut = false;
    if (dirs.platform === 'linux') {
      ({ files, iconSource } = await this.installLinux(app.id, name, app.logo));
    } else {
      desktopShortcut = opts.desktopShortcut ?? previous?.desktopShortcut ?? false;
      ({ files, iconSource } = await this.installWindows(app.id, name, app.logo, desktopShortcut, previous?.files ?? []));
    }
    // A rename moves the shortcut: the old one goes, if it is still this app's. On Windows a
    // name that only changed case is the very file just written: it stays.
    for (const file of previous?.files ?? []) {
      if (!files.some((kept) => samePath(dirs.platform, kept, file))) this.removeOwned(app.id, file);
    }
    record.set(app.id, { name, files, desktopShortcut });
    this.writeRecord(record);
    if (dirs.platform === 'linux') await this.refresh();
    return { id: app.id, files, iconSource };
  }

  private async installLinux(id: string, name: string, logo: string | null): Promise<{ files: string[]; iconSource: IconSource }> {
    const { applications, iconTheme } = this.deps.dirs;
    if (!applications || !iconTheme) throw new AppInstallError('unsafe_path', 'no Linux launcher folder');
    const iconName = `${linuxWmClass(id)}.png`;
    const icons = LINUX_ICON_SIZES.map((size) => ({ size, path: targetIn(this.allowed, linuxIconDir(iconTheme, size), iconName) }));
    const entry = targetIn(this.allowed, applications, `${linuxWmClass(id)}.desktop`);
    // Every target is checked before anything is written: a conflict leaves the system as it was.
    for (const path of [...icons.map((icon) => icon.path), entry]) this.assertReplaceable(id, path);
    for (const { path } of icons) ensureOwnDir(dirname(path), iconTheme);
    // The person's own XDG folder, taken as the system has it (dotfile managers often link it);
    // only the folders the shell makes inside its own trees must be real ones.
    mkdirSync(applications, { recursive: true, mode: 0o755 });
    const { set, source } = await buildIconSet({ id, name, logo }, this.deps.rasterize, LINUX_ICON_SIZES);
    for (const { size, path } of icons) writeAtomic(path, withPngText(set.get(size) as Buffer, PNG_APP_ID_KEY, id), 0o644);
    writeAtomic(entry, desktopEntryText({ id, name, command: this.deps.command }), 0o644);
    return { files: [...icons.map((icon) => icon.path), entry], iconSource: source };
  }

  private async installWindows(
    id: string, name: string, logo: string | null, onDesktop: boolean, previous: readonly string[],
  ): Promise<{ files: string[]; iconSource: IconSource }> {
    const { startMenu, desktop, iconStore } = this.deps.dirs;
    const shortcuts = this.deps.shortcuts;
    if (!startMenu || !shortcuts) throw new AppInstallError('unsafe_path', 'no Start menu folder');
    const ico = targetIn(this.allowed, iconStore, `${id}.ico`);
    const links = [targetIn(this.allowed, startMenu, `${name}.lnk`)];
    if (onDesktop && desktop) links.push(targetIn(this.allowed, desktop, `${name}.lnk`));
    for (const path of [ico, ...links]) this.assertReplaceable(id, path);
    ensureOwnDir(iconStore, dirname(this.deps.dirs.record));
    ensureOwnDir(startMenu, dirname(startMenu));
    const { set, source } = await buildIconSet({ id, name, logo }, this.deps.rasterize, ICO_SIZES);
    writeAtomic(ico, encodeIco(set), 0o644);
    const shortcut: WindowsShortcut = {
      target: this.deps.command.file,
      args: windowsArgs([...this.deps.command.args, standaloneAppLink(id, { window: true })]),
      appUserModelId: windowsAppUserModelId(id),
      icon: ico,
      iconIndex: 0,
      description: name,
      cwd: dirname(this.deps.command.file),
    };
    for (const link of links) {
      // NTFS keeps a file's own case when it is overwritten: a name that only changed case is
      // renamed first, or the menu would keep showing the old one.
      const old = previous.find((file) => file !== link && samePath('win32', file, link));
      if (old && entryKind(old) === 'file' && this.owns(id, old)) renameSync(old, link);
      if (entryKind(link) === 'link') throw new AppInstallError('unsafe_path', `${link} is a symbolic link`);
      shortcuts.write(link, shortcut);
    }
    return { files: [ico, ...links], iconSource: source };
  }

  private async uninstallNow(app: { id: string; name?: string }): Promise<UninstallResult> {
    if (!isStandaloneAppId(app.id)) throw new AppInstallError('invalid_app', 'invalid standalone app id');
    const record = this.readRecord();
    const candidates = new Set(record.get(app.id)?.files ?? []);
    for (const path of this.canonicalFiles(app.id, app.name)) candidates.add(path);
    const removed: string[] = [];
    const kept: string[] = [];
    for (const path of candidates) {
      const outcome = this.removeOwned(app.id, path);
      if (outcome === 'removed') removed.push(path);
      if (outcome === 'kept') kept.push(path);
    }
    if (record.delete(app.id)) this.writeRecord(record);
    const { startMenu } = this.deps.dirs;
    if (startMenu && entryKind(startMenu) !== 'link') {
      // The folder goes with its last shortcut; a folder holding anything else stays.
      try { rmdirSync(startMenu); } catch { /* not empty, or already gone */ }
    }
    if (this.deps.dirs.platform === 'linux' && removed.length > 0) await this.refresh();
    return { id: app.id, removed, kept };
  }

  /** The files an app's launchers have whatever the record says: found again when the record is lost. */
  private canonicalFiles(id: string, name: string | undefined): string[] {
    const { dirs } = this.deps;
    const out: string[] = [];
    if (dirs.platform === 'linux' && dirs.applications && dirs.iconTheme) {
      const iconTheme = dirs.iconTheme;
      out.push(...LINUX_ICON_SIZES.map((size) => targetIn(this.allowed, linuxIconDir(iconTheme, size), `${linuxWmClass(id)}.png`)));
      out.push(targetIn(this.allowed, dirs.applications, `${linuxWmClass(id)}.desktop`));
    }
    if (dirs.platform === 'win32') {
      out.push(targetIn(this.allowed, dirs.iconStore, `${id}.ico`));
      const valid = name !== undefined && standaloneAppNameProblem(name.normalize('NFC')) === null;
      if (valid && dirs.startMenu) out.push(targetIn(this.allowed, dirs.startMenu, `${name.normalize('NFC')}.lnk`));
      if (valid && dirs.desktop) out.push(targetIn(this.allowed, dirs.desktop, `${name.normalize('NFC')}.lnk`));
    }
    return out;
  }

  /** Throws unless `path` is free or holds this app's own launcher file. */
  private assertReplaceable(id: string, path: string): void {
    const kind = entryKind(path);
    if (kind === 'absent') return;
    if (kind !== 'file') throw new AppInstallError('unsafe_path', `${path} is not a plain file`);
    if (!this.owns(id, path)) throw new AppInstallError('launcher_conflict', `${path} exists and is not this app's launcher`);
  }

  /** Whether the file at `path` (a plain file) carries `id`, by what its kind can carry. */
  private owns(id: string, path: string): boolean {
    const name = basename(path);
    if (name.endsWith('.desktop')) {
      const bytes = readSmall(path, 64 * 1024);
      return bytes !== null && desktopEntryAppId(bytes.toString('utf8')) === id;
    }
    if (name.endsWith('.png')) {
      const bytes = readSmall(path, 4 * 1024 * 1024);
      return bytes !== null && pngTextValue(bytes, PNG_APP_ID_KEY) === id;
    }
    if (name.endsWith('.lnk')) return shortcutIsOf(id, this.deps.shortcuts?.read(path) ?? null);
    // An `.ico` lives in the shell's own folder, named after the id: nothing else writes there.
    if (name.endsWith('.ico')) return name === `${id}.ico` && dirname(resolve(path)) === resolve(this.deps.dirs.iconStore);
    return false;
  }

  private removeOwned(id: string, path: string): 'removed' | 'absent' | 'kept' {
    const folder = dirname(resolve(path));
    if (!this.allowed.has(folder)) return 'kept';
    const kind = entryKind(path);
    if (kind === 'absent') return 'absent';
    if (kind !== 'file' || !this.owns(id, path)) return 'kept';
    try {
      unlinkSync(path);
      return 'removed';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent';
      throw error;
    }
  }

  private async refresh(): Promise<void> {
    const { applications, iconTheme } = this.deps.dirs;
    if (!this.deps.refreshCaches || !applications || !iconTheme) return;
    // A user icon cache is refreshed only when one exists: creating one would hide the icons
    // other programs add later without refreshing it.
    const iconCache = existsSync(join(iconTheme, 'icon-theme.cache'));
    try { await this.deps.refreshCaches({ applications, iconTheme, iconCache }); } catch { /* a stale menu cache is not a failed install */ }
  }

  /** The record, keeping only entries whose files all lie in the launcher folders. */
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
      const { name, files, desktopShortcut } = value as Record<string, unknown>;
      if (typeof name !== 'string' || !Array.isArray(files) || typeof desktopShortcut !== 'boolean') continue;
      // A record edited by hand names no file outside the launcher folders.
      const safe = files.filter((file): file is string => typeof file === 'string' && isAbsolute(file)
        && this.allowed.has(dirname(resolve(file))) && basename(file) !== '..');
      if (safe.length !== files.length) continue;
      out.set(id, { name, files: safe, desktopShortcut });
    }
    return out;
  }

  private writeRecord(record: Map<string, RecordEntry>): void {
    // A fixed path of the shell's own data folder, never one built from an app's id or name.
    const path = this.deps.dirs.record;
    mkdirSync(dirname(path), { recursive: true });
    const apps = Object.fromEntries([...record].sort(([a], [b]) => a.localeCompare(b)));
    writeAtomic(path, `${JSON.stringify({ version: RECORD_VERSION, apps }, null, 2)}\n`, 0o600);
  }
}
