/**
 * "Install as app" (docs/PLUGINS.md, "Standalone apps"), without React: what
 * the dialog of a plugin's sheet reads of `GET /api/standalone-apps`, the
 * rules of a name and of a logo checked before anything is sent, the initial
 * badge, and the calls to the daemon and to the desktop.
 *
 * The rules are copies of the daemon's (`orchestrator/src/standalone-apps/
 * format.ts` and `logo.ts`), pinned by `standalone-install.test.ts`: the
 * dialog says what is wrong while the person types, and the daemon still
 * checks everything it receives.
 */
import type {
  StandaloneInstallOutcome, StandaloneLauncherState, StandaloneUninstallOutcome,
} from './desktop';
import { STANDALONE_APPS_API, isStandaloneAppId } from './standalone-app';

/** A plugin the person may install as an app, as the daemon lists it. */
export type EligibleStandalonePlugin = {
  pluginId: string;
  label: string;
  defaultName: string;
  /** The plugin's own icon as a checked `data:` URL, or `null` when its package has none that passes. */
  icon: string | null;
};

/** An app the person installed. */
export type InstalledStandaloneApp = {
  id: string;
  pluginId: string;
  name: string;
  logo: string | null;
  available: boolean;
};

/** What the dialog of one plugin needs: whether it offers an app, the app if installed, the names already taken. */
export type StandaloneInstallView = {
  eligible: EligibleStandalonePlugin | null;
  app: InstalledStandaloneApp | null;
  /** Names of the person's OTHER apps: a name must differ from each, letter case aside. */
  takenNames: string[];
};

