/**
 * The window of a standalone app (docs/PLUGINS.md, "Standalone apps"): the
 * page of one `page` plugin, installed by a person as an app of their system,
 * shown at `/standalone/<id>` without Timon's layout.
 *
 * This module holds what needs no React: the copies of the frozen formats
 * (`orchestrator/src/standalone-apps/format.ts`, pinned by its tests and by
 * `standalone-app.test.ts` here), the reading of `GET /api/standalone-apps`
 * into the state the window paints, and the bounds of what a plugin may hand
 * `useStandaloneApp()`.
 */

/** An app's id, minted by the daemon. */
export const STANDALONE_APP_ID_RE = /^app_[a-z0-9]{16}$/;

/** The reserved segment the windows of the apps live under. */
export const STANDALONE_PATH_PREFIX = '/standalone';

export function isStandaloneAppId(value: unknown): value is string {
  return typeof value === 'string' && STANDALONE_APP_ID_RE.test(value);
}

/** The route of an app's window: `/standalone/<id>`. */
export function standaloneWindowRoute(id: string): string {
  if (!isStandaloneAppId(id)) throw new Error('invalid standalone app id');
  return `${STANDALONE_PATH_PREFIX}/${id}`;
}

/** True on every page under `/standalone`, a valid app id or not: none of them is a page of the main layout. */
export function isStandalonePath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return pathname === STANDALONE_PATH_PREFIX || pathname.startsWith(`${STANDALONE_PATH_PREFIX}/`);
}

/** The app id of a window's route, exactly `/standalone/<id>` (a trailing slash allowed), or `null`. */
export function standaloneAppIdOf(pathname: string | null | undefined): string | null {
  const match = /^\/standalone\/(app_[a-z0-9]{16})\/?$/.exec(pathname ?? '');
  return match?.[1] ?? null;
}

/**
 * What a home-screen icon lays the logo on where the shape is the launcher's
 * (a maskable icon, the iPhone's icon). White, like the plate a launcher puts
 * behind an icon that does not fill its shape.
 */
export const STANDALONE_ICON_PLATE = '#ffffff';

/** The capabilities a window may ask the desktop for (`STANDALONE_PERMISSIONS`). */
export const STANDALONE_PERMISSIONS = ['notifications', 'badge', 'tray', 'alwaysOnTop'] as const;
export type StandalonePermission = (typeof STANDALONE_PERMISSIONS)[number];

/** What the window shows of an installed app. */
export type StandaloneAppSummary = {
  id: string;
  pluginId: string;
  name: string;
  /** A checked `data:` PNG or SVG, or `null`: the window then draws a neutral mark. */
  logo: string | null;
};

/**
 * What the window paints:
 *  - `loading`: the first read is on its way;
 *  - `unreachable`: Timon does not answer (the daemon, or the server in front of it);
 *  - `signed-out`: no session, or it expired: the window signs in again;
 *  - `unknown`: no app of this account has this id (it was uninstalled as an app);
 *  - `unavailable`: the app is there, its plugin is off, uninstalled, or no longer offers it;
 *  - `ready`: the page to mount, and what the plugin declared it may ask the desktop for.
 */
export type StandaloneAppState =
  | { kind: 'loading' }
  | { kind: 'unreachable' }
  | { kind: 'signed-out' }
  | { kind: 'unknown' }
  | { kind: 'unavailable'; app: StandaloneAppSummary }
  | { kind: 'ready'; app: StandaloneAppSummary; pagePath: string; permissions: readonly StandalonePermission[] };

