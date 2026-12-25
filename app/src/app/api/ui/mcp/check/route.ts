import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Tries a server nobody saved: `initialize`, then `tools/list`. */
export async function POST(req: Request): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  // It can take minutes (a package download): leaving the window drops it.
  return proxyJson('POST', '/api/mcp/check', body, { signal: req.signal });
}
