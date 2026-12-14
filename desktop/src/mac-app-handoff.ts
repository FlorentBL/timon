/**
 * What Timon and the process of a standalone app say to each other
 * (docs/PLUGINS.md, "Standalone apps"): the process of the app's macOS
 * bundle, or on Linux Timon's executable started for the app
 * (`linux-app-launch.ts`).
 *
 * Timon starts the app's process and writes one handoff on its stdin:
 * the interface's origin, the cookies of that origin (the person's session,
 * shared rather than signed in again), the language, an email link to open.
 * Nothing lands on the disk, and nothing in the arguments or the environment,
 * which other processes can read. A second start of the same app finds the
 * app's lock taken and hands the same object over through Electron's
 * `second-instance` (`additionalData`), read here again.
 *
 * Back the other way, the app asks Timon to show one of its pages with a
 * flag on Timon's own command line (`--timon-route=`), read by `routeFromArgv`.
 */
import { z } from 'zod';
import { parseMailtoLink } from './standalone-link.js';

export const MAC_APP_HANDOFF_VERSION = 1;

/** The largest handoff read from stdin: a few cookies and paths, far below this. */
export const MAC_APP_HANDOFF_MAX_BYTES = 256 * 1024;

const MAX_COOKIES = 64;

const cookieSchema = z.strictObject({
  name: z.string().min(1).max(256).regex(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/),
  // RFC 6265 `cookie-octet`: no quote, comma, semicolon nor backslash.
  value: z.string().max(4096).regex(/^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]*$/),
  path: z.string().max(1024).startsWith('/'),
  secure: z.boolean(),
  httpOnly: z.boolean(),
  sameSite: z.enum(['unspecified', 'no_restriction', 'lax', 'strict']),
});

export type HandoffCookie = z.infer<typeof cookieSchema>;

/** An `http(s)` origin and nothing more: no path, user, query or fragment. */
const originSchema = z.string().max(256).refine((value) => {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
  } catch {
    return false;
  }
});

const absolutePath = z.string().min(2).max(4096).refine((value) => value.startsWith('/') && !value.includes('\u0000'));

const openSchema = z.strictObject({
  v: z.literal(MAC_APP_HANDOFF_VERSION),
  origin: originSchema,
  cookies: z.array(cookieSchema).max(MAX_COOKIES),
  locale: z.string().min(2).max(35).regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/),
  /** The shell's one reader of an email link decides. */
  mailto: z.string().refine((value) => parseMailtoLink(value) === value).optional(),
  /**
   * macOS: Timon itself, for "Open Timon": its bundle and the executable inside it.
   * Linux has no use for it: the app's process is Timon's own executable.
   */
  timon: z.strictObject({ app: absolutePath, executable: absolutePath }).optional(),
});

const quitSchema = z.strictObject({ v: z.literal(MAC_APP_HANDOFF_VERSION), quit: z.literal(true) });
const rereadSchema = z.strictObject({ v: z.literal(MAC_APP_HANDOFF_VERSION), reread: z.literal(true) });

export type MacAppOpenHandoff = z.infer<typeof openSchema>;
export type MacAppHandoff = MacAppOpenHandoff | z.infer<typeof quitSchema> | z.infer<typeof rereadSchema>;

/** The handoff in `value` (stdin's text, or the object a second start passed), or `null`. */
export function parseMacAppHandoff(value: unknown): MacAppHandoff | null {
  let input = value;
  if (typeof value === 'string') {
    if (value.length === 0 || Buffer.byteLength(value) > MAC_APP_HANDOFF_MAX_BYTES) return null;
    try { input = JSON.parse(value) as unknown; } catch { return null; }
  }
  const quit = quitSchema.safeParse(input);
  if (quit.success) return quit.data;
  const reread = rereadSchema.safeParse(input);
  if (reread.success) return reread.data;
  const open = openSchema.safeParse(input);
  return open.success ? open.data : null;
}

export function isQuitHandoff(handoff: MacAppHandoff): handoff is z.infer<typeof quitSchema> {
  return 'quit' in handoff;
}

/** The handoff that asks a running app to quit (an uninstall, a bundle to rebuild). */
export function quitHandoff(): MacAppHandoff {
  return { v: MAC_APP_HANDOFF_VERSION, quit: true };
}

export function isRereadHandoff(handoff: MacAppHandoff): handoff is z.infer<typeof rereadSchema> {
  return 'reread' in handoff;
}

/** The handoff that asks a running app to read its name and logo again: they just changed. */
export function rereadHandoff(): MacAppHandoff {
  return { v: MAC_APP_HANDOFF_VERSION, reread: true };
}

/** The slice of an Electron cookie the handoff carries. */
export interface CookieLike {
  name: string;
  value: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  sameSite?: string;
}

/**
 * The cookies of the interface's origin, as the handoff carries them. Never
 * an expiry: the app's process keeps them for its run only, and a cookie the
 * handoff cannot carry (a name or value outside the cookie grammar) is left out.
 */
export function handoffCookies(cookies: readonly CookieLike[]): HandoffCookie[] {
  const out: HandoffCookie[] = [];
  for (const cookie of cookies) {
    const sameSite = cookie.sameSite === 'lax' || cookie.sameSite === 'strict' || cookie.sameSite === 'no_restriction' ? cookie.sameSite : 'unspecified';
    const parsed = cookieSchema.safeParse({
      name: cookie.name, value: cookie.value, path: cookie.path || '/', secure: cookie.secure === true, httpOnly: cookie.httpOnly === true, sameSite,
    });
    if (parsed.success) out.push(parsed.data);
    if (out.length === MAX_COOKIES) break;
  }
  return out;
}

/** How Timon is asked to open one of its pages, on its command line. */
export const TIMON_ROUTE_FLAG = '--timon-route=';

const ROUTE_MAX = 2048;

/** `--timon-route=<path>` for `route`, or `null` for anything but a path of the interface. */
export function routeArg(route: string): string | null {
  return isRoute(route) ? `${TIMON_ROUTE_FLAG}${route}` : null;
}

/** The route a launch of Timon asks for, or `null`. The caller still checks it against the interface's origin. */
export function routeFromArgv(argv: readonly string[]): string | null {
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg.startsWith(TIMON_ROUTE_FLAG)) continue;
    const route = arg.slice(TIMON_ROUTE_FLAG.length);
    return isRoute(route) ? route : null;
  }
  return null;
}

function isRoute(route: string): boolean {
  return route.length > 0 && route.length <= ROUTE_MAX && route.startsWith('/') && !route.startsWith('//')
    && !route.includes('\\') && !/[\u0000-\u001f\u007f]/.test(route);
}
