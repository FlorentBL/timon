import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// The Google connector's accounts (`@timon/google-connector`): the daemon checks the session and `mcp:manage`.
export async function GET(): Promise<Response> {
  return proxyJson('GET', '/api/google/accounts');
}

export async function POST(req: Request): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  return proxyJson('POST', '/api/google/accounts', body);
}
