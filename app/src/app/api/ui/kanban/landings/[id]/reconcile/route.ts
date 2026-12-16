/**
 * Same-origin proxy to reconcile a job's integration branch with a pull
 * request opened or merged directly on the forge. Nothing from the browser
 * body is forwarded: the daemon checks the session, `projects:manage` and the
 * project's forge configuration before changing the integration row.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_req: Request, props: Ctx): Promise<Response> {
  const params = await props.params;
  return proxyJson('POST', `/api/kanban/landings/${encodeURIComponent(params.id)}/reconcile`, {});
}
