/**
 * The allow-list of `/api/ui/marketplace/*` → the daemon's `/api/marketplace/*`
 * (`@timon/marketplace`): the catalog the Discover tab lists, a plugin's and a
 * publisher's page, and the updates. Not a generic pass-through: each path is
 * matched against the catalog's id grammar before anything is relayed, and a
 * query carries only the parameters its route reads. The catalog install
 * itself goes through `/api/ui/plugin-install/catalog`, the gallery's flow.
 *
 * Kept out of the route file: Next refuses any export there but the methods.
 */

const DAEMON = '/api/marketplace';
/** The daemon's grammars (`orchestrator/src/plugins/marketplace/contract.ts`). */
const PLUGIN_ID = /^[a-z0-9-]{3,40}$/;
const HANDLE = /^[a-z0-9-]{3,39}$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/;
const LIST_PARAMS = ['q', 'category', 'channel', 'limit', 'offset'] as const;
const REV = /^[a-f0-9]{16}$/;
/** The daemon keeps at most eight screenshots of a plugin. */
const SCREENSHOT = /^\d$/;

function query(url: URL, names: readonly string[]): string {
  const out = new URLSearchParams();
  for (const name of names) {
    const value = url.searchParams.get(name);
    if (value !== null) out.set(name, value);
  }
  const text = out.toString();
  return text ? `?${text}` : '';
}

/** The daemon path a GET reaches, or `null` for anything off the list. */
export function marketplaceReadPath(path: readonly string[], url: URL): string | null {
  const [head, id, tail, ...rest] = path;
  if (rest.length > 0) return null;
  if (head === undefined) return DAEMON;
  if (head === 'updates' && id === undefined) return `${DAEMON}/updates`;
  if (head === 'publishers' && id !== undefined && tail === undefined) {
    return HANDLE.test(id) ? `${DAEMON}/publishers/${id}` : null;
  }
  if (head !== 'plugins') return null;
  if (id === undefined) return `${DAEMON}/plugins${query(url, LIST_PARAMS)}`;
  if (!PLUGIN_ID.test(id)) return null;
  if (tail === undefined) return `${DAEMON}/plugins/${id}`;
  if (tail === 'versions') return `${DAEMON}/plugins/${id}/versions`;
  if (tail === 'readme') {
    const v = url.searchParams.get('v');
    if (v !== null && !VERSION.test(v)) return null;
    return `${DAEMON}/plugins/${id}/readme${v === null ? '' : `?v=${v}`}`;
  }
  return null;
}

/**
 * The daemon path of an image a GET asks for (bytes, not JSON), or `null` when
 * it asks for none. The request names a plugin, never an address.
 */
export function marketplaceMediaPath(path: readonly string[], url: URL): string | null {
  const [head, id, kind, index, ...rest] = path;
  if (head !== 'plugins' || id === undefined || !PLUGIN_ID.test(id) || rest.length > 0) return null;
  const rev = url.searchParams.get('rev');
  const query = rev !== null && REV.test(rev) ? `?rev=${rev}` : '';
  if ((kind === 'icon' || kind === 'cover') && index === undefined) return `${DAEMON}/plugins/${id}/${kind}${query}`;
  if (kind === 'screenshots' && index !== undefined && SCREENSHOT.test(index)) return `${DAEMON}/plugins/${id}/screenshots/${index}${query}`;
  return null;
}

/** The daemon path a write reaches: the update gestures only. */
export function marketplaceWritePath(method: 'POST' | 'PUT', path: readonly string[]): string | null {
  const [head, id, action, ...rest] = path;
  if (head !== 'updates' || rest.length > 0 || id === undefined) return null;
  if (method === 'POST' && id === 'check' && action === undefined) return `${DAEMON}/updates/check`;
  if (!PLUGIN_ID.test(id)) return null;
  if (method === 'POST' && (action === 'prepare' || action === 'rollback')) return `${DAEMON}/updates/${id}/${action}`;
  if (method === 'PUT' && action === 'auto') return `${DAEMON}/updates/${id}/auto`;
  return null;
}

/** The JSON body of a write; an empty body is `{}`, a malformed one `undefined`. */
export async function marketplaceBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
