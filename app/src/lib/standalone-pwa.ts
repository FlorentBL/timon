/**
 * A standalone app installed from a phone: its own web manifest and its
 * home-screen icons, served under `/standalone/<id>/pwa/` (docs/PLUGINS.md,
 * "Standalone apps", and public-docs `usage/standalone-apps.md`, "Mobile").
 *
 * "Add to Home Screen" on the page of an app creates an icon under the name
 * the person gave it and its logo, apart from Timon's own: the manifest has
 * its own `id`, its `start_url` is the app's window and its `scope` that
 * window alone. The service worker of Timon (`/sw.js`, scope `/`) already
 * controls that page: no second worker.
 *
 * Authentication: these files are a person's, like the app they describe. A
 * request without the session cookie is refused (401) before the daemon is
 * asked anything; with one, the daemon reads that person's apps and answers
 * 401 for a session that ended, and another account's app is unknown (404).
 * The daemon token is never used: the call relays the browser's own session.
 * The manifest holds the app's name and the addresses of its icons, nothing
 * else of the account (no plugin, no owner).
 */
import { createHash } from 'node:crypto';
import { decodePng, encodePng, squareIcon } from './png-icon';
import {
  STANDALONE_ICON_PLATE, isStandaloneAppId, standaloneAppIn, standaloneWindowRoute, type StandaloneAppSummary,
} from './standalone-app';
import { badgeLogo } from './standalone-install';

/** The splash screen behind the icon while the app starts: Timon's own dark surface. */
export const STANDALONE_PWA_BACKGROUND = '#0a0a0a';
/** The share of each side a maskable icon leaves empty: the logo stays inside the 80 % safe circle. */
export const MASKABLE_INSET = 0.1;

/** The files of an app, and what each one is. */
export const STANDALONE_PWA_FILES = Object.freeze({
  manifest: 'app.webmanifest',
  png192: 'logo-192.png',
  png512: 'logo-512.png',
  maskable192: 'logo-maskable-192.png',
  maskable512: 'logo-maskable-512.png',
  apple: 'logo-apple-180.png',
  svg: 'logo.svg',
  maskableSvg: 'logo-maskable.svg',
} as const);

type PwaFile = (typeof STANDALONE_PWA_FILES)[keyof typeof STANDALONE_PWA_FILES];

const FILE_NAMES = new Set<string>(Object.values(STANDALONE_PWA_FILES));

function isPwaFile(value: string): value is PwaFile {
  return FILE_NAMES.has(value);
}

/** The address of one file of app `id`. */
export function standalonePwaPath(id: string, file: PwaFile): string {
  return `${standaloneWindowRoute(id)}/pwa/${file}`;
}

/** What the icons are drawn from: the app's PNG, an SVG (its own, or the initial badge when it has no logo). */
type LogoSource = { kind: 'png'; bytes: Buffer } | { kind: 'svg'; text: string };

