/**
 * The rules of a standalone app's window, kept free of `electron` imports so
 * each one is unit-tested (`standalone-windows.ts` applies them).
 *
 * The window shows one page of the interface, `/standalone/<id>`, built by the
 * main process from the interface's origin and the id of a checked link: no
 * address ever comes from a page. What it may ask the system for is the
 * intersection of what its plugin's manifest declares and what the person
 * allowed for THIS app, read from the person's own session, never from the page.
 */
import { z } from 'zod';
import { isStandaloneAppId, standaloneAppNameProblem, standaloneWindowRoute } from './app-install-format.js';
import { windowsArgs, type LaunchCommand } from './app-install.js';
import { externalUrl } from './external-links.js';
import { isWindowOrigin } from './window-permissions.js';
import { MIN_VISIBLE, overlap, type Rect } from './window-state.js';

/** Copy of `STANDALONE_PERMISSIONS` (`app/src/lib/standalone-app.ts`, the manifest's vocabulary). */
export const STANDALONE_PERMISSIONS = ['notifications', 'badge', 'tray', 'alwaysOnTop'] as const;
export type StandalonePermission = (typeof STANDALONE_PERMISSIONS)[number];

/**
 * The permissions a person answers before the app uses them. A notification
 * reaches the system's notification centre, outside the app's window: asked
 * once per app. A badge, a tray icon and staying on top only ever show the
 * app's own icon and window: declaring them is enough.
 */
export const ASKED_PERMISSIONS: readonly StandalonePermission[] = ['notifications'];

/** The route the person's session reads the apps from (the web client's proxy of `GET /api/standalone-apps`). */
export const STANDALONE_APPS_API = '/api/ui/standalone-apps';

/** What the shell knows of an app, read with the person's session. */
export interface StandaloneAppInfo {
  id: string;
  pluginId: string;
  name: string;
  /** A `data:` PNG or SVG the daemon checked, or `null`. */
  logo: string | null;
  /** The daemon's last change, in milliseconds since the epoch; `0` when the answer gives none. */
  updatedAt: number;
  /** The plugin is on and still offers the app. */
  available: boolean;
  /** The plugin's page in the main window; `null` while the app is unavailable. */
  pagePath: string | null;
  /** What the manifest declares, in the vocabulary's order. */
  declared: StandalonePermission[];
  minSize: { width: number; height: number } | null;
}

