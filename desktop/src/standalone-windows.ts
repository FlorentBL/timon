/**
 * The windows of standalone apps (docs/PLUGINS.md, "Standalone apps"): one
 * window per app, showing `/standalone/<id>` on the interface's origin, with
 * its own identity on the system (a taskbar button of its own on Windows, the
 * app's launcher in a Linux dock), its badge, its notifications and,
 * optionally, its tray icon.
 *
 * The rules live in `standalone-policy.ts`; this module applies them with
 * Electron. The windows share Timon's session (the person is signed in once)
 * and its interface size, but not its bridges: their preload
 * (`standalone-preload.cts`) exposes only what an app's page uses.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, screen, session, Tray,
  type BrowserWindowConstructorOptions, type ContextMenuParams, type IpcMainInvokeEvent, type MenuItemConstructorOptions,
  type NativeImage, type Session, type WebContents,
} from 'electron';
import { buildIconSet, svgDataUrl, type Rasterize } from './app-icons.js';
import { isStandaloneAppId, linuxWmClass, standaloneAppLink, standaloneWindowRoute, windowsAppUserModelId } from './app-install-format.js';
import type { LaunchCommand } from './app-install.js';
import { shellText } from './shell-i18n.js';
import type { StartupView } from './startup-view.js';
import {
  MAIL_HANDLER_FILE, STANDALONE_APP_CHANNELS, STANDALONE_APPS_API, badgeLabel, countBadgeSvg, effectivePermissions, needsAnswer,
  parseBadgeRequest, parseMailHandler, parseMailHandlerRequest, parseNotifyRequest, parseStandaloneBounds, parseStandaloneGrants,
  readStandaloneAppInfo, rememberStandaloneBounds, serializeMailHandler, serializeStandaloneBounds, serializeStandaloneGrants,
  standaloneNavigation, standalonePlacement, standaloneWebPermission, standaloneWindowTitle, standaloneWindowUrl, unityLauncherEntryArgs, windowsAppDetails, withLinuxIdentity, type GrantAnswer, type LinuxIdentity,
  type StandaloneAppInfo, type StandaloneBounds, type StandalonePermission,
} from './standalone-policy.js';
import { parseWindowSchemeReport, type Scheme } from './appearance.js';
import {
  parseUiZoomSetRequest, parseUiZoomStepRequest, UI_ZOOM_CHANNELS, UI_ZOOM_STEPS, type UiZoomDirection, type UiZoomFactor,
} from './ui-zoom.js';
import {
  framelessWindowOptions, parseWindowFrameAction, runWindowFrameAction, WINDOW_FRAME_CHANNELS, windowFrameState, type WindowFrameState,
} from './window-frame.js';
import { LOCAL_MACHINE_ID, MACHINE_HEADER, type PinnedWindow } from './window-machine.js';
import { parseOpenWindowRequest } from './window-open.js';
import { isWindowOrigin } from './window-permissions.js';

const BOUNDS_FILE = 'standalone-windows.json';
const GRANTS_FILE = 'standalone-grants.json';
/** What a window keeps of an app in its data directory: where it was, what the person answered. */
export const STANDALONE_WINDOW_FILES = [BOUNDS_FILE, GRANTS_FILE] as const;
/** How long what the shell read of an app serves a bridge call before it is read again. */
const INFO_MAX_AGE_MS = 30_000;
/** How long a window waits for the app's name and size before it opens without them. */
const OPEN_INFO_BUDGET_MS = 3_000;
/** Notifications kept referenced until clicked or closed: a collected one loses its click. */
const NOTIFICATIONS_KEPT = 20;

