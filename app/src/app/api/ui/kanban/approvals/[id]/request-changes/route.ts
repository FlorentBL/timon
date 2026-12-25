/**
 * Same-origin proxy to a person's decision on a pending approval
 * (`plugins-bundled/kanban/approval-routes.ts`). Authentication: the session
 * cookie only; the daemon accepts a person's session that owns the chain (or
 * a superadmin's) and refuses every token. The proxy never adds the daemon
 * token. A body that is not JSON is refused here and never forwarded.
 */
import { proxyJson } from '@/lib/ui/proxy';
import { readKanbanPipelineBody } from '@/lib/kanban-pipelines-body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await props.params;
  const read = await readKanbanPipelineBody(req);
  if (!read.ok) return read.response;
  return proxyJson('POST', `/api/kanban/approvals/${encodeURIComponent(id)}/request-changes`, read.body);
}
