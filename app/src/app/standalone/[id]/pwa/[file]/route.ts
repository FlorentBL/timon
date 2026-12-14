/**
 * `GET /standalone/<id>/pwa/<file>`: the web manifest of a standalone app and
 * its home-screen icons (`lib/standalone-pwa.ts`).
 *
 * Authentication: a person's session cookie, relayed as is to the daemon,
 * which reads that person's apps. No cookie is a 401 answered here, before
 * the daemon is asked; the daemon token is never read. The page names the
 * manifest with `crossorigin="use-credentials"`, without which a browser
 * fetches it with no cookie at all.
 */
import { cookies } from 'next/headers';
import { standalonePwaResponse } from '@/lib/standalone-pwa';
import { SESSION_COOKIE } from '@/lib/ui/proxy-auth';
import { fetchForRender } from '@/lib/ui/server-workspace';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string; file: string }> };

export async function GET(_req: Request, props: Params): Promise<Response> {
  const { id, file } = await props.params;
  const session = (await cookies()).get(SESSION_COOKIE)?.value;
  return standalonePwaResponse({ id, file, session, loadApps: () => fetchForRender('/api/standalone-apps') });
}
