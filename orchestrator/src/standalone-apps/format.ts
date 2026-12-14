/**
 * The formats of a standalone app, frozen by the contract (docs/PLUGINS.md,
 * "Standalone apps"): a plugin `page` installed as an app of the system,
 * with its own window, name and icon.
 *
 * Everything another part of the product names an app by lives here, once:
 * the id the daemon mints, the link the desktop opens, the route of the
 * window, the identifiers each system groups windows by, the folder of the
 * launchers, and the rules a name must meet to become a file name on
 * Windows, macOS and Linux. The desktop and the web client copy these values;
 * `format.test.ts` pins every one of them, so changing one is a decision.
 */
import { randomInt } from 'node:crypto';

/** An app's id: minted by the daemon, never chosen by a plugin or a person. */
export const STANDALONE_APP_ID_RE = /^app_[a-z0-9]{16}$/;

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

export function isStandaloneAppId(value: unknown): value is string {
  return typeof value === 'string' && STANDALONE_APP_ID_RE.test(value);
}

/** A fresh id, uniformly drawn (`randomInt` rejects the modulo bias). */
export function newStandaloneAppId(): string {
  let id = 'app_';
  for (let i = 0; i < 16; i += 1) id += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  return id;
}

/** The scheme the desktop registers with the system for its links. */
export const STANDALONE_LINK_SCHEME = 'timon';

/**
 * The link that opens an app: `timon://app/<id>`, and `?window=1` to ask for
 * its own window rather than a tab of the main one. `window=1` is the only
 * parameter the link admits.
 */
export function standaloneAppLink(id: string, opts: { window?: boolean } = {}): string {
  if (!isStandaloneAppId(id)) throw new Error('invalid standalone app id');
  return `${STANDALONE_LINK_SCHEME}://app/${id}${opts.window ? '?window=1' : ''}`;
}

/**
 * Reads a link back, or `null` for anything that is not exactly one: another
 * scheme or host, a user, a port, a fragment, a second segment, a parameter
 * other than `window=1`. The desktop reads links the system hands it, which
 * any page or file can produce: nothing loose passes.
 */
export function parseStandaloneAppLink(link: string): { id: string; window: boolean } | null {
  const match = /^timon:\/\/app\/(app_[a-z0-9]{16})(\?window=1)?$/.exec(link);
  if (!match?.[1]) return null;
  return { id: match[1], window: match[2] !== undefined };
}

/** The route of the web client that paints an app's window, without the main layout. */
export function standaloneWindowRoute(id: string): string {
  if (!isStandaloneAppId(id)) throw new Error('invalid standalone app id');
  return `/standalone/${id}`;
}

/** Windows groups an app's windows and its taskbar icon by this id. */
export function windowsAppUserModelId(id: string): string {
  return `com.timon.app.${id}`;
}

/** macOS: the bundle identifier of the app's launcher in the Dock. */
export function macBundleId(id: string): string {
  return `com.timon.app.${id}`;
}

/** Linux: the `WM_CLASS` of the app's windows, matched by its `.desktop` file (`StartupWMClass`). */
export function linuxWmClass(id: string): string {
  return `timon-app-${id}`;
}

/** The folder of the launchers in the system's menu (Start menu, Applications, the launcher). */
export const STANDALONE_LAUNCHER_FOLDER = 'Timon Apps';

/** An app's name: shown by the system, and a file name on each of the three systems. */
export const STANDALONE_APP_NAME_MAX = 64;

/** Names Windows reserves for devices, with or without an extension (`CON`, `nul.txt`, the console's `CONIN$`). */
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** Characters no file name may hold on one of the three systems. */
const FORBIDDEN_NAME_CHARS_RE = /[<>:"/\\|?*]/;

/**
 * The longest name in UTF-8 bytes: macOS writes `<name>.app` and refuses a
 * file name over 255 bytes, which 64 emoji already pass. Room is kept for the
 * extension.
 */
export const STANDALONE_APP_NAME_MAX_BYTES = 240;

/**
 * Control characters, the marks that reverse or isolate the direction of text
 * (a name that reads otherwise than it sorts), the line and paragraph
 * separators, the invisible byte order mark, the two noncharacters a property
 * list cannot carry, and half of a surrogate pair (no file system writes it).
 */
const UNSAFE_NAME_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff\ufffe\uffff]|\p{Cs}/u;

/**
 * Why `name` cannot be an app's name, or `null`. The name becomes the file of
 * a launcher (`<name>.lnk`, `<name>.app`, `<name>.desktop`), so it meets what
 * Windows, macOS and Linux all accept: no `< > : " / \ | ? *`, no control
 * character, no space or dot at either end, not `.`, `..` nor a device name
 * Windows reserves (`CON`, `NUL`, `COM1`…), 1 to 64 characters and at most
 * `STANDALONE_APP_NAME_MAX_BYTES` in UTF-8.
 */
export function standaloneAppNameProblem(name: string): string | null {
  if (name.length === 0) return 'the name is empty';
  if ([...name].length > STANDALONE_APP_NAME_MAX) return `the name is longer than ${STANDALONE_APP_NAME_MAX} characters`;
  if (UNSAFE_NAME_CHARS_RE.test(name)) return 'the name holds a control character';
  if (Buffer.byteLength(name, 'utf8') > STANDALONE_APP_NAME_MAX_BYTES) return `the name is longer than ${STANDALONE_APP_NAME_MAX_BYTES} bytes, too long for a file name`;
  if (FORBIDDEN_NAME_CHARS_RE.test(name)) return 'the name holds a character a file name cannot hold (< > : " / \\ | ? *)';
  if (/^[\s.]|[\s.]$/u.test(name)) return 'the name starts or ends with a space or a dot';
  if (WINDOWS_RESERVED_RE.test(name)) return 'the name is one Windows reserves for a device';
  return null;
}

/** The capabilities a standalone window may ask the desktop for. */
export const STANDALONE_PERMISSIONS = ['notifications', 'badge', 'tray', 'alwaysOnTop'] as const;
export type StandalonePermission = (typeof STANDALONE_PERMISSIONS)[number];

/**
 * `standalone.route` of a manifest: the page the window opens, relative to the
 * plugin's own `route`. `''` is the page itself; otherwise one to six
 * lowercase segments. The shape alone keeps out a leading `/` (so `//host`
 * and `/\host`), a scheme (`:`), a backslash, `.` and `..`, a query, a
 * fragment, `%`, spaces and control characters.
 */
export const STANDALONE_ROUTE_RE = /^(?:[a-z0-9][a-z0-9-]{0,62}(?:\/[a-z0-9][a-z0-9-]{0,62}){0,5})?$/;

/**
 * Bounds of `standalone.minSize`, in pixels: a window smaller than 200 × 150
 * cannot show a page, and one that asks for more than an 8K screen could never
 * be opened at its minimum.
 */
export const STANDALONE_MIN_SIZE = Object.freeze({
  width: Object.freeze({ min: 200, max: 7680 }),
  height: Object.freeze({ min: 150, max: 4320 }),
});

/** The page a standalone window opens: the plugin's `route`, then `standalone.route` under it. */
export function standalonePagePath(pluginRoute: string, standaloneRoute: string): string {
  return standaloneRoute ? `${pluginRoute}/${standaloneRoute}` : pluginRoute;
}