const LOGO_RE = /^data:image\/(?:png|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;
/** A plugin's page path: a manifest's `route`, then its `standalone.route` under it, both lowercase segments. */
const PAGE_PATH_RE = /^\/[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*$/;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function summaryOf(raw: Record<string, unknown>): StandaloneAppSummary | null {
  const { id, pluginId, name, logo } = raw;
  if (!isStandaloneAppId(id) || typeof pluginId !== 'string' || !pluginId || typeof name !== 'string' || !name.trim()) return null;
  return {
    id,
    pluginId,
    name: name.slice(0, 64),
    // The daemon checked it; the window still paints nothing but an image address.
    logo: typeof logo === 'string' && LOGO_RE.test(logo) ? logo : null,
  };
}

/** App `id` of a `GET /api/standalone-apps` answer, offered or not, or `null` when the person has none by that id. */
export function standaloneAppIn(body: unknown, id: string): StandaloneAppSummary | null {
  const apps = Array.isArray(record(body)?.apps) ? record(body)!.apps as unknown[] : [];
  const raw = apps.map(record).find((app) => app?.id === id) ?? null;
  return raw ? summaryOf(raw) : null;
}

/**
 * The state of app `id` in a `GET /api/standalone-apps` answer. The app must
 * be one of the person's (`apps`), offered right now (`available`), and its
 * plugin one this person may open (`eligible`, which names the page).
 */
export function readStandaloneApp(body: unknown, id: string): StandaloneAppState {
  const root = record(body);
  const apps = Array.isArray(root?.apps) ? root.apps : [];
  const raw = apps.map(record).find((app) => app?.id === id) ?? null;
  const app = raw ? summaryOf(raw) : null;
  if (!raw || !app) return { kind: 'unknown' };
  if (raw.available !== true) return { kind: 'unavailable', app };
  const eligible = Array.isArray(root?.eligible) ? root.eligible : [];
  const plugin = eligible.map(record).find((entry) => entry?.pluginId === app.pluginId) ?? null;
  const pagePath = plugin?.pagePath;
  if (typeof pagePath !== 'string' || !PAGE_PATH_RE.test(pagePath)) return { kind: 'unavailable', app };
  const declared = Array.isArray(plugin?.permissions) ? plugin.permissions : [];
  const permissions = STANDALONE_PERMISSIONS.filter((permission) => declared.includes(permission));
  return { kind: 'ready', app, pagePath, permissions };
}

/** The proxy of `GET /api/standalone-apps` for the browser. */
export const STANDALONE_APPS_API = '/api/ui/standalone-apps';

/**
 * Reads app `id` from the daemon. A network failure or a 5xx is Timon not
 * answering; a 401 is a session to open again; any other refusal (a 404 of a
 * daemon too old to know the route included) leaves no app to show.
 */
export async function loadStandaloneApp(id: string, fetchImpl: typeof fetch = fetch): Promise<StandaloneAppState> {
  if (!isStandaloneAppId(id)) return { kind: 'unknown' };
  let res: Response;
  try {
    res = await fetchImpl(STANDALONE_APPS_API, { cache: 'no-store', headers: { accept: 'application/json' } });
  } catch {
    return { kind: 'unreachable' };
  }
  if (res.status === 401) return { kind: 'signed-out' };
  if (res.status >= 500) return { kind: 'unreachable' };
  if (!res.ok) return { kind: 'unknown' };
  try {
    return readStandaloneApp(await res.json(), id);
  } catch {
    // A body that is not JSON: what sits in front of the daemon answered, not the daemon.
    return { kind: 'unreachable' };
  }
}

/** The delays between two reads while Timon does not answer: quick at first, then every 15 s. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(15_000, 1_000 * 2 ** Math.max(0, Math.min(attempt, 4)));
}

/** The sign-in page, sent back to this window once signed in. */
export function standaloneLoginHref(id: string, expired: boolean): string {
  const next = encodeURIComponent(standaloneWindowRoute(id));
  return `/login?${expired ? 'reason=expired&' : ''}next=${next}`;
}

/** The window's title, which the system shows in the taskbar and the window switcher. */
export function standaloneDocumentTitle(name: string, title: string | null): string {
  return title ? `${title} — ${name}` : name;
}

/** Bounds of what a plugin hands `useStandaloneApp()`. */
export const STANDALONE_TITLE_MAX = 120;
export const STANDALONE_NOTIFY_BODY_MAX = 500;
export const STANDALONE_BADGE_MAX = 9_999;

/** A title as the window shows it: one line, trimmed, bounded; `null` for none. */
export function cleanStandaloneTitle(title: unknown): string | null {
  if (typeof title !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const line = title.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return line ? [...line].slice(0, STANDALONE_TITLE_MAX).join('') : null;
}

/** A badge count: `0` clears it; anything not a finite number is refused (`null`). */
export function cleanBadgeCount(count: unknown): number | null {
  if (count === null || count === undefined) return 0;
  if (typeof count !== 'number' || !Number.isFinite(count)) return null;
  return Math.min(STANDALONE_BADGE_MAX, Math.max(0, Math.floor(count)));
}

/** A notification as it may leave the window, or `null` when it has no title. */
export function cleanNotification(input: unknown): { title: string; body?: string } | null {
  const raw = record(input);
  const title = cleanStandaloneTitle(raw?.title);
  if (!title) return null;
  if (typeof raw?.body !== 'string') return { title };
  const body = [...raw.body.trim()].slice(0, STANDALONE_NOTIFY_BODY_MAX).join('');
  return body ? { title, body } : { title };
}