const LOGO_URL_RE = /^data:image\/(?:png|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function logoOf(value: unknown): string | null {
  return typeof value === 'string' && LOGO_URL_RE.test(value) ? value : null;
}

/** Reads a `GET /api/standalone-apps` answer for plugin `pluginId`. */
export function readStandaloneInstallView(body: unknown, pluginId: string): StandaloneInstallView {
  const root = record(body);
  const eligibleRaw = (Array.isArray(root?.eligible) ? root.eligible : []).map(record).find((p) => p?.pluginId === pluginId) ?? null;
  const eligible: EligibleStandalonePlugin | null = eligibleRaw && typeof eligibleRaw.defaultName === 'string'
    ? {
      pluginId,
      label: typeof eligibleRaw.label === 'string' ? eligibleRaw.label : pluginId,
      defaultName: eligibleRaw.defaultName,
      icon: logoOf(eligibleRaw.icon),
    }
    : null;
  const apps = (Array.isArray(root?.apps) ? root.apps : []).map(record).flatMap((raw): InstalledStandaloneApp[] => {
    if (!raw || !isStandaloneAppId(raw.id) || typeof raw.pluginId !== 'string' || typeof raw.name !== 'string') return [];
    return [{ id: raw.id, pluginId: raw.pluginId, name: raw.name, logo: logoOf(raw.logo), available: raw.available === true }];
  });
  const app = apps.find((a) => a.pluginId === pluginId) ?? null;
  return { eligible, app, takenNames: apps.filter((a) => a !== app).map((a) => a.name) };
}

/** An app's name: shown by the system, and a file name on each of the three systems. */
export const STANDALONE_APP_NAME_MAX = 64;
/** macOS refuses a file name over 255 bytes, and `<name>.app` is one. */
export const STANDALONE_APP_NAME_MAX_BYTES = 240;

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const FORBIDDEN_NAME_CHARS_RE = /[<>:"/\\|?*]/;
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff\ufffe\uffff]|\p{Cs}/u;

export type StandaloneNameProblem = 'empty' | 'too_long' | 'too_long_bytes' | 'control' | 'forbidden_char' | 'edge' | 'reserved' | 'taken';

/** Two names a launcher folder would mix up: Windows and macOS disks ignore letter case. */
export function sameAppName(a: string, b: string): boolean {
  return a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
}

/** Why `name` cannot be the app's name, or `null`: the daemon's rules, then the person's other apps. */
export function standaloneNameProblem(name: string, takenNames: readonly string[] = []): StandaloneNameProblem | null {
  if (name.length === 0) return 'empty';
  if ([...name].length > STANDALONE_APP_NAME_MAX) return 'too_long';
  if (UNSAFE_NAME_CHARS_RE.test(name)) return 'control';
  if (new TextEncoder().encode(name).length > STANDALONE_APP_NAME_MAX_BYTES) return 'too_long_bytes';
  if (FORBIDDEN_NAME_CHARS_RE.test(name)) return 'forbidden_char';
  if (/^[\s.]|[\s.]$/u.test(name)) return 'edge';
  if (WINDOWS_RESERVED_RE.test(name)) return 'reserved';
  if (takenNames.some((taken) => sameAppName(taken, name))) return 'taken';
  return null;
}

/** Bound on an imported logo: an icon, not a picture. */
export const STANDALONE_LOGO_MAX_BYTES = 256 * 1024;
/** Sides of a PNG logo, in pixels. */
export const STANDALONE_PNG_SIDE = Object.freeze({ min: 16, max: 2048 });

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const SVG_REFUSED: readonly RegExp[] = [
  /<!DOCTYPE|<!ENTITY/i,
  /<\s*(script|foreignObject|iframe|embed|object|audio|video|handler|listener)\b/i,
  /\son[a-z]+\s*=/i,
  /javascript:/i,
  /(?:xlink:)?href\s*=\s*["']\s*(?!#)/i,
  /url\(\s*['"]?\s*(?!#)/i,
  /attributeName\s*=\s*["']\s*(?:[\w-]+:)?href\b/i,
  /image-set\s*\(/i,
  /@import/i,
];

export type LogoFileProblem = 'empty' | 'too_large' | 'not_image' | 'png_size' | 'svg_refused';

export type LogoFileResult =
  | { ok: true; dataUrl: string; type: 'png' | 'svg' }
  | { ok: false; problem: LogoFileProblem };

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * An imported file as a logo, its type read from its content and never from
 * its name or the type the browser guessed: a PNG by its signature and a
 * header of 16 to 2048 pixels a side, an SVG by its text and the same
 * refusals as the daemon (script, events, foreign content, entities,
 * references out of the document).
 */
export function readLogoBytes(bytes: Uint8Array): LogoFileResult {
  if (bytes.length === 0) return { ok: false, problem: 'empty' };
  if (bytes.length > STANDALONE_LOGO_MAX_BYTES) return { ok: false, problem: 'too_large' };
  if (PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) {
    const header = String.fromCharCode(...bytes.subarray(12, 16));
    if (bytes.length < 24 || header !== 'IHDR') return { ok: false, problem: 'not_image' };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16);
    const height = view.getUint32(20);
    const { min, max } = STANDALONE_PNG_SIDE;
    if (width < min || height < min || width > max || height > max) return { ok: false, problem: 'png_size' };
    return { ok: true, type: 'png', dataUrl: `data:image/png;base64,${bytesToBase64(bytes)}` };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, problem: 'not_image' };
  }
  if (!/^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) return { ok: false, problem: 'not_image' };
  if (SVG_REFUSED.some((re) => re.test(text))) return { ok: false, problem: 'svg_refused' };
  return { ok: true, type: 'svg', dataUrl: `data:image/svg+xml;base64,${bytesToBase64(bytes)}` };
}

/** Reads a picked file; its size is checked before a byte is read. */
export async function readLogoFile(file: Pick<File, 'size' | 'arrayBuffer'>): Promise<LogoFileResult> {
  if (file.size > STANDALONE_LOGO_MAX_BYTES) return { ok: false, problem: 'too_large' };
  return readLogoBytes(new Uint8Array(await file.arrayBuffer()));
}

/** Colours of the initial badge, the desktop's own (`desktop/src/app-icons.ts`). */
export const BADGE_COLOURS = Object.freeze(['#2563eb', '#7c3aed', '#c026d3', '#db2777', '#dc2626', '#ea580c', '#16a34a', '#0d9488', '#0891b2', '#4f46e5']);

export function badgeColour(seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) hash = Math.imul(hash ^ seed.charCodeAt(i), 0x01000193) >>> 0;
  return BADGE_COLOURS[hash % BADGE_COLOURS.length] ?? '#2563eb';
}

export function initialOf(name: string): string {
  const trimmed = name.trim();
  // The first code point, not the first grapheme: an initial on a badge never needs a combining sequence.
  const first = Array.from(trimmed)[0];
  return first === undefined ? '?' : first.toLocaleUpperCase();
}

const XML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

/** The initial badge as a logo: a coloured disc with the name's initial, drawn as the desktop draws its fallback. */
export function badgeLogo(name: string, seed: string): string {
  const letter = initialOf(name).replace(/[&<>"']/g, (c) => XML_ESCAPES[c] ?? c);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">'
    + `<circle cx="512" cy="512" r="448" fill="${badgeColour(seed)}"/>`
    + '<text x="512" y="512" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-size="520" font-weight="600"'
    + ` font-family="system-ui, -apple-system, 'Segoe UI', Ubuntu, Cantarell, 'Noto Sans', sans-serif">${letter}</text></svg>`;
  return `data:image/svg+xml;base64,${bytesToBase64(new TextEncoder().encode(svg))}`;
}

/** The styles the agent may be asked for (`LOGO_DRAFT_STYLES` of the daemon). */
export const LOGO_DRAFT_STYLES = ['flat', 'outline', 'gradient', 'monogram'] as const;
export type LogoDraftStyle = (typeof LOGO_DRAFT_STYLES)[number];
export const LOGO_DRAFT_DESCRIPTION_MAX = 300;

/**
 * The logo the person picked:
 *  - `current`: the installed app's, untouched;
 *  - `plugin`: the plugin's own icon (sent as `null`, the daemon reads it again);
 *  - `generated` / `upload`: a checked `data:` URL;
 *  - `badge`: the initial badge, drawn from the name at the time of sending.
 */
export type LogoChoice =
  | { kind: 'current' }
  | { kind: 'plugin' }
  | { kind: 'generated'; dataUrl: string }
  | { kind: 'upload'; dataUrl: string }
  | { kind: 'badge' };

/** The image a choice shows, or `null` when it has none (a plugin without icon). */
export function logoChoiceImage(choice: LogoChoice, ctx: { name: string; seed: string; app: InstalledStandaloneApp | null; pluginIcon: string | null }): string | null {
  switch (choice.kind) {
    case 'current': return ctx.app?.logo ?? null;
    case 'plugin': return ctx.pluginIcon;
    // No draft drawn yet: nothing to show, the caller falls back to the badge.
    case 'generated':
    case 'upload': return choice.dataUrl || null;
    case 'badge': return badgeLogo(ctx.name || '?', ctx.seed);
  }
}

/** What goes in the body for this choice: `undefined` = unchanged, `null` = the plugin's icon, else the `data:` URL. */
export function logoChoiceBody(choice: LogoChoice, name: string, seed: string): string | null | undefined {
  switch (choice.kind) {
    case 'current': return undefined;
    case 'plugin': return null;
    case 'generated':
    case 'upload': return choice.dataUrl;
    case 'badge': return badgeLogo(name, seed);
  }
}

/** The bridge of this computer's desktop, or `null` in a browser (or an older desktop). */
export type StandaloneDesktop = NonNullable<NonNullable<Window['timonDesktop']>['standaloneApps']>;

export function standaloneDesktop(): StandaloneDesktop | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.timonDesktop?.standaloneApps;
  return bridge && typeof bridge.state === 'function' && typeof bridge.install === 'function' ? bridge : null;
}

/** An answer of the daemon: the body on success, or the body of the refusal with its status. */
export type DaemonAnswer<T> = { ok: true; body: T } | { ok: false; status: number; body: unknown };

async function send<T>(method: string, path: string, body?: unknown, fetchImpl: typeof fetch = fetch): Promise<DaemonAnswer<T>> {
  let res: Response;
  try {
    res = await fetchImpl(path, {
      method,
      cache: 'no-store',
      headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    return { ok: false, status: 0, body: { error: 'daemon_unreachable' } };
  }
  const parsed: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  return res.ok ? { ok: true, body: parsed as T } : { ok: false, status: res.status, body: parsed };
}

export const standaloneApi = {
  list: (fetchImpl?: typeof fetch) => send<unknown>('GET', STANDALONE_APPS_API, undefined, fetchImpl),
  create: (body: { pluginId: string; name: string; logo?: string | null }, fetchImpl?: typeof fetch) =>
    send<{ id: string }>('POST', STANDALONE_APPS_API, body, fetchImpl),
  update: (id: string, body: { name?: string; logo?: string | null }, fetchImpl?: typeof fetch) =>
    send<{ id: string }>('PATCH', `${STANDALONE_APPS_API}/${id}`, body, fetchImpl),
  remove: (id: string, fetchImpl?: typeof fetch) => send<null>('DELETE', `${STANDALONE_APPS_API}/${id}`, undefined, fetchImpl),
  logoDrafts: (body: { pluginId: string; name?: string; description?: string; style?: LogoDraftStyle }, fetchImpl?: typeof fetch) =>
    send<{ drafts: string[] }>('POST', `${STANDALONE_APPS_API}/logo-drafts`, body, fetchImpl),
};

/** The drafts of an answer, each one checked again as a logo the dialog may show. */
export function readLogoDrafts(body: unknown): string[] {
  const drafts = record(body)?.drafts;
  return Array.isArray(drafts) ? drafts.filter((d): d is string => typeof d === 'string' && LOGO_URL_RE.test(d)).slice(0, 3) : [];
}

/**
 * The launcher line the dialog shows:
 *  - `browser`: no desktop here, nothing to install from this page;
 *  - `mobile`: a phone's browser: the app goes on its home screen, from its own window (`lib/home-screen.ts`);
 *  - `unsupported`: this desktop writes no launcher on this system yet;
 *  - `none`: not installed; `installed`: launchers in place; `missing`: one was removed by hand.
 */
export type LauncherLine = 'browser' | 'mobile' | 'unsupported' | 'none' | 'installed' | 'missing';

export function launcherLine(
  desktop: boolean,
  state: StandaloneLauncherState | null,
  app: InstalledStandaloneApp | null,
  mobile = false,
): LauncherLine {
  if (!desktop) return mobile ? 'mobile' : 'browser';
  if (state && !state.supported) return 'unsupported';
  if (!app || !state?.installed) return 'none';
  return state.launcherMissing ? 'missing' : 'installed';
}

/**
 * The dialog's one main action:
 *  - `install`: no app yet; it records the app, then writes its launcher on this computer when it can;
 *  - `installHere`: the account has the app (installed from another computer, or a launcher that failed), this computer has no launcher;
 *  - `open`: nothing left to install here.
 */
export type StandalonePrimary = 'install' | 'installHere' | 'open';

export function standalonePrimary(line: LauncherLine, app: InstalledStandaloneApp | null): StandalonePrimary {
  if (!app) return 'install';
  return line === 'none' ? 'installHere' : 'open';
}

/** A desktop outcome that did not install, as the key of its message; `null` when it installed. */
export function installOutcomeProblem(outcome: StandaloneInstallOutcome | StandaloneUninstallOutcome): string | null {
  if (outcome.status === 'installed' || outcome.status === 'uninstalled') return null;
  if (outcome.status === 'unsupported') return 'pluginsPage.standalone.error.unsupported';
  if (outcome.status === 'unknown_app') return 'pluginsPage.standalone.error.unknownApp';
  if (outcome.code === 'launcher_conflict') return 'pluginsPage.standalone.error.conflict';
  return 'pluginsPage.standalone.error.failed';
}
