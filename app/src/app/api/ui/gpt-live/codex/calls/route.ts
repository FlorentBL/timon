/**
 * Same-origin proxy for a voice call opened through the Codex CLI: the
 * browser's SDP offer goes to the daemon, which holds the call.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  return proxyJson('POST', '/api/gpt-live/codex/calls', body);
}
