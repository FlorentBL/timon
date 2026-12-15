import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Three logos drawn by a text agent for a plugin the person may install as
 * an app (`POST /api/standalone-apps/logo-drafts`); a person only, checked by
 * the daemon. The agent can take a minute: nothing here cuts it shorter.
 */
export async function POST(req: Request): Promise<Response> {
  const body: unknown = await req.json().catch(() => ({}));
  try {
    return await proxyJson('POST', '/api/standalone-apps/logo-drafts', body);
  } catch {
    return Response.json({ error: 'daemon_unreachable' }, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}
