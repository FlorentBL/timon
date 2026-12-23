/**
 * The gestures of the Connectors space, over the daemon's own routes: the
 * routes and their access checks are unchanged, the screens only call them.
 * A refusal is thrown with its reason, worded for a person; a key or a header
 * value only ever travels in a request body.
 */
import { apiErrorMessage } from '@/lib/api-error';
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

/**
 * Gives a server to the agents of `chosen` and takes it from the others of
 * `shown`, each through its own config route (its guards, its respawn). The
 * lists are read again just before writing, so a change made meanwhile is kept.
 * Returns the agents that refused, with why.
 */
export async function assignServer(mcpId: string, shown: readonly string[], chosen: ReadonlySet<string>): Promise<string[]> {
  const agents = await fetchAgents();
  const failed: string[] = [];
  for (const agent of agents) {
    if (!shown.includes(agent.name)) continue;
    const list = agent.mcp_servers ?? [];
    const wants = chosen.has(agent.name);
    if (list.includes(mcpId) === wants) continue;
    const next = wants ? [...list, mcpId] : list.filter((id) => id !== mcpId);
    try {
      await send(`/api/ui/agents/${encodeURIComponent(agent.name)}/config`, json('PATCH', { mcp_servers: next }));
    } catch (err) {
      failed.push(`${agent.name}: ${(err as Error).message}`);
    }
  }
  return failed;
}

/** A server as `GET /api/mcp/:id` answers it: secret values come masked or not at all. */
export type ServerDetail = {
  id: string;
  name?: string;
  description?: string;
  tools_cache?: string[];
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
