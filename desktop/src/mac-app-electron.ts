/**
 * Timon's half of the macOS bundles of standalone apps (`mac-app-bundle.ts`):
 * the installer wired to this shell's folders, and the start of an app from
 * its bundle.
 *
 * Timon starts the bundle's executable itself rather than through
 * LaunchServices: the handoff then travels through a pipe only Timon and the
 * app hold (`mac-app-ops.ts`), and the app's process has Timon for its
 * responsible process, so the microphone and the camera stay under the
 * permissions the person gave Timon. The process is still an app of its own:
 * LaunchServices registers it under its bundle (Dock tile, name, menu), as the
 * spike measured.
 */
import { homedir } from 'node:os';
import { app } from 'electron';
import { rasterizeInHiddenWindow } from './app-install-electron.js';
import type { AppLauncherInput } from './app-install.js';
import { MacAppBundleInstaller, bundleOfExecutable, macLauncherDirs, type MacBundleState } from './mac-app-bundle.js';
import type { MacAppHandoff } from './mac-app-handoff.js';
import { macOps, startWithHandoff } from './mac-app-ops.js';

/**
 * The installer of this shell on macOS, or `null`: only a packaged Timon
 * makes bundles (from the sources, Electron.app holds no app code to clone).
 */
export function createMacAppInstaller(input: { home: string; log: (line: string) => void }): MacAppBundleInstaller | null {
  if (process.platform !== 'darwin' || !app.isPackaged) return null;
  const source = bundleOfExecutable(process.execPath);
  if (!source.endsWith('.app')) return null;
  const dirs = macLauncherDirs({ home: homedir(), userData: app.getPath('userData') });
  return new MacAppBundleInstaller({ dirs, source, home: input.home, rasterize: rasterizeInHiddenWindow, ops: macOps(dirs.profiles), log: input.log });
}

/**
 * Starts app `id` from its bundle with `handoff`, the bundle rebuilt first
 * when Timon changed since. `false` when the app has no bundle here: the
 * caller opens its window in Timon instead.
 */
export async function startMacApp(input: {
  installer: MacAppBundleInstaller;
  id: string;
  /** The app's name and logo, for a rebuild; `null` when Timon could not read them. */
  app: () => Promise<AppLauncherInput | null>;
  handoff: MacAppHandoff;
  log: (line: string) => void;
}): Promise<boolean> {
  const { installer, id } = input;
  if (!installer.status(id).installed) return false;
  let state: MacBundleState | null = await installer.state(id);
  if (!state || (state.stale && !state.running)) state = await installer.ready(id, await input.app().catch(() => null));
  if (!state) return false;
  if (state.stale) input.log(`[standalone] ${id}: started from a bundle of an earlier Timon${state.running ? ' (it runs)' : ''}`);
  await startWithHandoff(state.executable, input.handoff);
  input.log(`[standalone] ${id}: its bundle was started (${state.running ? 'already running' : 'new process'})`);
  return true;
}
