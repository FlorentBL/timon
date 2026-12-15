/**
 * The Electron half of the launchers of standalone apps (`app-install.ts`):
 * drawing an app's logo at every size, writing Windows shortcuts, refreshing
 * the Linux menu, and the installer wired to this shell's own folders.
 *
 * The logo is drawn by a hidden window of its own: no Node, sandboxed, an
 * in-memory session that loads nothing but `data:` addresses, a page whose
 * policy forbids everything but `data:` images. The logo goes into an
 * `<img>`, where an SVG runs no script and fetches nothing, and is painted on
 * a canvas at each size, read back as PNG. A canvas rather than a capture of
 * the window (`capturePage`): it gives the exact pixel size whatever the
 * screen's scale factor, keeps the transparency a window capture loses, and
 * does not depend on whether a hidden window is painted, which varies by system.
 */
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { app, BrowserWindow, session, shell } from 'electron';
import { pngSize, type Rasterize } from './app-icons.js';
import { AppLauncherInstaller, launchCommand, launcherDirs, type AppInstallerDeps, type LaunchCommand, type ShortcutOps } from './app-install.js';

/** The session of the drawing window: no `persist:` prefix, so nothing reaches the disk. */
const DRAW_PARTITION = 'timon-app-icons';
const DRAW_TIMEOUT_MS = 20_000;

const DRAW_PAGE = '<!doctype html><meta charset="utf-8">'
  + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:">';

/**
 * Runs in the drawing window: loads `source` in an image and paints it,
 * centred and contained, on a square canvas per size.
 */
const DRAW_FUNCTION = `async (source, sizes) => {
  const image = new Image();
  await new Promise((done, fail) => {
    image.onload = done;
    image.onerror = () => fail(new Error('the logo cannot be drawn'));
    image.src = source;
  });
  const out = {};
  for (const size of sizes) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    const width = image.naturalWidth || size;
    const height = image.naturalHeight || size;
    const scale = Math.min(size / width, size / height);
    context.drawImage(image, (size - width * scale) / 2, (size - height * scale) / 2, width * scale, height * scale);
    out[size] = canvas.toDataURL('image/png');
  }
  return out;
}`;

let drawSessionReady = false;

function lockDrawSession(): Electron.Session {
  const drawSession = session.fromPartition(DRAW_PARTITION);
  if (!drawSessionReady) {
    drawSessionReady = true;
    drawSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith('data:') }));
    drawSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    drawSession.setPermissionCheckHandler(() => false);
  }
  return drawSession;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((done, fail) => {
    const timer = setTimeout(() => fail(new Error('drawing the logo timed out')), ms);
    promise.then((value) => { clearTimeout(timer); done(value); }, (error: unknown) => { clearTimeout(timer); fail(error); });
  });
}

/** Draws a PNG or SVG `data:` URL as one square PNG per size, in a hidden window. */
export const rasterizeInHiddenWindow: Rasterize = async (dataUrl, sizes) => {
  if (!/^data:image\/(png|svg\+xml);base64,/.test(dataUrl)) throw new Error('only a PNG or SVG data URL is drawn');
  if (!sizes.every((size) => Number.isInteger(size) && size >= 1 && size <= 2048)) throw new Error('invalid icon size');
  const drawSession = lockDrawSession();
  const window = new BrowserWindow({
    show: false, width: 64, height: 64, skipTaskbar: true, focusable: false,
    webPreferences: {
      session: drawSession, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      spellcheck: false, webgl: false, backgroundThrottling: false, disableDialogs: true, navigateOnDragDrop: false,
    },
  });
  try {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(DRAW_PAGE)}`);
    const drawn: unknown = await withTimeout(
      window.webContents.executeJavaScript(`(${DRAW_FUNCTION})(${JSON.stringify(dataUrl)}, ${JSON.stringify(sizes)})`),
      DRAW_TIMEOUT_MS,
    );
    const out = new Map<number, Buffer>();
    for (const size of sizes) {
      const url = drawn && typeof drawn === 'object' ? (drawn as Record<string, unknown>)[String(size)] : undefined;
      if (typeof url !== 'string' || !url.startsWith('data:image/png;base64,')) throw new Error(`no ${size} px drawing`);
      const png = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64');
      const dims = pngSize(png);
      if (!dims || dims.width !== size || dims.height !== size) throw new Error(`the ${size} px drawing has the wrong size`);
      out.set(size, png);
    }
    return out;
  } finally {
    window.destroy();
  }
};

/** Windows shortcuts through Electron's `shell`. */
export const electronShortcuts: ShortcutOps = {
  write(path, shortcut) {
    if (!shell.writeShortcutLink(path, 'create', shortcut)) throw new Error(`the shortcut ${path} could not be written`);
  },
  read(path) {
    try {
      const link = shell.readShortcutLink(path);
      return { args: link.args ?? '', appUserModelId: link.appUserModelId ?? '' };
    } catch {
      return null;
    }
  },
};

const run = promisify(execFile);

/**
 * Linux: tells the menu a launcher came or went, and refreshes the user's icon
 * cache when one exists. Both tools are optional (desktops also watch the
 * folders): a missing one is not an error.
 */
export async function refreshLinuxCaches(input: { applications: string; iconTheme: string; iconCache: boolean }): Promise<void> {
  // portability: Linux only, the installer calls it for its Linux folders
  await run('update-desktop-database', ['-q', input.applications], { timeout: 10_000 }).catch(() => undefined);
  if (input.iconCache) {
    // portability: Linux only, as above
    await run('gtk-update-icon-cache', ['-q', '-f', '-t', input.iconTheme], { timeout: 10_000 }).catch(() => undefined);
  }
}

/** How this shell starts itself, followed by an app's link: what a launcher and a pinned taskbar button run. */
export function shellLaunchCommand(): LaunchCommand {
  // From the sources, Electron is started with the script it ran (`npm start`: `dist/main.js`).
  return launchCommand({
    packaged: app.isPackaged, execPath: process.execPath, appImage: process.env.APPIMAGE,
    appPath: resolve(process.argv[1] ?? app.getAppPath()),
  });
}

/** The installer of this shell, or `null` on macOS, whose apps are bundles of their own (`mac-app-electron.ts`). */
export function createAppInstaller(overrides: Partial<AppInstallerDeps> = {}): AppLauncherInstaller | null {
  const platform = process.platform;
  if (platform !== 'linux' && platform !== 'win32') return null;
  const dirs = launcherDirs({
    platform, env: process.env, home: homedir(), appData: app.getPath('appData'),
    desktop: platform === 'win32' ? app.getPath('desktop') : '', userData: app.getPath('userData'),
  });
  const command = shellLaunchCommand();
  return new AppLauncherInstaller({
    dirs, command, rasterize: rasterizeInHiddenWindow,
    ...(platform === 'win32' ? { shortcuts: electronShortcuts } : { refreshCaches: refreshLinuxCaches }),
    ...overrides,
  });
}
