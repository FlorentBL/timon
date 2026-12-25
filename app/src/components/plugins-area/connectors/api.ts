/**
 * The gestures of the Connectors space, over the daemon's own routes: the
 * routes and their access checks are unchanged, the screens only call them.
 * A refusal is thrown with its reason, worded for a person; a key or a header
 * value only ever travels in a request body.
 */
import { apiErrorMessage } from '@/lib/api-error';
import type { McpTransportBody } from '@/lib/mcp-draft';
import { refusalText } from '@/lib/permission-refusal';
import type { AgentRef } from './model';

export async function failureText(response: Response): Promise<string> {
  const body = (await response.json().catch(() => ({}))) as { reason?: string; error?: string };
  // A known code reads translated; otherwise the daemon's `reason` is the more precise sentence.
  return (refusalText(body) ?? apiErrorMessage({ ...body, error: body.reason || body.error }, response.statusText || { status: response.status })).slice(0, 160);
}

async function send<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  if (!response.ok) throw new Error(await failureText(response));
  return await response.json().catch(() => ({})) as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export async function setSettingValue(key: string, value: string): Promise<void> {
  await send('/api/ui/settings', json('PUT', { key, value }));
}

/** `next: 'oauth'` when the publisher's consent is still to be given. */
export function connectApp(slug: string, key?: string): Promise<{ next: 'oauth' | null }> {
  return send(`/api/ui/mcp-apps/${encodeURIComponent(slug)}/connect`, json('POST', key ? { key } : {}));
}

export async function disconnectApp(slug: string): Promise<void> {
  await send(`/api/ui/mcp-apps/${encodeURIComponent(slug)}`, { method: 'DELETE' });
}

/** The consent page of a server. `/apps` is a closed return path of the daemon. */
export async function startSignIn(mcpId: string, returnPath?: '/apps'): Promise<string> {
  const url = `/api/ui/mcp/${encodeURIComponent(mcpId)}/oauth/start`;
  const answer = await send<{ authorize_url?: string }>(url, returnPath ? json('POST', { return_path: returnPath }) : { method: 'POST' });
  if (!answer.authorize_url) throw new Error(apiErrorMessage(answer, { status: 502 }));
  return answer.authorize_url;
}

export async function fetchAgents(): Promise<AgentRef[]> {
  return (await send<{ agents?: AgentRef[] }>('/api/ui/agents')).agents ?? [];
}

type AgentPatch = { mcp_servers?: string[]; excluded_mcp_servers?: string[] };

/**
 * Writes one change per agent of `names`, each through its own config route
 * (its guards, its respawn). The lists are read again just before writing, so a
 * change made meanwhile is kept. Returns the agents that refused, with why.
 */
async function patchAgents(names: readonly string[], change: (agent: AgentRef) => AgentPatch): Promise<string[]> {
  const agents = await fetchAgents();
  const failed: string[] = [];
  for (const agent of agents) {
    if (!names.includes(agent.name)) continue;
    const patch = change(agent);
    if (Object.keys(patch).length === 0) continue;
    try {
      await send(`/api/ui/agents/${encodeURIComponent(agent.name)}/config`, json('PATCH', patch));
    } catch (err) {
      failed.push(`${agent.name}: ${(err as Error).message}`);
    }
  }
  return failed;
}

/** Gives a server to the agents of `chosen` and takes it from the others of `shown`. */
export function assignServer(mcpId: string, shown: readonly string[], chosen: ReadonlySet<string>): Promise<string[]> {
  return patchAgents(shown, (agent) => {
    const list = agent.mcp_servers ?? [];
    const excluded = agent.excluded_mcp_servers ?? [];
    const wants = chosen.has(agent.name);
    const patch: AgentPatch = {};
    if (list.includes(mcpId) !== wants) patch.mcp_servers = wants ? [...list, mcpId] : list.filter((id) => id !== mcpId);
    // An exclusion wins over the list: ticking the agent lifts it.
    if (wants && excluded.includes(mcpId)) patch.excluded_mcp_servers = excluded.filter((id) => id !== mcpId);
    return patch;
  });
}

/** Takes agents out of a server given to all of Timon, or back in. */
export function excludeServer(mcpId: string, names: readonly string[], out: boolean): Promise<string[]> {
  return patchAgents(names, (agent) => {
    const excluded = agent.excluded_mcp_servers ?? [];
    if (excluded.includes(mcpId) === out) return {};
    return { excluded_mcp_servers: out ? [...excluded, mcpId] : excluded.filter((id) => id !== mcpId) };
  });
}

export async function setServerScope(mcpId: string, scope: 'all' | 'agents'): Promise<void> {
  await send(`/api/ui/mcp/${encodeURIComponent(mcpId)}/scope`, json('PUT', { scope }));
}

/** The identifiers already taken on this machine, so that a new server never overwrites one. */
export async function listServerIds(): Promise<string[]> {
  return ((await send<{ servers?: { id: string }[] }>('/api/ui/mcp')).servers ?? []).map((server) => server.id);
}

/** Whether the secrets vault keeps what is typed; `false` when that cannot be read. */
export async function readVault(): Promise<boolean> {
  return send<{ vault?: boolean }>('/api/ui/mcp-apps').then((body) => body.vault === true, () => false);
}

export type CheckedTool = { name: string; title?: string; description?: string };

export type CheckResult =
  | { ok: true; tools: CheckedTool[]; truncated?: boolean }
  | { ok: false; error: { code: string; message: string } };

/** Tries a declaration without saving it: the daemon starts or reaches it and lists its tools. */
export function checkServer(body: { id?: string; transport: McpTransportBody }, signal?: AbortSignal): Promise<CheckResult> {
  return send('/api/ui/mcp/check', { ...json('POST', body), signal });
}

export type ScriptResult =
  | { ok: true; text: string }
  | { ok: false; error: { code: string; message: string } };

/** The text of an install script, which the daemon downloads and never runs. Only its address is sent. */
export function readScript(url: string, signal?: AbortSignal): Promise<ScriptResult> {
  return send('/api/ui/mcp/script', { ...json('POST', { url }), signal });
}

/** A server as `GET /api/mcp/:id` answers it: secret values come masked or not at all. */
export type ServerDetail = {
  id: string;
  name?: string;
  description?: string;
  tools_cache?: string[];
  scope?: 'all' | 'agents';
  transport:
    | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
    | { type: 'http'; url: string; headers?: Record<string, string>; google?: unknown; oauth?: { tokens?: { expires_at?: number; refresh_token?: string } } }
    | { type: 'plugin'; plugin_id: string; path: string }
    | { type: 'external'; claude_key?: string };
};

export function fetchServer(id: string): Promise<ServerDetail> {
  return send(`/api/ui/mcp/${encodeURIComponent(id)}`);
}

export async function saveServer(body: unknown): Promise<void> {
  await send('/api/ui/mcp', json('POST', body));
}

export async function deleteServer(id: string): Promise<void> {
  await send(`/api/ui/mcp/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