export interface StandaloneWindowsDeps {
  /** The data directory: where the windows' places and the person's answers are kept. */
  home: string;
  /**
   * Where the email app is recorded, when not in `home`: a Linux app's process
   * shares Timon's record, since Timon receives the system's email links.
   * Read again at each use: another process may have changed it.
   */
  mailHome?: string;
  /** `standalone-preload.cjs`. */
  preload: string;
  frameless: boolean;
  /** The interface's origin; '' until the shell knows it. */
  origin(): string;
  daemonUp(): boolean;
  zoom(): number;
  /** Sets the interface size of every window, Timon's and the apps'; the size applied. */
  setZoom(factor: UiZoomFactor): number;
  stepZoom(direction: UiZoomDirection): number;
  /** The colour behind the page before it paints: this computer's mode, or the one the page reports. */
  background(scheme?: Scheme): string;
  /** The waiting page of a window, the same as Timon's own windows show. */
  startup(contents: WebContents, url: string): StartupView;
  /** What a pinned taskbar button relaunches: Timon's executable, followed by the app's link. */
  launchCommand: LaunchCommand;
  /** Windows: the app's `.ico` its launcher wrote, when there is one. */
  windowsIcon(id: string): string | null;
  rasterize: Rasterize;
  /** A page of the interface, a path checked by the caller: it opens in a Timon window. `false` when none may open now. */
  openInTimon(route: string): boolean;
  openExternal(url: string): void;
  locale(): string;
  contextMenu(params: ContextMenuParams, contents: WebContents): MenuItemConstructorOptions[];
  /** A key the shell handles (zoom, reload): `true` once handled. */
  onKey(input: Electron.Input, contents: WebContents): boolean;
  /** Ctrl+wheel. */
  onWheelZoom(direction: 'in' | 'out'): void;
  /** The page holds unsaved changes: `true` when the person chooses to leave. */
  confirmLeave(window: BrowserWindow): boolean;
  log(line: string): void;
  /** The last app window closed. */
  allClosed(): void;
  /**
   * `mailto:` links of this system: `claim` makes this shell their handler,
   * `release` gives them back, `held` says whether the system still sends
   * them here (the person may have picked another email app since).
   */
  mailto: { claim(): boolean; release(): boolean; held(): boolean };
}

interface Entry {
  readonly id: string;
  readonly window: BrowserWindow;
  readonly contents: WebContents;
  readonly startup: StartupView;
  info: StandaloneAppInfo | null;
  infoAt: number;
  reading: Promise<StandaloneAppInfo | null> | null;
  badge: number;
  tray: Tray | null;
  icon: { key: string; image: NativeImage; small: NativeImage } | null;
  saveTimer: NodeJS.Timeout | null;
}

/** An IPC call from the main frame of an app's window, on the interface's origin. */
export interface StandaloneCaller {
  readonly id: string;
  readonly window: BrowserWindow;
  readonly contents: WebContents;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

function writeAtomic(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  renameSync(temporary, path);
}

/** Electron's name and `CHROME_DESKTOP`, read when a window is made (`withLinuxIdentity`). */
export const linuxIdentity = {
  get: (): LinuxIdentity => ({ name: app.getName(), desktop: process.env.CHROME_DESKTOP }),
  set: (value: LinuxIdentity): void => {
    app.setName(value.name);
    if (value.desktop === undefined) delete process.env.CHROME_DESKTOP;
    else process.env.CHROME_DESKTOP = value.desktop;
  },
};

export class StandaloneWindows {
  private readonly entries = new Map<string, Entry>();
  private readonly opening = new Map<string, Promise<void>>();
  private readonly asking = new Map<string, Promise<void>>();
  private readonly notifications = new Set<Notification>();
  private readonly overlays = new Map<string, Promise<NativeImage | null>>();
  private readonly grants: Map<string, Partial<Record<StandalonePermission, GrantAnswer>>>;
  private bounds: Map<string, StandaloneBounds>;
  private gdbusMissing = false;

  constructor(private readonly deps: StandaloneWindowsDeps) {
    this.grants = parseStandaloneGrants(readJson(join(deps.home, GRANTS_FILE)));
    this.bounds = parseStandaloneBounds(readJson(join(deps.home, BOUNDS_FILE)));
  }

  private get mailDir(): string { return this.deps.mailHome ?? this.deps.home; }

  /** The app the person made their email app, or `null`. */
  private get mailHandler(): string | null {
    return parseMailHandler(readJson(join(this.mailDir, MAIL_HANDLER_FILE)));
  }

  /** The app `mailto:` links open in, or `null` when the person made none their email app. */
  mailApp(): string | null {
    return this.mailHandler;
  }

  /** The name of app `id` as last read, or `null` before it was. */
  appName(id: string): string | null {
    return this.entries.get(id)?.info?.name ?? null;
  }

  /** How many app windows are open, or about to. */
  get size(): number { return this.entries.size + this.opening.size; }

  /**
   * Brings app `id`'s window to the front, or opens it. One window per app:
   * a second click on its launcher focuses the one already open.
   */
  open(id: string, opts: { mailto?: string } = {}): Promise<void> {
    if (!isStandaloneAppId(id)) return Promise.reject(new Error('invalid standalone app id'));
    const existing = this.entries.get(id);
    if (existing && !existing.window.isDestroyed()) {
      if (existing.window.isMinimized()) existing.window.restore();
      existing.window.show();
      existing.window.focus();
      // The page reads the link once, when it loads: an open window loads it again (a draft in progress asks first).
      if (opts.mailto !== undefined) void existing.contents.loadURL(standaloneWindowUrl(this.deps.origin(), id, opts.mailto));
      return Promise.resolve();
    }
    const pending = this.opening.get(id);
    if (pending) return opts.mailto === undefined ? pending : pending.then(() => this.open(id, opts));
    const run = this.openNew(id, opts.mailto).finally(() => this.opening.delete(id));
    this.opening.set(id, run);
    return run;
  }

