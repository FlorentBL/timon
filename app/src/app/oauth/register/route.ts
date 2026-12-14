import { relayToDaemon } from '@/lib/ui/mcp-relay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** An outside MCP client's OAuth step, answered by the daemon (`lib/ui/mcp-relay.ts`). */
export async function POST(req: Request): Promise<Response> {
  return relayToDaemon(req, '/oauth/register');
}
