/**
 * Same-origin proxy to the closing of a person's step with its form
 * (`plugins-bundled/kanban/human-step-routes.ts`). Authentication: the session
 * cookie only; the daemon accepts the step's assignee's session (or a
 * superadmin's) and refuses every token. The proxy never adds the daemon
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
  return proxyJson('POST', `/api/kanban/human-steps/${encodeURIComponent(id)}/close`, read.body);
}
