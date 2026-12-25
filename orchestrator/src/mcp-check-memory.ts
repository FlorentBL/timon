/**
 * What the daemon's own checks have just reached. A server saved right after
 * its check is then connected at once, without trying it a second time (a
 * package runner would download the server again). Only what the daemon saw:
 * no caller states that a server works. Digests in memory, values never kept.
 */
import { createHash } from 'node:crypto';
import type { McpHttpConfig, McpStdioConfig } from './mcp.js';

const KEPT_MS = 10 * 60_000;
const reached = new Map<string, number>();

/** The same target with the same values, whatever the order of its keys. */
function digest(transport: McpStdioConfig | McpHttpConfig): string {
  const sorted = (record: Record<string, string> = {}) => Object.entries(record).sort(([a], [b]) => a.localeCompare(b));
  const shape = transport.type === 'http'
    ? ['http', transport.url, sorted(transport.headers)]
    : ['stdio', transport.command, transport.args ?? [], sorted(transport.env)];
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex');
}

export function noteCheck(transport: McpStdioConfig | McpHttpConfig, ok: boolean): void {
  const now = Date.now();
  for (const [key, at] of reached) if (now - at > KEPT_MS) reached.delete(key);
  if (ok) reached.set(digest(transport), now);
  else reached.delete(digest(transport));
}

export function justReached(transport: McpStdioConfig | McpHttpConfig): boolean {
  const at = reached.get(digest(transport));
  return at !== undefined && Date.now() - at <= KEPT_MS;
}
