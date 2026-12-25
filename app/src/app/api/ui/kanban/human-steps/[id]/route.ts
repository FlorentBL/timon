/**
 * Same-origin proxy to one person's step and its form
 * (`plugins-bundled/kanban/human-step-routes.ts`). Authentication: the session
 * cookie only; the daemon shows it to its assignee's session (or a
 * superadmin's) and refuses every token. The proxy never adds the daemon
 * token.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await props.params;
  return proxyJson('GET', `/api/kanban/human-steps/${encodeURIComponent(id)}`);
}
