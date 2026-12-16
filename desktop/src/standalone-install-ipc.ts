import { z } from 'zod';
import { isStandaloneAppId } from './app-install-format.js';
import { AppInstallError, type AppInstallErrorCode, type AppLauncherInput, type AppLauncherInstaller } from './app-install.js';
import type { IconSource } from './app-icons.js';

/**
 * "Install as app" in the main window: the channels exposed through
 * `window.timonDesktop.standaloneApps` (preload.cts) and what answers them.
 *
 * The page names an app by its id and nothing else. Its name and logo are
 * read by this process with the caller page's own session, so a page can only
 * install, for the person signed in, an app that person owns, under the name
 * Timon checked; a launcher never carries a name or an image the page made up.
 * Installing again is how a rename, a new logo or a lost launcher is applied.
 */
export const STANDALONE_INSTALL_CHANNELS = {
  /** `{ id }` → `StandaloneLauncherState`. */
  state: 'timon:standalone-apps-state',
  /** `{ id, desktopShortcut? }` → `StandaloneInstallOutcome`: install, update or repair. */
  install: 'timon:standalone-apps-install',
  /** `{ id }` → `StandaloneUninstallOutcome`. */
  uninstall: 'timon:standalone-apps-uninstall',
  /** `{ id }` → `{ opened: boolean }`: the app's own window. */
  open: 'timon:standalone-apps-open',
} as const;

const appId = z.string().max(64).refine(isStandaloneAppId);
const idRequestSchema = z.strictObject({ id: appId });
const installRequestSchema = z.strictObject({ id: appId, desktopShortcut: z.boolean().optional() });

export function parseAppIdRequest(input: unknown): { id: string } | null {
  const parsed = idRequestSchema.safeParse(input);
  return parsed.success ? parsed.data : null;
}

export function parseInstallRequest(input: unknown): { id: string; desktopShortcut?: boolean } | null {
  const parsed = installRequestSchema.safeParse(input);
  if (!parsed.success) return null;
  return parsed.data.desktopShortcut === undefined ? { id: parsed.data.id } : { id: parsed.data.id, desktopShortcut: parsed.data.desktopShortcut };
}

/**
 * What the dialog shows. `supported: false`: this shell writes no launcher
 * (a macOS Timon run from the sources has no app code to clone into a bundle).
 */
export type StandaloneLauncherState =
  | { supported: false; windowOpen: boolean }
  | { supported: true; installed: boolean; launcherMissing: boolean; desktopShortcut: boolean; windowOpen: boolean };

export type StandaloneInstallOutcome =
  | { status: 'installed'; iconSource: IconSource }
  | { status: 'unsupported' }
  /** Not an app of the person signed in to this page, or Timon did not answer. */
  | { status: 'unknown_app' }
  | { status: 'failed'; code: AppInstallErrorCode | null };

export type StandaloneUninstallOutcome =
  | { status: 'uninstalled'; removed: number; kept: number }
  | { status: 'unsupported' }
  | { status: 'failed'; code: AppInstallErrorCode | null };

export interface StandaloneInstallDeps<Caller> {
  installer: Pick<AppLauncherInstaller, 'install' | 'uninstall' | 'status'> | null;
  /** The app as the caller's session reads it, or `null`. */
  appOf(caller: Caller, id: string): Promise<AppLauncherInput | null>;
  isOpen(id: string): boolean;
  open(id: string): Promise<boolean>;
  /** An open window shows the new name and logo. */
  reread(id: string): void;
  /** The app is gone from this computer: its window closes, its place and answers are dropped. */
  forget(id: string): void;
  log(message: string): void;
}

/** The handlers of `STANDALONE_INSTALL_CHANNELS`, once the caller has been checked. */
export function standaloneInstallHandlers<Caller>(deps: StandaloneInstallDeps<Caller>) {
  const failure = (verb: string, id: string, error: unknown): { status: 'failed'; code: AppInstallErrorCode | null } => {
    // The message can hold a path of the person's home: the log keeps it, the page gets a code.
    deps.log(`[standalone] ${verb} of ${id} failed (${error instanceof Error ? error.message : String(error)})`);
    return { status: 'failed', code: error instanceof AppInstallError ? error.code : null };
  };
  return {
    state(input: unknown): StandaloneLauncherState {
      const request = parseAppIdRequest(input);
      if (!request) throw new Error('A standalone app is named by its id.');
      const windowOpen = deps.isOpen(request.id);
      if (!deps.installer) return { supported: false, windowOpen };
      const status = deps.installer.status(request.id);
      return { supported: true, installed: status.installed, launcherMissing: status.missing, desktopShortcut: status.desktopShortcut, windowOpen };
    },

    async install(caller: Caller, input: unknown): Promise<StandaloneInstallOutcome> {
      const request = parseInstallRequest(input);
      if (!request) throw new Error('A standalone app is installed by its id.');
      if (!deps.installer) return { status: 'unsupported' };
      const app = await deps.appOf(caller, request.id);
      if (!app) return { status: 'unknown_app' };
      try {
        const opts = request.desktopShortcut === undefined ? {} : { desktopShortcut: request.desktopShortcut };
        const result = await deps.installer.install(app, opts);
        deps.reread(app.id);
        return { status: 'installed', iconSource: result.iconSource };
      } catch (error) {
        return failure('the install', request.id, error);
      }
    },

    async uninstall(caller: Caller, input: unknown): Promise<StandaloneUninstallOutcome> {
      const request = parseAppIdRequest(input);
      if (!request) throw new Error('A standalone app is uninstalled by its id.');
      if (!deps.installer) return { status: 'unsupported' };
      // The name finds a Windows shortcut whose record was lost; an app already deleted has none to give.
      const app = await deps.appOf(caller, request.id);
      try {
        const result = await deps.installer.uninstall(app ? { id: request.id, name: app.name } : { id: request.id });
        deps.forget(request.id);
        return { status: 'uninstalled', removed: result.removed.length, kept: result.kept.length };
      } catch (error) {
        return failure('the uninstall', request.id, error);
      }
    },

    async open(input: unknown): Promise<{ opened: boolean }> {
      const request = parseAppIdRequest(input);
      if (!request) throw new Error('A standalone app is opened by its id.');
      return { opened: await deps.open(request.id) };
    },
  };
}

/** Every app id an answer of `GET /api/standalone-apps` names, readable or not; `null` when the answer is not a list. */
export function standaloneAppIds(body: unknown): Set<string> | null {
  if (!body || typeof body !== 'object') return null;
  const apps = (body as { apps?: unknown }).apps;
  if (!Array.isArray(apps)) return null;
  const out = new Set<string>();
  for (const app of apps) {
    const id = app && typeof app === 'object' ? (app as { id?: unknown }).id : undefined;
    if (typeof id === 'string') out.add(id);
  }
  return out;
}

/**
 * At startup, against the daemon's full list: the launchers to repair (an app
 * still there) and those to remove (an app deleted while the shell was not
 * running). An app the list names but cannot read is left alone: neither
 * rewritten from a broken entry, nor removed for it.
 */
export function startupLauncherPlan(
  installed: readonly string[], known: ReadonlySet<string>, apps: readonly AppLauncherInput[],
): { repair: AppLauncherInput[]; remove: string[] } {
  const mine = new Set(installed);
  return {
    repair: apps.filter((app) => mine.has(app.id)),
    remove: installed.filter((id) => !known.has(id)),
  };
}
