import { relayToDaemon } from '@/lib/ui/mcp-relay';
import { relayDaemonPath } from '@/lib/ui/mcp-client-paths';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ path?: string[] }> };

/**
 * The MCP endpoint and its OAuth metadata on the web app's address. `/mcp`
 * is also the MCP page of the app: the proxy (`src/proxy.ts`) rewrites here
 * every request to it that is not a browser opening the page, and the
 * `/.well-known/oauth-*` paths a client derives from it.
 */
async function handle(req: Request, props: Params): Promise<Response> {
  const { path } = await props.params;
  const target = relayDaemonPath(path ?? []);
  if (!target) return Response.json({ error: 'not_found' }, { status: 404 });
  if (target !== '/mcp' && req.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } });
  return relayToDaemon(req, target);
}

export { handle as GET, handle as POST, handle as DELETE };
