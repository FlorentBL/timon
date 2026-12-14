import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** What the consent page shows: the daemon checks the request and names the client. */
export async function POST(req: Request): Promise<Response> {
  return proxyJson('POST', '/api/remote-access/authorize/preview', await req.json().catch(() => ({})), { machine: 'local' });
}
