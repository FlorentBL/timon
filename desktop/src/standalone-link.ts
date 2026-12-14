/**
 * Where a link reaches the shell: the system's `open-url` (macOS), the command
 * line of a first launch, and the one a second launch hands over
 * (`second-instance`; Windows and Linux start Timon's executable with the link
 * as its last argument). Two kinds come in, each with one reader:
 *  - `timon://app/<id>[?window=1]`, a launcher's: `parseStandaloneAppLink`;
 *  - `mailto:…`, once the person made an app their email app
 *    (`standalone-mailto.ts`): `parseMailtoLink`.
 */
import { parseStandaloneAppLink } from './app-install-format.js';

export const STANDALONE_SCHEME = 'timon';
export const MAILTO_SCHEME = 'mailto';

/** `mailto`: the email link to open a new message with, in the app's window. */
export type StandaloneLink = { id: string; window: boolean; mailto?: string };

/** The link a launch or the system hands over. */
export type ShellLink = { kind: 'app'; link: StandaloneLink } | { kind: 'mailto'; link: string };

/**
 * The longest `mailto:` link the shell hands an app: what an address, a
 * subject and a short body take, far under what a command line holds on
 * Windows (32 767 characters). A longer one opens nothing.
 */
export const MAILTO_LINK_MAX = 8 * 1024;

/**
 * A `mailto:` link as the system gives it, or `null`: a string of at most
 * `MAILTO_LINK_MAX` characters, the scheme in any case (written back in lower
 * case), no control character and no space at either end. What it asks
 * (addresses, subject, body) is read by the app, which only opens a message.
 */
export function parseMailtoLink(link: unknown): string | null {
  if (typeof link !== 'string' || link.length > MAILTO_LINK_MAX) return null;
  if (link.slice(0, MAILTO_SCHEME.length + 1).toLowerCase() !== `${MAILTO_SCHEME}:`) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(link) || link.trim() !== link) return null;
  return `${MAILTO_SCHEME}:${link.slice(MAILTO_SCHEME.length + 1)}`;
}

function scheme(arg: unknown): 'app' | 'mailto' | null {
  if (typeof arg !== 'string') return null;
  if (arg.slice(0, STANDALONE_SCHEME.length + 1).toLowerCase() === `${STANDALONE_SCHEME}:`) return 'app';
  if (arg.slice(0, MAILTO_SCHEME.length + 1).toLowerCase() === `${MAILTO_SCHEME}:`) return 'mailto';
  return null;
}

/**
 * The link among the arguments of a launch, or `null`. Every argument that
 * names one of the two schemes counts, whatever its case: one that does not
 * read, or two of them, open nothing (a launch is never guessed). Switches
 * Chromium or the system add around it are ignored.
 */
export function shellLinkFromArgv(argv: readonly unknown[]): ShellLink | null {
  const candidates = argv.filter((arg): arg is string => scheme(arg) !== null);
  if (candidates.length !== 1) return null;
  const [raw] = candidates as [string];
  if (scheme(raw) === 'mailto') {
    const link = parseMailtoLink(raw);
    return link ? { kind: 'mailto', link } : null;
  }
  const link = parseStandaloneAppLink(raw);
  return link ? { kind: 'app', link } : null;
}

/** The same, for a URL the system hands over by event (`open-url`, macOS). */
export function shellLinkFromUrl(url: unknown): ShellLink | null {
  return scheme(url) === null ? null : shellLinkFromArgv([url]);
}

/** The app link among the arguments of a launch, or `null` (a `mailto:` is not one). */
export function standaloneLinkFromArgv(argv: readonly unknown[]): StandaloneLink | null {
  const link = shellLinkFromArgv(argv);
  return link?.kind === 'app' ? link.link : null;
}
