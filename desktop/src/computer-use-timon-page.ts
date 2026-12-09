/**
 * Whether a window shows a Timon page, read from its title alone.
 *
 * Only a person approves a card (`computer_use_propose`, `terminal_propose`) or a permission, and the
 * app trusts the session cookie for it. A click the desktop injects into a browser that holds that
 * session is indistinguishable from the person's, so an agent's mouse and keyboard are refused on
 * any window showing Timon: the desktop app itself, or a Timon page in any browser.
 *
 * The desktop app's own windows are recognised first by their owning process (the service is given
 * the app's pids): a title can change, the process that drew the window cannot. The title stays the
 * net for what the process cannot tell (a Timon page in a browser, a pid the system did not give).
 *
 * Three signs in a title, any one is enough:
 * - the title starts with the product name: every Timon page is titled "Timon beta - Agentic
 *   Workstation" (plus " DEV"), and browsers append their own name after it;
 * - the title ends with " — Timon", the desktop window once it names its machine ("Office VPS — Timon",
 *   `windowTitle` in window-machine.ts);
 * - the title carries the host and port of an app of this home, as browsers print it while a page
 *   has no title yet ("127.0.0.1:3110/chat").
 *
 * Pure: the three systems only differ in how the title and the pid are read (computer-use-windows.ts).
 */

/** The product name a Timon page title starts with. Case matters: "timon — Visual Studio Code" is a folder. */
const PRODUCT = 'Timon';
/** How the desktop window ends its title once it names its machine: an em dash, as `windowTitle` writes it. */
const MACHINE_SUFFIX = ` \u2014 ${PRODUCT}`;

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1', '0.0.0.0']);

/**
 * The `host:port` spellings a browser may print for these origins, lower case. A loopback origin is
 * also reachable as localhost, 127.0.0.1 and [::1]. An origin on a default port is kept as its bare
 * host only when that host is not a loopback one: "localhost" alone would match any local page.
 */
export function originMarkers(origins: readonly string[]): string[] {
  const markers = new Set<string>();
  for (const origin of origins) {
    let url: URL;
    try { url = new URL(origin); } catch { continue; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
    const host = url.hostname.toLowerCase();
    if (!host) continue;
    if (!url.port) {
      if (!LOOPBACK.has(host)) markers.add(host);
      continue;
    }
    const hosts = LOOPBACK.has(host) ? ['localhost', '127.0.0.1', '[::1]'] : [host];
    for (const name of hosts) markers.add(`${name}:${url.port}`);
  }
  return [...markers];
}

/** `marker` stands as a whole in `text`: no host character before it, no digit after (":3010" is not ":30100"). */
function containsWhole(text: string, marker: string): boolean {
  for (let at = text.indexOf(marker); at !== -1; at = text.indexOf(marker, at + 1)) {
    const before = at === 0 ? '' : text[at - 1]!;
    const after = text[at + marker.length] ?? '';
    if (!/[a-z0-9.-]/.test(before) && !/[0-9]/.test(after)) return true;
  }
  return false;
}

/** Whether `pid` is one of the desktop app's own processes: its windows are Timon's whatever their title. */
export function isOwnProcess(pid: number | undefined, own: readonly number[]): boolean {
  return pid !== undefined && Number.isInteger(pid) && pid > 0 && own.includes(pid);
}

/** The bundle identifiers of the desktop app and its helpers: `com.timon.desktop`, `com.timon.desktop.computer-use`. */
const OWN_BUNDLE_PREFIX = 'com.timon.desktop';

/**
 * Whether an application is Timon itself: the desktop app or one of its helpers, by bundle identifier
 * (`ownBundle` is the running app's, which a development build changes), by name, or by a process the app owns.
 * An agent never opens it: Timon is where only a person approves a card or a permission.
 */
export function isTimonApp(
  app: { name?: string; bundle?: string; exe?: string }, pid: number | undefined, own: readonly number[], ownBundle: string | null = null,
): boolean {
  if (isOwnProcess(pid, own)) return true;
  const bundle = (app.bundle ?? '').trim().toLowerCase();
  if (bundle && (bundle === OWN_BUNDLE_PREFIX || bundle.startsWith(`${OWN_BUNDLE_PREFIX}.`) || bundle === ownBundle?.trim().toLowerCase())) return true;
  // "Timon", "Timon Beta", "Timon Computer Use": the product name, then nothing or a space.
  return [app.name, app.exe].some((name) => !!name && new RegExp(`^${PRODUCT}(?:$|\\s)`).test(name.trim()));
}

/**
 * Whether a window titled `title` shows a Timon page. `origins` are the apps of this home
 * (`http://127.0.0.1:3110`). An empty title tells nothing and is not one.
 */
export function isTimonPage(title: string, origins: readonly string[] = []): boolean {
  // A leading unread counter "(3) " or a marker such as "● " does not change what the page is.
  const bare = title.trim().replace(/^(?:\(\d+\)|[^\p{L}\p{N}])+/u, '');
  if (bare.startsWith(PRODUCT) && !/^[\p{L}\p{N}_]/u.test(bare.slice(PRODUCT.length))) return true;
  if (title.trim().endsWith(MACHINE_SUFFIX)) return true;
  const lower = title.toLowerCase();
  return originMarkers(origins).some((marker) => containsWhole(lower, marker));
}
