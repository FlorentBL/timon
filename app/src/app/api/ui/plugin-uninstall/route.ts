/**
 * `/api/ui/plugin-uninstall` → the daemon's `/api/plugins/-/uninstall`, and
 * `preview/` beside it. An allow-list of those two steps, not a pass-through.
 *
 * Auth: the `timon_session` cookie only (`proxyJson`). The daemon admits a
 * superadmin SESSION and nothing else; the daemon token never travels here,
 * and would be refused if it did. The body is checked again by the daemon:
 * this hop only refuses what is not JSON.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'invalid-body' }, { status: 400 });
  }
  return proxyJson('POST', '/api/plugins/-/uninstall', body);
}
