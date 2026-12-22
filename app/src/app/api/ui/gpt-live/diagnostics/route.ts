/**
 * Same-origin proxy for the voice call's playback report: numbers and fixed
 * words the daemon writes in its log.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  return proxyJson('POST', '/api/gpt-live/diagnostics', body);
}