  private async openNew(id: string, mailto: string | undefined): Promise<void> {
    const origin = this.deps.origin();
    if (!origin) throw new Error('the interface is not known yet');
    // The name, the minimum size and the identity are known before the window shows, when Timon answers in time.
    let info: StandaloneAppInfo | null = null;
    if (this.deps.daemonUp()) {
      info = await Promise.race([
        this.readInfo(id, session.defaultSession).catch(() => null),
        new Promise<null>((done) => { setTimeout(() => done(null), OPEN_INFO_BUDGET_MS); }),
      ]);
    }
    if (this.entries.has(id)) return;
    const entry = this.create(id, origin, info, mailto);
    this.deps.log(`[standalone] window of ${id} opened (${info ? 'known' : 'not read yet'}); ${this.entries.size} open`);
    if (info) await this.applyInfo(entry, info);
    else void this.refresh(entry);
  }

  private create(id: string, origin: string, info: StandaloneAppInfo | null, mailto: string | undefined): Entry {
    const place = standalonePlacement(this.bounds.get(id) ?? null, screen.getAllDisplays().map((display) => display.workArea), info?.minSize ?? null);
    const options: BrowserWindowConstructorOptions = {
      width: place.width,
      height: place.height,
      ...(place.x !== undefined && place.y !== undefined ? { x: place.x, y: place.y } : {}),
      minWidth: info?.minSize?.width ?? 200,
      minHeight: info?.minSize?.height ?? 150,
      title: info?.name ?? 'Timon',
      backgroundColor: this.deps.background(),
      autoHideMenuBar: true,
      // Shown once its identity is set: Windows makes the taskbar button when the window first shows.
      show: false,
      ...framelessWindowOptions(process.platform, this.deps.frameless),
      webPreferences: {
        preload: this.deps.preload,
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        zoomFactor: this.deps.zoom(),
      },
    };
    const make = (): BrowserWindow => new BrowserWindow(options);
    // Linux docks group a window under the `.desktop` file its class names: the app's own launcher.
    const w = process.platform === 'linux'
      ? withLinuxIdentity({ name: linuxWmClass(id), desktop: `${linuxWmClass(id)}.desktop` }, linuxIdentity, make)
      : make();
    const contents = w.webContents;
    const url = standaloneWindowUrl(origin, id, mailto);
    const entry: Entry = {
      id, window: w, contents, startup: this.deps.startup(contents, url),
      info: null, infoAt: 0, reading: null, badge: 0, tray: null, icon: null, saveTimer: null,
    };
    this.entries.set(id, entry);
    if (process.platform === 'win32') this.applyWindowsIdentity(entry, info);
    this.wire(entry, origin);
    if (place.maximized) w.maximize();
    w.show();
    w.focus();
    if (this.deps.daemonUp()) void entry.startup.begin();
    else entry.startup.start();
    return entry;
  }

