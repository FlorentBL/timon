/**
 * Same-origin proxy to the person's steps waiting for the signed-in person
 * (`plugins-bundled/kanban/human-step-routes.ts`). Authentication: the session
 * cookie only, as for every `/api/ui` route; the daemon answers 401 without a
 * session and 403 for anything that is not a person's session. The proxy
 * never adds the daemon token.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return proxyJson('GET', '/api/kanban/human-steps');
}