const LOGO_RE = /^data:image\/(?:png|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
/** Same rule as the window's own reader (`PAGE_PATH_RE`, app side). */
const PAGE_PATH_RE = /^\/[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/;

const appSchema = z.object({
  id: z.string(),
  pluginId: z.string().min(1).max(214),
  name: z.string(),
  logo: z.string().nullable().optional(),
  // The daemon's store keeps milliseconds (`standalone-apps/store.ts`): a string here refused every real app.
  updatedAt: z.number().int().nonnegative().optional(),
  available: z.boolean().optional(),
});
const eligibleSchema = z.object({
  pluginId: z.string(),
  pagePath: z.string().optional(),
  permissions: z.array(z.string()).optional(),
  minSize: z.object({ width: z.number().int().min(200).max(7680), height: z.number().int().min(150).max(4320) }).nullable().optional(),
});
const listSchema = z.object({
  apps: z.array(z.unknown()).max(1024),
  eligible: z.array(z.unknown()).max(1024).optional(),
});

/**
 * App `id` in an answer of `GET /api/standalone-apps`, or `null` when the
 * answer does not hold it (not one of this person's apps, a broken answer).
 * Entries that do not read are skipped, not trusted halfway.
 */
export function readStandaloneAppInfo(body: unknown, id: string): StandaloneAppInfo | null {
  if (!isStandaloneAppId(id)) return null;
  const list = listSchema.safeParse(body);
  if (!list.success) return null;
  const app = list.data.apps.map((raw) => appSchema.safeParse(raw)).find((parsed) => parsed.success && parsed.data.id === id);
  if (!app?.success) return null;
  const { pluginId, name } = app.data;
  if (standaloneAppNameProblem(name) !== null) return null;
  const plugin = (list.data.eligible ?? []).map((raw) => eligibleSchema.safeParse(raw))
    .find((parsed) => parsed.success && parsed.data.pluginId === pluginId);
  const offered = plugin?.success ? plugin.data : null;
  const available = app.data.available === true && offered !== null && typeof offered.pagePath === 'string' && PAGE_PATH_RE.test(offered.pagePath);
  const declared = available ? STANDALONE_PERMISSIONS.filter((permission) => offered?.permissions?.includes(permission)) : [];
  return {
    id,
    pluginId,
    name,
    logo: typeof app.data.logo === 'string' && LOGO_RE.test(app.data.logo) ? app.data.logo : null,
    updatedAt: app.data.updatedAt ?? 0,
    available,
    pagePath: available ? offered!.pagePath! : null,
    declared,
    minSize: available ? offered!.minSize ?? null : null,
  };
}

/** The ids and names of every app in a daemon-token answer of `GET /api/standalone-apps`: what launchers are repaired against. */
export function readStandaloneAppList(body: unknown): { id: string; name: string; logo: string | null }[] | null {
  const list = listSchema.safeParse(body);
  if (!list.success) return null;
  const out: { id: string; name: string; logo: string | null }[] = [];
  for (const raw of list.data.apps) {
    const app = appSchema.safeParse(raw);
    if (!app.success || !isStandaloneAppId(app.data.id) || standaloneAppNameProblem(app.data.name) !== null) continue;
    out.push({ id: app.data.id, name: app.data.name, logo: typeof app.data.logo === 'string' && LOGO_RE.test(app.data.logo) ? app.data.logo : null });
  }
  return out;
}

// --- What the person allowed -------------------------------------------------

export type GrantAnswer = 'granted' | 'denied';
/** App id → the answers the person gave for it. */
export type StandaloneGrants = ReadonlyMap<string, Readonly<Partial<Record<StandalonePermission, GrantAnswer>>>>;

const grantsFileSchema = z.object({
  version: z.literal(1),
  apps: z.record(z.string(), z.record(z.string(), z.unknown())),
});

/** The answers kept on disk; anything that does not read is dropped, which only means asking again. */
export function parseStandaloneGrants(raw: unknown): Map<string, Partial<Record<StandalonePermission, GrantAnswer>>> {
  const out = new Map<string, Partial<Record<StandalonePermission, GrantAnswer>>>();
  const file = grantsFileSchema.safeParse(raw);
  if (!file.success) return out;
  for (const [id, answers] of Object.entries(file.data.apps)) {
    if (!isStandaloneAppId(id)) continue;
    const kept: Partial<Record<StandalonePermission, GrantAnswer>> = {};
    for (const permission of ASKED_PERMISSIONS) {
      const answer = answers[permission];
      if (answer === 'granted' || answer === 'denied') kept[permission] = answer;
    }
    out.set(id, kept);
  }
  return out;
}

export function serializeStandaloneGrants(grants: StandaloneGrants): string {
  const apps: Record<string, Partial<Record<StandalonePermission, GrantAnswer>>> = {};
  for (const [id, answers] of grants) if (isStandaloneAppId(id)) apps[id] = { ...answers };
  return `${JSON.stringify({ version: 1, apps }, null, 2)}\n`;
}

/**
 * What an app's window may use now: declared by its manifest, and, for a
 * permission the person is asked about, allowed by them for this app.
 */
export function effectivePermissions(declared: readonly StandalonePermission[], answers: Readonly<Partial<Record<StandalonePermission, GrantAnswer>>> | undefined): Set<StandalonePermission> {
  return new Set(declared.filter((permission) => !ASKED_PERMISSIONS.includes(permission) || answers?.[permission] === 'granted'));
}

/**
 * Whether the window must ask before using `permission`: declared, asked
 * about, and never answered for this app. A refusal is not asked again.
 */
export function needsAnswer(permission: StandalonePermission, declared: readonly StandalonePermission[], answers: Readonly<Partial<Record<StandalonePermission, GrantAnswer>>> | undefined): boolean {
  return declared.includes(permission) && ASKED_PERMISSIONS.includes(permission) && answers?.[permission] === undefined;
}

// --- The window's navigation and web permissions -----------------------------

export type StandaloneNavigation =
  | { kind: 'allow' }
  /** A page of the interface: it opens in a Timon window, this one stays on its app. */
  | { kind: 'timon'; route: string }
  | { kind: 'external'; url: string }
  | { kind: 'block' };

/**
 * What the window of app `id` does with a navigation of its page. It stays on
 * `/standalone/<id>`, or signs in where it stands (`/login`, which brings it
 * back): any other page of the interface (`ctx.navigate`, a link of the page)
 * opens in Timon, another site in the system's browser, anything else nowhere.
 */
export function standaloneNavigation(target: string, origin: string, id: string): StandaloneNavigation {
  let url: URL;
  let own: string;
  try {
    url = new URL(target);
    own = new URL(origin).origin;
  } catch {
    return { kind: 'block' };
  }
  if (url.origin !== own || own === 'null') {
    const external = externalUrl(target);
    return external ? { kind: 'external', url: external } : { kind: 'block' };
  }
  if (url.pathname === standaloneWindowRoute(id) || url.pathname === '/login') return { kind: 'allow' };
  return { kind: 'timon', route: `${url.pathname}${url.search}` };
}

/**
 * The web permissions of an app's window, asked by its main frame on the
 * interface's own origin: writing to the clipboard (the copy buttons every
 * page of the interface draws), and the page's own notifications once the
 * person allowed them for this app. Nothing else: no microphone, no camera,
 * no reading the clipboard, whatever the interface may get in Timon's window.
 */
export function standaloneWebPermission(
  asker: { isMainFrame: boolean; origin: string | undefined; windowOrigin: string },
  permission: string,
  allowed: ReadonlySet<StandalonePermission>,
): boolean {
  if (!asker.isMainFrame || !isWindowOrigin(asker.origin, asker.windowOrigin)) return false;
  if (permission === 'clipboard-sanitized-write') return true;
  if (permission === 'notifications') return allowed.has('notifications');
  return false;
}

// --- The bridge of `useStandaloneApp` ----------------------------------------

/**
 * The channels of an app window's preload (`standalone-preload.cts`, which
 * repeats them: a sandboxed preload imports nothing). Its own, not Timon's
 * windows': a gate written for those never has to tell the two apart.
 */
export const STANDALONE_APP_CHANNELS = {
  badge: 'timon:standalone-app-badge',
  notify: 'timon:standalone-app-notify',
  frameGet: 'timon:standalone-window-frame-get',
  frameAction: 'timon:standalone-window-frame-action',
  scheme: 'timon:standalone-window-scheme',
  zoomGet: 'timon:standalone-ui-zoom-get',
  zoomSet: 'timon:standalone-ui-zoom-set',
  zoomStep: 'timon:standalone-ui-zoom-step',
  openWindow: 'timon:standalone-open-window',
  mailHandlerGet: 'timon:standalone-app-mail-handler-get',
  mailHandlerSet: 'timon:standalone-app-mail-handler-set',
} as const;

/** Same bounds as the page's (`STANDALONE_*_MAX`, `app/src/lib/standalone-app.ts`). */
export const STANDALONE_BADGE_MAX = 9_999;
export const STANDALONE_TITLE_MAX = 120;
export const STANDALONE_NOTIFY_BODY_MAX = 500;
/** A window title the page sets (`document.title`, "<title> — <name>"). */
export const STANDALONE_WINDOW_TITLE_MAX = STANDALONE_TITLE_MAX + 3 + 64;

const codePoints = (value: string): number => [...value].length;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

const badgeSchema = z.strictObject({ count: z.number().int().min(0).max(STANDALONE_BADGE_MAX) });
const notifySchema = z.strictObject({
  title: z.string().refine((value) => value.trim().length > 0 && codePoints(value) <= STANDALONE_TITLE_MAX && !CONTROL_RE.test(value)),
  body: z.string().refine((value) => codePoints(value) <= STANDALONE_NOTIFY_BODY_MAX).optional(),
});

/** The count of `setBadge`, or `null` for anything but `{ count }`, an integer from 0 to 9999. */
export function parseBadgeRequest(input: unknown): number | null {
  const parsed = badgeSchema.safeParse(input);
  return parsed.success ? parsed.data.count : null;
}

/**
 * The notification of `notify`, or `null`. The title is one line; the body
 * keeps its line breaks, every other control character becomes a space.
 */
export function parseNotifyRequest(input: unknown): { title: string; body?: string } | null {
  const parsed = notifySchema.safeParse(input);
  if (!parsed.success) return null;
  const title = parsed.data.title.trim();
  // eslint-disable-next-line no-control-regex
  const body = parsed.data.body?.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, ' ').trim();
  return body ? { title, body } : { title };
}

/** The title the window takes from its page: one line, bounded; the app's name when the page leaves none. */
export function standaloneWindowTitle(pageTitle: string, name: string): string {
  // eslint-disable-next-line no-control-regex
  const line = pageTitle.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return line ? [...line].slice(0, STANDALONE_WINDOW_TITLE_MAX).join('') : name;
}

/** What the badge reads: nothing for 0, the count up to 99, then `99+`. */
export function badgeLabel(count: number): string | null {
  if (!Number.isFinite(count) || count < 1) return null;
  return count > 99 ? '99+' : String(Math.floor(count));
}

/** The overlay a Windows taskbar button shows: a red disc with the count, drawn as SVG (no font to load, no request). */
export function countBadgeSvg(label: string): string {
  const text = label.replace(/[^0-9+]/g, '');
  const fontSize = text.length > 2 ? 13 : text.length > 1 ? 17 : 21;
  return '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">'
    + '<circle cx="16" cy="16" r="15" fill="#dc2626"/>'
    + `<text x="16" y="16" dy="0.36em" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-weight="700" font-size="${fontSize}" fill="#ffffff">${text}</text>`
    + '</svg>';
}

/**
 * Linux: the arguments of `gdbus` that put `count` on the launcher of the
 * `.desktop` file `desktopId` (the Unity launcher API, which the GNOME dock
 * extensions and KDE's task manager follow). Electron's own badge only names
 * Timon's entry; an app's launcher is another one.
 */
export function unityLauncherEntryArgs(desktopId: string, count: number): string[] {
  const value = Number.isFinite(count) ? Math.max(0, Math.min(STANDALONE_BADGE_MAX, Math.floor(count))) : 0;
  return [
    'emit', '--session',
    // An object path takes letters, digits and underscores only.
    '--object-path', `/com/timon/LauncherEntry/${desktopId.replace(/[^A-Za-z0-9_]/g, '_')}`,
    '--signal', 'com.canonical.Unity.LauncherEntry.Update',
    `application://${desktopId}.desktop`,
    `{'count': <int64 ${value}>, 'count-visible': <${value > 0}>}`,
  ];
}

// --- The email app of this computer ------------------------------------------

/**
 * Where the app the person made their email app is kept: `{ version, appId }`
 * in the desktop's home. Only a "yes" in the shell's own dialog writes it;
 * nothing ever claims `mailto:` by itself.
 */
export const MAIL_HANDLER_FILE = 'standalone-mail-handler.json';

const mailHandlerSchema = z.strictObject({ version: z.literal(1), appId: z.string().max(64) });

export function parseMailHandler(body: unknown): string | null {
  const parsed = mailHandlerSchema.safeParse(body);
  return parsed.success && isStandaloneAppId(parsed.data.appId) ? parsed.data.appId : null;
}

export function serializeMailHandler(id: string): string {
  if (!isStandaloneAppId(id)) throw new Error('invalid standalone app id');
  return `${JSON.stringify({ version: 1, appId: id }, null, 2)}\n`;
}

const mailHandlerRequestSchema = z.strictObject({ enabled: z.boolean() });

/** `{ enabled }` of the bridge's `mailHandler.set`, or `null`. */
export function parseMailHandlerRequest(input: unknown): boolean | null {
  const parsed = mailHandlerRequestSchema.safeParse(input);
  return parsed.success ? parsed.data.enabled : null;
}

/**
 * The address an app's window loads: its route, and for an email link the
 * `mailto` parameter its page reads to open a new message (never sent).
 */
export function standaloneWindowUrl(origin: string, id: string, mailto?: string): string {
  const url = new URL(standaloneWindowRoute(id), origin);
  if (mailto !== undefined) url.searchParams.set('mailto', mailto);
  return url.href;
}

// --- Identity of the window on each system -----------------------------------

/**
 * Windows: what `setAppDetails` gives the window. Its AppUserModelId makes a
 * taskbar button of its own, grouped with the app's Start menu shortcut;
 * pinning that button relaunches the app's link, not Timon.
 */
export function windowsAppDetails(input: { appUserModelId: string; name: string; link: string; icon: string | null; command: LaunchCommand }): {
  appId: string; appIconPath?: string; appIconIndex?: number; relaunchCommand: string; relaunchDisplayName: string;
} {
  return {
    appId: input.appUserModelId,
    ...(input.icon ? { appIconPath: input.icon, appIconIndex: 0 } : {}),
    relaunchCommand: `"${input.command.file}" ${windowsArgs([...input.command.args, input.link])}`,
    relaunchDisplayName: input.name,
  };
}

/** What a Linux window is matched to its `.desktop` file by. */
export interface LinuxIdentity {
  /** `app.getName()`: Electron names the X11 `WM_CLASS` of a window after it, when the window is made. */
  name: string;
  /** `CHROME_DESKTOP`: Electron reads the Wayland `app_id` of a window from it, when the window is made. */
  desktop: string | undefined;
}

/**
 * Makes a window under `identity` and puts the shell's own back, whatever
 * happens. Both values are read once, when the window is made: the window
 * keeps its class, the shell its name. `make` runs synchronously, so nothing
 * else of the shell runs between the two.
 */
export function withLinuxIdentity<T>(
  identity: LinuxIdentity,
  current: { get(): LinuxIdentity; set(value: LinuxIdentity): void },
  make: () => T,
): T {
  const own = current.get();
  current.set(identity);
  try {
    return make();
  } finally {
    current.set(own);
  }
}

// --- Where each app's window was ---------------------------------------------

export interface StandaloneBounds {
  bounds: Rect;
  maximized: boolean;
}

/** The smallest window a manifest may ask for (`minSize`), which a remembered size can go down to. */
const MIN_BOUNDS = { width: 200, height: 150 } as const;
/** The size a window opens at when nothing is remembered and the manifest asks for no more. */
export const STANDALONE_DEFAULT_SIZE = { width: 1100, height: 760 } as const;
/** At most this many apps are remembered; the oldest go first. */
const MAX_REMEMBERED = 64;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readBounds(raw: unknown): StandaloneBounds | null {
  if (!raw || typeof raw !== 'object') return null;
  const { bounds, maximized } = raw as Record<string, unknown>;
  if (!bounds || typeof bounds !== 'object') return null;
  const { x, y, width, height } = bounds as Record<string, unknown>;
  if (!finite(x) || !finite(y) || !finite(width) || !finite(height)) return null;
  if (width < MIN_BOUNDS.width || height < MIN_BOUNDS.height || width > 16_384 || height > 16_384) return null;
  return { bounds: { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }, maximized: maximized === true };
}

/** App id → its window's last place, oldest first; an unreadable entry is forgotten. */
export function parseStandaloneBounds(raw: unknown): Map<string, StandaloneBounds> {
  const out = new Map<string, StandaloneBounds>();
  const apps = raw && typeof raw === 'object' && (raw as Record<string, unknown>).version === 1 ? (raw as Record<string, unknown>).apps : null;
  if (!apps || typeof apps !== 'object' || Array.isArray(apps)) return out;
  for (const [id, entry] of Object.entries(apps)) {
    const parsed = isStandaloneAppId(id) ? readBounds(entry) : null;
    if (parsed) out.set(id, parsed);
  }
  return out;
}

/** The places with `id`'s moved to the end (most recent), the oldest dropped past the bound. */
export function rememberStandaloneBounds(all: ReadonlyMap<string, StandaloneBounds>, id: string, entry: StandaloneBounds): Map<string, StandaloneBounds> {
  const next = new Map([...all].filter(([key]) => key !== id));
  next.set(id, entry);
  while (next.size > MAX_REMEMBERED) next.delete(next.keys().next().value as string);
  return next;
}

export function serializeStandaloneBounds(all: ReadonlyMap<string, StandaloneBounds>): string {
  return `${JSON.stringify({ version: 1, apps: Object.fromEntries(all) })}\n`;
}

/**
 * Where an app's window opens: its last place when enough of it lies on a
 * connected display, else its last size (capped to the largest display) where
 * the system puts it, else the default size, never under the manifest's minimum.
 */
export function standalonePlacement(
  saved: StandaloneBounds | null,
  displays: readonly Rect[],
  minSize: { width: number; height: number } | null,
): { width: number; height: number; x?: number; y?: number; maximized: boolean } {
  const min = minSize ?? MIN_BOUNDS;
  const maxW = Math.max(0, ...displays.map((d) => d.width));
  const maxH = Math.max(0, ...displays.map((d) => d.height));
  const cap = (value: number, max: number, floor: number): number => Math.max(floor, max > 0 ? Math.min(value, max) : value);
  if (!saved) {
    return {
      width: cap(Math.max(STANDALONE_DEFAULT_SIZE.width, min.width), maxW, min.width),
      height: cap(Math.max(STANDALONE_DEFAULT_SIZE.height, min.height), maxH, min.height),
      maximized: false,
    };
  }
  const width = cap(saved.bounds.width, maxW, min.width);
  const height = cap(saved.bounds.height, maxH, min.height);
  const reachable = displays.some((d) => overlap(saved.bounds, d) >= MIN_VISIBLE);
  const same = width === saved.bounds.width && height === saved.bounds.height;
  return reachable && same
    ? { width, height, x: saved.bounds.x, y: saved.bounds.y, maximized: saved.maximized }
    : { width, height, maximized: saved.maximized };
}

