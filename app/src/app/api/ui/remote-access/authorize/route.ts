import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Allow or deny an outside client: the daemon answers where the browser goes next. */
export async function POST(req: Request): Promise<Response> {
  return proxyJson('POST', '/api/remote-access/authorize', await req.json().catch(() => ({})), { machine: 'local' });
}