const DATA_URL_RE = /^data:image\/(png|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/;

function logoSource(app: StandaloneAppSummary): LogoSource {
  // No logo: the initial badge the desktop draws for it, seeded by the app's id.
  const match = DATA_URL_RE.exec(app.logo ?? badgeLogo(app.name, app.id));
  const bytes = Buffer.from(match?.[2] ?? '', 'base64');
  return match?.[1] === 'png' ? { kind: 'png', bytes } : { kind: 'svg', text: bytes.toString('utf8') };
}

/** Changes with the logo and the name: a phone that kept an old icon sees new addresses and fetches them again. */
function iconVersion(app: StandaloneAppSummary): string {
  return createHash('sha256').update(app.logo ?? `badge:${app.name}`).digest('hex').slice(0, 12);
}

export type ManifestIcon = { src: string; sizes: string; type: string; purpose: 'any' | 'maskable' };

/** The web manifest of app `app`. */
export function standaloneManifest(app: StandaloneAppSummary): Record<string, unknown> {
  const route = standaloneWindowRoute(app.id);
  const version = `?v=${iconVersion(app)}`;
  const icon = (file: PwaFile, sizes: string, type: string, purpose: ManifestIcon['purpose']): ManifestIcon => ({
    src: `${standalonePwaPath(app.id, file)}${version}`, sizes, type, purpose,
  });
  const icons: ManifestIcon[] = logoSource(app).kind === 'png'
    ? [
      icon(STANDALONE_PWA_FILES.png192, '192x192', 'image/png', 'any'),
      icon(STANDALONE_PWA_FILES.png512, '512x512', 'image/png', 'any'),
      icon(STANDALONE_PWA_FILES.maskable192, '192x192', 'image/png', 'maskable'),
      icon(STANDALONE_PWA_FILES.maskable512, '512x512', 'image/png', 'maskable'),
    ]
    // An SVG is sharp at every size Chromium asks for; the server has no rasteriser for it.
    : [
      icon(STANDALONE_PWA_FILES.svg, 'any', 'image/svg+xml', 'any'),
      icon(STANDALONE_PWA_FILES.maskableSvg, 'any', 'image/svg+xml', 'maskable'),
    ];
  return {
    // Its own id: the phone keeps it apart from Timon's PWA and from every other app.
    id: route,
    name: app.name,
    short_name: app.name,
    start_url: route,
    scope: route,
    display: 'standalone',
    background_color: STANDALONE_PWA_BACKGROUND,
    // theme_color is omitted on purpose, as in Timon's manifest (`app/manifest.ts`):
    // ThemeColorSync paints it from the theme at runtime.
    icons,
  };
}

/** The addresses the page of an app names in its `<head>`, for the metadata of its layout. */
export function standaloneHeadLinks(app: StandaloneAppSummary | null, id: string): { manifest: string; apple: string | null } {
  const manifest = standalonePwaPath(id, STANDALONE_PWA_FILES.manifest);
  // iOS draws no SVG on a home screen: the window rasterises one itself (`standalone-home-screen.tsx`).
  if (!app || logoSource(app).kind !== 'png') return { manifest, apple: null };
  return { manifest, apple: `${standalonePwaPath(id, STANDALONE_PWA_FILES.apple)}?v=${iconVersion(app)}` };
}

/** An SVG logo laid inside the safe circle of a maskable icon, on its plate. */
function maskableSvg(source: LogoSource & { kind: 'svg' }): string {
  const href = `data:image/svg+xml;base64,${Buffer.from(source.text, 'utf8').toString('base64')}`;
  const inner = 512 * (1 - 2 * MASKABLE_INSET);
  const at = 512 * MASKABLE_INSET;
  return '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="512" height="512" viewBox="0 0 512 512">'
    + `<rect width="512" height="512" fill="${STANDALONE_ICON_PLATE}"/>`
    + `<image x="${at}" y="${at}" width="${inner}" height="${inner}" preserveAspectRatio="xMidYMid meet" href="${href}" xlink:href="${href}"/>`
    + '</svg>';
}

export type PwaBody = { body: string | Uint8Array<ArrayBuffer>; contentType: string };

/** The bytes of `file` for app `app`, or `null` when this app has no such file (a PNG asked of an SVG logo). */
export function standalonePwaFile(app: StandaloneAppSummary, file: string): PwaBody | null {
  if (!isPwaFile(file)) return null;
  if (file === STANDALONE_PWA_FILES.manifest) {
    return { body: JSON.stringify(standaloneManifest(app)), contentType: 'application/manifest+json; charset=utf-8' };
  }
  const source = logoSource(app);
  if (source.kind === 'svg') {
    if (file === STANDALONE_PWA_FILES.svg) return { body: source.text, contentType: 'image/svg+xml' };
    if (file === STANDALONE_PWA_FILES.maskableSvg) return { body: maskableSvg(source), contentType: 'image/svg+xml' };
    return null;
  }
  const layouts: Partial<Record<PwaFile, Parameters<typeof squareIcon>[1]>> = {
    [STANDALONE_PWA_FILES.png192]: { size: 192 },
    [STANDALONE_PWA_FILES.png512]: { size: 512 },
    [STANDALONE_PWA_FILES.maskable192]: { size: 192, inset: MASKABLE_INSET, background: STANDALONE_ICON_PLATE },
    [STANDALONE_PWA_FILES.maskable512]: { size: 512, inset: MASKABLE_INSET, background: STANDALONE_ICON_PLATE },
    // iOS paints a transparent pixel black and rounds the corners itself: a full plate, no inset.
    [STANDALONE_PWA_FILES.apple]: { size: 180, background: STANDALONE_ICON_PLATE },
  };
  const layout = layouts[file];
  if (!layout) return null;
  return { body: new Uint8Array(encodePng(squareIcon(decodePng(source.bytes), layout))), contentType: 'image/png' };
}

/**
 * A drawing served from Timon's origin: an address opened by hand must not run
 * anything, even though the daemon already refused every script in a logo.
 */
const SVG_HEADERS = {
  'content-security-policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'",
  'x-content-type-options': 'nosniff',
};

function json(status: number, error: string): Response {
  return Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });
}

/**
 * The answer to `GET /standalone/<id>/pwa/<file>`.
 *
 * `session` is the browser's session cookie: without one the answer is 401
 * and `loadApps` is never called. `loadApps` reads `GET /api/standalone-apps`
 * with that session (the route relays it); it may throw when the daemon does
 * not answer.
 */
export async function standalonePwaResponse(input: {
  id: string;
  file: string;
  session: string | null | undefined;
  loadApps: () => Promise<Response>;
}): Promise<Response> {
  if (!input.session?.trim()) return json(401, 'unauthenticated');
  if (!isStandaloneAppId(input.id) || !isPwaFile(input.file)) return json(404, 'not_found');
  let res: Response;
  try {
    res = await input.loadApps();
  } catch {
    return json(502, 'daemon_unreachable');
  }
  if (res.status === 401) return json(401, 'unauthenticated');
  if (res.status === 403) return json(403, 'forbidden');
  if (!res.ok) return json(res.status >= 500 ? 502 : 404, res.status >= 500 ? 'daemon_unreachable' : 'not_found');
  const app = standaloneAppIn(await res.json().catch(() => null), input.id);
  if (!app) return json(404, 'not_found');
  let file: PwaBody | null;
  try {
    file = standalonePwaFile(app, input.file);
  } catch {
    // A logo the daemon accepted but this decoder cannot read: no icon rather than an error page.
    file = null;
  }
  if (!file) return json(404, 'not_found');
  const headers: Record<string, string> = {
    'content-type': file.contentType,
    // A person's file: kept by no shared cache, asked again when the app changes.
    'cache-control': 'private, no-cache',
    vary: 'cookie',
    ...(file.contentType === 'image/svg+xml' ? SVG_HEADERS : {}),
  };
  return new Response(file.body, { status: 200, headers });
}