  private wire(entry: Entry, origin: string): void {
    const { window: w, contents, id } = entry;
    const zoom = (): void => { contents.setZoomFactor(this.deps.zoom()); };
    contents.setZoomFactor(this.deps.zoom());
    contents.on('did-navigate', zoom);
    contents.on('dom-ready', zoom);
    contents.on('did-finish-load', zoom);
    contents.on('zoom-changed', (_event, direction) => this.deps.onWheelZoom(direction === 'in' ? 'in' : 'out'));
    contents.on('before-input-event', (event, input) => { if (this.deps.onKey(input, contents)) event.preventDefault(); });
    contents.on('context-menu', (_event, params) => {
      const items = this.deps.contextMenu(params, contents);
      if (items.length > 0) Menu.buildFromTemplate(items).popup({ window: w });
    });
    contents.on('will-prevent-unload', (event) => { if (this.deps.confirmLeave(w)) event.preventDefault(); });
    // Never an address from the page: a page of the interface opens in Timon, another site in the browser.
    const follow = (target: string): boolean => {
      const decision = standaloneNavigation(target, origin, id);
      if (decision.kind === 'timon') this.deps.openInTimon(decision.route);
      else if (decision.kind === 'external') this.deps.openExternal(decision.url);
      return decision.kind === 'allow';
    };
    contents.setWindowOpenHandler(({ url }) => {
      if (standaloneNavigation(url, origin, id).kind !== 'allow') follow(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, target) => { if (!follow(target)) event.preventDefault(); });
    contents.on('will-redirect', (event, target) => { if (!follow(target)) event.preventDefault(); });
    // A page of Timon reached without a load (`history.pushState`): Timon shows it, the app stays on its page.
    contents.on('did-navigate-in-page', (_event, target, isMainFrame) => {
      if (!isMainFrame || follow(target)) return;
      if (contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
      else void contents.loadURL(new URL(standaloneWindowRoute(id), origin).href);
    });
    contents.on('did-fail-load', (_event, _code, _desc, _url, isMainFrame) => { if (isMainFrame) void entry.startup.retry(); });
    // Back on the app after signing in: what the person may use is read again.
    contents.on('did-navigate', (_event, target) => {
      if (standaloneNavigation(target, origin, id).kind === 'allow' && new URL(target).pathname !== '/login') void this.refresh(entry);
    });
    w.on('page-title-updated', (event, title) => {
      event.preventDefault();
      w.setTitle(standaloneWindowTitle(title, entry.info?.name ?? 'Timon'));
    });
    const frameChanged = (): void => { if (!contents.isDestroyed()) contents.send(WINDOW_FRAME_CHANNELS.changed, this.frameState(entry)); };
    w.on('maximize', frameChanged);
    w.on('unmaximize', frameChanged);
    w.on('enter-full-screen', frameChanged);
    w.on('leave-full-screen', frameChanged);
    w.on('restore', frameChanged);
    const schedule = (): void => {
      if (entry.saveTimer) clearTimeout(entry.saveTimer);
      entry.saveTimer = setTimeout(() => this.savePlace(entry), 500);
    };
    w.on('resize', schedule);
    w.on('move', schedule);
    w.on('close', () => this.savePlace(entry));
    w.on('closed', () => {
      if (entry.saveTimer) clearTimeout(entry.saveTimer);
      entry.tray?.destroy();
      entry.tray = null;
      if (this.entries.get(id) === entry) this.entries.delete(id);
      // The app's launcher keeps no count once its window is gone.
      if (entry.badge > 0) void this.showBadge(entry, 0);
      this.deps.log(`[standalone] window of ${id} closed; ${this.entries.size} open`);
      if (this.entries.size === 0) this.deps.allClosed();
    });
  }

  private savePlace(entry: Entry): void {
    if (entry.saveTimer) { clearTimeout(entry.saveTimer); entry.saveTimer = null; }
    const w = entry.window;
    if (w.isDestroyed() || w.isMinimized() || w.isFullScreen()) return;
    this.bounds = rememberStandaloneBounds(this.bounds, entry.id, { bounds: w.getNormalBounds(), maximized: w.isMaximized() });
    try {
      mkdirSync(this.deps.home, { recursive: true });
      writeAtomic(join(this.deps.home, BOUNDS_FILE), serializeStandaloneBounds(this.bounds));
    } catch (error) {
      // Losing a window's place must never take the app down.
      this.deps.log(`[standalone] the window places could not be saved (${(error as Error).message})`);
    }
  }

  /** What the shell reads of an app, with the person's session: their own apps only. */
  private async readInfo(id: string, session: Session): Promise<StandaloneAppInfo | null> {
    const origin = this.deps.origin();
    if (!origin) return null;
    const res = await session.fetch(new URL(STANDALONE_APPS_API, origin).href, {
      cache: 'no-store',
      // This computer's apps, whatever machine Timon's windows drive.
      headers: { [MACHINE_HEADER]: LOCAL_MACHINE_ID, accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    return readStandaloneAppInfo(await res.json().catch(() => null), id);
  }

  /** App `id` as `session` reads it (that person's own apps only), or `null`. */
  appInfo(id: string, session: Session): Promise<StandaloneAppInfo | null> {
    return this.readInfo(id, session).catch(() => null);
  }

  /** Whether app `id` has its window open, or about to. */
  isOpen(id: string): boolean {
    return this.entries.has(id) || this.opening.has(id);
  }

  /** Reads an open window's app again: its name or logo just changed. */
  reread(id: string): void {
    const entry = this.entries.get(id);
    if (entry && !entry.window.isDestroyed()) void this.refresh(entry);
  }

  /** The app as the person's session says it is now, read again past `maxAgeMs`. */
  private info(entry: Entry, maxAgeMs: number): Promise<StandaloneAppInfo | null> {
    if (entry.info && Date.now() - entry.infoAt < maxAgeMs) return Promise.resolve(entry.info);
    return this.refresh(entry);
  }

  private refresh(entry: Entry): Promise<StandaloneAppInfo | null> {
    entry.reading ??= this.readInfo(entry.id, entry.contents.session)
      .then(async (info) => {
        if (info && !entry.window.isDestroyed()) await this.applyInfo(entry, info);
        return info ?? entry.info;
      }, (error: unknown) => {
        this.deps.log(`[standalone] ${entry.id}: the app could not be read (${(error as Error).message})`);
        return entry.info;
      })
      .finally(() => { entry.reading = null; });
    return entry.reading;
  }

  private async applyInfo(entry: Entry, info: StandaloneAppInfo): Promise<void> {
    entry.info = info;
    entry.infoAt = Date.now();
    const w = entry.window;
    if (w.isDestroyed()) return;
    if (info.minSize) w.setMinimumSize(info.minSize.width, info.minSize.height);
    if (process.platform === 'win32') this.applyWindowsIdentity(entry, info);
    await this.applyIcon(entry, info);
    this.syncTray(entry);
  }

  /** Windows: a taskbar button of the app's own, and what pinning it relaunches. */
  private applyWindowsIdentity(entry: Entry, info: StandaloneAppInfo | null): void {
    if (entry.window.isDestroyed()) return;
    entry.window.setAppDetails(windowsAppDetails({
      appUserModelId: windowsAppUserModelId(entry.id),
      name: info?.name ?? 'Timon',
      link: standaloneAppLink(entry.id, { window: true }),
      icon: this.deps.windowsIcon(entry.id),
      command: this.deps.launchCommand,
    }));
  }

  /** The app's logo on its window (title bar, taskbar, window switcher), its notifications and its tray icon. */
  private async applyIcon(entry: Entry, info: StandaloneAppInfo): Promise<void> {
    const key = `${info.updatedAt}|${info.name}|${info.logo?.length ?? 0}`;
    if (entry.icon?.key === key) return;
    try {
      const { set } = await buildIconSet({ id: info.id, name: info.name, logo: info.logo }, this.deps.rasterize, [32, 256]);
      const large = set.get(256);
      const small = set.get(32);
      if (!large || !small || entry.window.isDestroyed()) return;
      entry.icon = { key, image: nativeImage.createFromBuffer(large), small: nativeImage.createFromBuffer(small) };
      if (process.platform !== 'darwin') entry.window.setIcon(entry.icon.image);
      if (entry.tray) entry.tray.setImage(this.trayImage(entry));
    } catch (error) {
      this.deps.log(`[standalone] ${info.id}: no icon for the window (${(error as Error).message})`);
    }
  }

  private trayImage(entry: Entry): NativeImage {
    const image = entry.icon?.small ?? nativeImage.createEmpty();
    return image.isEmpty() ? image : image.resize({ width: process.platform === 'linux' ? 24 : 16 });
  }

  /** The app's tray icon, while its window is open and its manifest asks for one. */
  private syncTray(entry: Entry): void {
    const info = entry.info;
    if (!info?.available || entry.window.isDestroyed() || !effectivePermissions(info.declared, this.grants.get(entry.id)).has('tray')) {
      entry.tray?.destroy();
      entry.tray = null;
      return;
    }
    if (!entry.tray) {
      try {
        entry.tray = new Tray(this.trayImage(entry));
      } catch (error) {
        this.deps.log(`[standalone] ${entry.id}: no tray icon (${(error as Error).message})`);
        return;
      }
      entry.tray.on('click', () => { void this.open(entry.id); });
    }
    const t = shellText(this.deps.locale());
    entry.tray.setToolTip(info.name);
    entry.tray.setContextMenu(Menu.buildFromTemplate([
      { label: t('standalone.trayOpen', { name: info.name }), click: () => { void this.open(entry.id); } },
      { label: t('standalone.trayClose', { name: info.name }), click: () => { if (!entry.window.isDestroyed()) entry.window.close(); } },
    ]));
  }

  /** The waiting windows load their app once Timon answers; one that gave up tries again. */
  resume(): void {
    for (const entry of this.entries.values()) {
      if (entry.startup.needsUi() && (this.deps.daemonUp() || entry.startup.state === 'failed')) void entry.startup.begin();
    }
  }

  /** An app's page in Timon's own window (a link without `?window=1`): its path, `null` when it is not offered now. */
  async pagePath(id: string): Promise<string | null> {
    const info = await this.readInfo(id, session.defaultSession).catch(() => null);
    return info?.pagePath ?? null;
  }

  /** Timon will not come up: the waiting windows say so. */
  fail(): void {
    for (const entry of this.entries.values()) entry.startup.fail();
  }

  applyZoom(factor: number): void {
    for (const entry of this.entries.values()) {
      if (entry.contents.isDestroyed()) continue;
      entry.contents.send(UI_ZOOM_CHANNELS.changed, { factor });
      entry.contents.setZoomFactor(factor);
    }
  }

  /** Every request of an app's window names this computer: an app belongs to the daemon it was installed on. */
  pinnedFor(contentsId: number): PinnedWindow | null {
    for (const entry of this.entries.values()) {
      if (entry.contents.id === contentsId) return { origin: this.deps.origin(), machineId: LOCAL_MACHINE_ID };
    }
    return null;
  }

  /** Whether `contents` is an app window's page: Timon's own IPC gates then let it through only where this module says. */
  owns(contents: WebContents | null): boolean {
    if (!contents) return false;
    for (const entry of this.entries.values()) if (entry.contents === contents) return true;
    return false;
  }

  /** The app window an IPC call came from, from its main frame on the interface's origin; `null` for anything else. */
  callerOf(event: IpcMainInvokeEvent): StandaloneCaller | null {
    for (const entry of this.entries.values()) {
      if (entry.contents !== event.sender || entry.window.isDestroyed()) continue;
      if (event.senderFrame !== event.sender.mainFrame) return null;
      return isWindowOrigin(event.senderFrame?.url, this.deps.origin()) ? { id: entry.id, window: entry.window, contents: entry.contents } : null;
    }
    return null;
  }

  frameState(caller: { id: string }): WindowFrameState {
    const w = this.entries.get(caller.id)?.window;
    return windowFrameState(process.platform, this.deps.frameless, {
      maximized: !!w && !w.isDestroyed() && w.isMaximized(),
      fullScreen: !!w && !w.isDestroyed() && w.isFullScreen(),
      machineName: null,
      active: true,
    });
  }

  /**
   * A web permission asked by an app window's page, or `null` when `contents`
   * is not one. Only what the app was allowed (`standaloneWebPermission`).
   */
  webPermission(contents: WebContents | null, permission: string, isMainFrame: boolean, origin: string | undefined): boolean | null {
    const entry = [...this.entries.values()].find((candidate) => candidate.contents === contents);
    if (!entry) return null;
    const info = entry.info;
    const allowed = info?.available ? effectivePermissions(info.declared, this.grants.get(entry.id)) : new Set<StandalonePermission>();
    return standaloneWebPermission({ isMainFrame, origin, windowOrigin: this.deps.origin() }, permission, allowed);
  }

  /** The app's launcher was removed from this system: its window closes, what the person answered for it goes. */
  forget(id: string): void {
    const entry = this.entries.get(id);
    if (entry && !entry.window.isDestroyed()) entry.window.close();
    let changed = this.grants.delete(id);
    if (this.bounds.delete(id)) {
      changed = true;
      try { writeAtomic(join(this.deps.home, BOUNDS_FILE), serializeStandaloneBounds(this.bounds)); } catch { /* a stale place is harmless */ }
    }
    if (changed) this.saveGrants();
    // An app removed from this computer no longer receives its email links.
    if (this.mailHandler === id) this.releaseMailto();
  }

  private saveGrants(): void {
    try {
      mkdirSync(this.deps.home, { recursive: true });
      writeAtomic(join(this.deps.home, GRANTS_FILE), serializeStandaloneGrants(this.grants));
    } catch (error) {
      this.deps.log(`[standalone] the answers could not be saved (${(error as Error).message})`);
    }
  }

  /** The app window an IPC call came from, or a refusal: no other window reaches these channels. */
  private requireCaller(event: IpcMainInvokeEvent): StandaloneCaller {
    const caller = this.callerOf(event);
    if (!caller) throw new Error('Only the window of a standalone app uses this channel.');
    return caller;
  }

  /**
   * The channels of an app window's preload: its frame, its colour, the
   * interface size, "Open Timon", and the bridge of `useStandaloneApp()`,
   * answered only for the app window's own page.
   */
  installIpc(): void {
    ipcMain.handle(STANDALONE_APP_CHANNELS.frameGet, (event) => this.frameState(this.requireCaller(event)));
    ipcMain.handle(STANDALONE_APP_CHANNELS.frameAction, (event, input: unknown) => {
      const caller = this.requireCaller(event);
      const action = parseWindowFrameAction(input);
      if (!action) throw new Error('A window is minimized, maximized or closed.');
      runWindowFrameAction(caller.window, action);
      return { done: true };
    });
    // The colour behind the page; which mode a machine paints stays Timon's windows' to record.
    ipcMain.handle(STANDALONE_APP_CHANNELS.scheme, (event, input: unknown) => {
      const caller = this.requireCaller(event);
      const report = parseWindowSchemeReport(input);
      if (!report) throw new Error('A mode is light or dark.');
      caller.window.setBackgroundColor(this.deps.background(report.scheme));
      return { recorded: false };
    });
    ipcMain.handle(STANDALONE_APP_CHANNELS.zoomGet, (event) => {
      this.requireCaller(event);
      return { factor: this.deps.zoom(), steps: [...UI_ZOOM_STEPS] };
    });
    ipcMain.handle(STANDALONE_APP_CHANNELS.zoomSet, (event, input: unknown) => {
      this.requireCaller(event);
      const factor = parseUiZoomSetRequest(input);
      if (factor === null) throw new Error('An interface size is a factor between 0.5 and 3.');
      return { factor: this.deps.setZoom(factor) };
    });
    ipcMain.handle(STANDALONE_APP_CHANNELS.zoomStep, (event, input: unknown) => {
      this.requireCaller(event);
      const direction = parseUiZoomStepRequest(input);
      if (!direction) throw new Error('An interface size steps in, out or back to 100 %.');
      return { factor: this.deps.stepZoom(direction) };
    });
    // "Open Timon": a route of the interface, checked against its own origin, in a Timon window.
    ipcMain.handle(STANDALONE_APP_CHANNELS.openWindow, (event, input: unknown) => {
      this.requireCaller(event);
      const request = parseOpenWindowRequest(input, this.deps.origin());
      if (!request) throw new Error('A window opens on a route of this interface.');
      const url = new URL(request.url);
      return { opened: this.deps.openInTimon(`${url.pathname}${url.search}`) };
    });
    ipcMain.handle(STANDALONE_APP_CHANNELS.badge, async (event, input: unknown) => {
      const entry = this.bridgeCaller(event);
      const count = parseBadgeRequest(input);
      if (count === null) throw new Error('A badge is a count from 0 to 9999.');
      const info = await this.info(entry, INFO_MAX_AGE_MS);
      if (!info?.available || !effectivePermissions(info.declared, this.grants.get(entry.id)).has('badge')) {
        throw new Error('This app did not declare the badge permission.');
      }
      await this.showBadge(entry, count);
      return { shown: true };
    });
    ipcMain.handle(STANDALONE_APP_CHANNELS.notify, async (event, input: unknown) => {
      const entry = this.bridgeCaller(event);
      const notification = parseNotifyRequest(input);
      if (!notification) throw new Error('A notification has a title of one line, and a short body.');
      const info = await this.info(entry, INFO_MAX_AGE_MS);
      if (!info?.available) throw new Error('This app is not available.');
      if (needsAnswer('notifications', info.declared, this.grants.get(entry.id))) await this.askNotifications(entry, info);
      if (!effectivePermissions(info.declared, this.grants.get(entry.id)).has('notifications')) {
        throw new Error('Notifications are not allowed for this app.');
      }
      if (!Notification.isSupported()) throw new Error('This system shows no notifications.');
      this.showNotification(entry, info, notification);
      return { shown: true };
    });
    // The email app of this computer: the page asks, the person answers in the shell's own dialog.
    ipcMain.handle(STANDALONE_APP_CHANNELS.mailHandlerGet, (event) => {
      const entry = this.bridgeCaller(event);
      return { active: this.mailHandler === entry.id && this.deps.mailto.held() };
    });
    ipcMain.handle(STANDALONE_APP_CHANNELS.mailHandlerSet, async (event, input: unknown) => {
      const entry = this.bridgeCaller(event);
      const enabled = parseMailHandlerRequest(input);
      if (enabled === null) throw new Error('The email app is turned on or off: { enabled }.');
      if (!enabled) {
        if (this.mailHandler === entry.id) this.releaseMailto();
        return { active: false };
      }
      const info = await this.info(entry, INFO_MAX_AGE_MS);
      if (!info?.available) throw new Error('This app is not available.');
      if (this.mailHandler === entry.id && this.deps.mailto.held()) return { active: true };
      if (!(await this.askMailto(entry, info.name))) return { active: false };
      if (!this.deps.mailto.claim()) {
        this.deps.log(`[standalone] mailto: links: the system refused ${entry.id}`);
        return { active: false, refused: true };
      }
      this.saveMailHandler(entry.id);
      this.deps.log(`[standalone] mailto: links now open ${entry.id}`);
      return { active: true };
    });
  }

  /** Never without a "yes" in this dialog: a page alone cannot make its app the system's email app. */
  private async askMailto(entry: Entry, name: string): Promise<boolean> {
    const t = shellText(this.deps.locale());
    const { response } = await dialog.showMessageBox(entry.window, {
      type: 'question',
      title: name,
      message: t('standalone.mailAsk', { name }),
      detail: t('standalone.mailAskDetail', { name }),
      buttons: [t('standalone.mailUse', { name }), t('standalone.mailCancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return response === 0;
  }

  private releaseMailto(): void {
    if (this.deps.mailto.held() && !this.deps.mailto.release()) this.deps.log('[standalone] mailto: links: the system kept them');
    this.saveMailHandler(null);
  }

  private saveMailHandler(id: string | null): void {
    const path = join(this.mailDir, MAIL_HANDLER_FILE);
    try {
      if (id) {
        mkdirSync(this.mailDir, { recursive: true });
        writeAtomic(path, serializeMailHandler(id));
      } else rmSync(path, { force: true });
    } catch (error) {
      this.deps.log(`[standalone] the email app could not be saved (${(error as Error).message})`);
    }
  }

  /** The app window behind a bridge call, on its app's page: the app is the window's, never named by the page. */
  private bridgeCaller(event: IpcMainInvokeEvent): Entry {
    const caller = this.callerOf(event);
    const entry = caller ? this.entries.get(caller.id) : undefined;
    const path = (() => { try { return new URL(event.senderFrame?.url ?? '').pathname; } catch { return ''; } })();
    if (!entry || path !== standaloneWindowRoute(entry.id)) throw new Error('Only the window of a standalone app uses this bridge.');
    return entry;
  }

  /** Asked once per app, in its window; the answer is kept until its launcher is removed. */
  private askNotifications(entry: Entry, info: StandaloneAppInfo): Promise<void> {
    const pending = this.asking.get(entry.id);
    if (pending) return pending;
    const t = shellText(this.deps.locale());
    const run = dialog.showMessageBox(entry.window, {
      type: 'question',
      title: info.name,
      message: t('standalone.notifyAsk', { name: info.name }),
      detail: t('standalone.notifyAskDetail'),
      buttons: [t('standalone.allow'), t('standalone.deny')],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    }).then(({ response }) => {
      this.grants.set(entry.id, { ...this.grants.get(entry.id), notifications: response === 0 ? 'granted' : 'denied' });
      this.saveGrants();
      this.syncTray(entry);
    }).finally(() => this.asking.delete(entry.id));
    this.asking.set(entry.id, run);
    return run;
  }

  private showNotification(entry: Entry, info: StandaloneAppInfo, notification: { title: string; body?: string }): void {
    const shown = new Notification({
      title: notification.title,
      ...(notification.body ? { body: notification.body } : {}),
      // macOS names the app that speaks; elsewhere the app's logo says it.
      ...(process.platform === 'darwin' ? { subtitle: info.name } : {}),
      ...(entry.icon ? { icon: entry.icon.image } : {}),
    });
    const release = (): void => { this.notifications.delete(shown); };
    shown.on('click', () => { release(); void this.open(entry.id); });
    shown.on('close', release);
    this.notifications.add(shown);
    while (this.notifications.size > NOTIFICATIONS_KEPT) this.notifications.delete(this.notifications.values().next().value as Notification);
    shown.show();
  }

  /** The count on the app's icon: its taskbar button (Windows), its launcher (Linux), the Dock tile of the process the window lives in (macOS: the app's own bundle, else Timon). */
  private async showBadge(entry: Entry, count: number): Promise<void> {
    entry.badge = count;
    if (process.platform === 'win32') {
      const label = badgeLabel(count);
      const image = label ? await this.overlay(label) : null;
      if (!entry.window.isDestroyed()) {
        entry.window.setOverlayIcon(image, label ? shellText(this.deps.locale())('standalone.badge', { count }) : '');
      }
    } else if (process.platform === 'linux') {
      if (this.gdbusMissing) return;
      // portability: Linux only, the session bus of the desktop the launcher lives in
      execFile('gdbus', unityLauncherEntryArgs(linuxWmClass(entry.id), count), { timeout: 5_000 }, (error) => {
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
          this.gdbusMissing = true;
          this.deps.log('[standalone] gdbus is not installed: no badge on the app launchers');
        }
      });
    } else if (process.platform === 'darwin') {
      let total = 0;
      for (const open of this.entries.values()) total += open.badge;
      app.setBadgeCount(total);
    }
  }

  private overlay(label: string): Promise<NativeImage | null> {
    let image = this.overlays.get(label);
    if (!image) {
      image = this.deps.rasterize(svgDataUrl(countBadgeSvg(label)), [32])
        .then((set) => {
          const png = set.get(32);
          return png ? nativeImage.createFromBuffer(png) : null;
        }, () => null);
      this.overlays.set(label, image);
    }
    return image;
  }
}
