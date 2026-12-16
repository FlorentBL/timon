/**
 * Client side of "Timon in your other tools": the one address an outside MCP
 * client is given, the apps a person approved, and the consent page's calls.
 * The daemon decides everything (`orchestrator/src/remote-mcp/oauth-routes.ts`);
 * this file only types its answers.
 */

const BASE = '/api/ui/remote-access';

export type RemoteAccessAddress = {
  /** The address to paste, `null` when nothing reaches this machine from outside. */
  url: string | null;
  source: 'tailnet' | 'public' | null;
  /** The daemon on this machine, for an app running here. */
  localUrl: string;
  /** Whether this person may publish the machine on the tailnet (`devices/reachable`). */
  canPublish: boolean;
};

export type ConnectedApp = {
  id: string;
  clientName: string;
  redirectHost: string | null;
  createdAt: number;
  lastUsedAt: number | null;
};

export type ConsentPreview = {
  client: { name: string; redirectHost: string | null };
  account: { name: string; email: string };
};

/** A refused authorization: shown, or sent back to the app when `redirect` is set. */
export type ConsentRefusal = { kind: 'refused'; code: string; redirect: string | null } | { kind: 'signed_out' } | { kind: 'failed' };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function readAddress(body: unknown): RemoteAccessAddress | null {
  if (!isRecord(body) || typeof body.localUrl !== 'string') return null;
  const source = body.source === 'tailnet' || body.source === 'public' ? body.source : null;
  return {
    url: typeof body.url === 'string' && body.url ? body.url : null,
    source: typeof body.url === 'string' && body.url ? source : null,
    localUrl: body.localUrl,
    canPublish: body.canPublish === true,
  };
}

export function readConnectedApps(body: unknown): ConnectedApp[] {
  if (!isRecord(body) || !Array.isArray(body.clients)) return [];
  return body.clients.flatMap((row): ConnectedApp[] => {
    if (!isRecord(row) || typeof row.id !== 'string' || typeof row.clientName !== 'string' || typeof row.createdAt !== 'number') return [];
    return [{
      id: row.id,
      clientName: row.clientName,
      redirectHost: typeof row.redirectHost === 'string' ? row.redirectHost : null,
      createdAt: row.createdAt,
      lastUsedAt: typeof row.lastUsedAt === 'number' ? row.lastUsedAt : null,
    }];
  });
}

export async function fetchRemoteAccess(): Promise<RemoteAccessAddress | null> {
  try {
    const r = await fetch(BASE, { cache: 'no-store' });
    return r.ok ? readAddress(await r.json()) : null;
  } catch { return null; }
}

export async function fetchConnectedApps(): Promise<ConnectedApp[] | null> {
  try {
    const r = await fetch(`${BASE}/clients`, { cache: 'no-store' });
    return r.ok ? readConnectedApps(await r.json()) : null;
  } catch { return null; }
}

export async function revokeConnectedApp(id: string): Promise<boolean> {
  try {
    const r = await fetch(`${BASE}/clients/${encodeURIComponent(id)}`, { method: 'DELETE' });
    return r.ok;
  } catch { return false; }
}

/** The authorization request's parameters, as the app put them in the URL. */
export function consentParams(search: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(search)) out[key] = value;
  return out;
}

async function readRefusal(r: Response): Promise<ConsentRefusal> {
  if (r.status === 401) return { kind: 'signed_out' };
  const body: unknown = await r.json().catch(() => null);
  if (r.status === 400 && isRecord(body)) {
    return {
      kind: 'refused',
      code: typeof body.oauth_error === 'string' ? body.oauth_error : '',
      redirect: typeof body.redirect === 'string' ? body.redirect : null,
    };
  }
  return { kind: 'failed' };
}

export async function previewConsent(params: Record<string, string>): Promise<{ ok: true; value: ConsentPreview } | { ok: false; refusal: ConsentRefusal }> {
  try {
    const r = await fetch(`${BASE}/authorize/preview`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params), cache: 'no-store',
    });
    if (!r.ok) return { ok: false, refusal: await readRefusal(r) };
    const body: unknown = await r.json();
    if (!isRecord(body) || !isRecord(body.client) || !isRecord(body.account) || typeof body.client.name !== 'string') {
      return { ok: false, refusal: { kind: 'failed' } };
    }
    return {
      ok: true,
      value: {
        client: { name: body.client.name, redirectHost: typeof body.client.redirectHost === 'string' ? body.client.redirectHost : null },
        account: { name: String(body.account.name ?? ''), email: String(body.account.email ?? '') },
      },
    };
  } catch {
    return { ok: false, refusal: { kind: 'failed' } };
  }
}

/** Where the browser goes next: the app's address, with a code or a refusal. */
export async function decideConsent(params: Record<string, string>, approve: boolean): Promise<{ ok: true; redirect: string } | { ok: false; refusal: ConsentRefusal }> {
  try {
    const r = await fetch(`${BASE}/authorize`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...params, approve }), cache: 'no-store',
    });
    if (!r.ok) return { ok: false, refusal: await readRefusal(r) };
    const body: unknown = await r.json();
    if (!isRecord(body) || typeof body.redirect !== 'string') return { ok: false, refusal: { kind: 'failed' } };
    return { ok: true, redirect: body.redirect };
  } catch {
    return { ok: false, refusal: { kind: 'failed' } };
  }
}
