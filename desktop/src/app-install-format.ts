/**
 * The desktop's copy of the standalone-app formats frozen by the daemon
 * (`orchestrator/src/standalone-apps/format.ts`): the two packages are built
 * apart, so the values are repeated here and `app-install-format.test.ts`
 * compares both, value by value and name by name.
 *
 * Only what the launchers and the app windows need: the id they are keyed
 * by, the link they open and its reader, the route a window loads, the
 * identity each system groups an app's windows by, the folder of the Start
 * menu, and the rule a name meets before it becomes a file name.
 */

/** An app's id, minted by the daemon. */
export const STANDALONE_APP_ID_RE = /^app_[a-z0-9]{16}$/;

export function isStandaloneAppId(value: unknown): value is string {
  return typeof value === 'string' && STANDALONE_APP_ID_RE.test(value);
}

/** `timon://app/<id>`, and `?window=1` for a window of its own: what a launcher opens. */
export function standaloneAppLink(id: string, opts: { window?: boolean } = {}): string {
  if (!isStandaloneAppId(id)) throw new Error('invalid standalone app id');
  return `timon://app/${id}${opts.window ? '?window=1' : ''}`;
}

/** The longest link a launcher writes: `timon://app/` + id + `?window=1`. Anything longer is refused unread. */
export const STANDALONE_APP_LINK_MAX = 'timon://app/'.length + 'app_'.length + 16 + '?window=1'.length;

const STANDALONE_APP_LINK_RE = /^timon:\/\/app\/(app_[a-z0-9]{16})(\?window=1)?$/;

/**
 * The one reader of `timon://app/<id>[?window=1]`, wherever the link comes
 * from (the system's `open-url`, the command line of a first launch, the one a
 * second launch hands over): the daemon's rule, plus a bound on the length
 * checked before the expression runs. `null` for anything else: another host,
 * a user or port, a fragment, a second segment, a parameter other than
 * `window=1`, a different case.
 */
export function parseStandaloneAppLink(link: unknown): { id: string; window: boolean } | null {
  if (typeof link !== 'string' || link.length > STANDALONE_APP_LINK_MAX) return null;
  const match = STANDALONE_APP_LINK_RE.exec(link);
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

/** Linux: the `WM_CLASS` of the app's windows, matched by its `.desktop` file (`StartupWMClass`). */
export function linuxWmClass(id: string): string {
  return `timon-app-${id}`;
}

/** The folder of the launchers in the system's menu. */
export const STANDALONE_LAUNCHER_FOLDER = 'Timon Apps';

export const STANDALONE_APP_NAME_MAX = 64;
/** macOS refuses a file name over 255 bytes, and `<name>.app` is one. */
export const STANDALONE_APP_NAME_MAX_BYTES = 240;

const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
const FORBIDDEN_NAME_CHARS_RE = /[<>:"/\\|?*]/;
/** Control characters, direction marks, separators, the byte order mark, two noncharacters, half a surrogate pair. */
const UNSAFE_NAME_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029\ufeff\ufffe\uffff]|\p{Cs}/u;

/** Why `name` cannot be an app's name, or `null`: the daemon's rule, repeated because the name becomes a file here. */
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
