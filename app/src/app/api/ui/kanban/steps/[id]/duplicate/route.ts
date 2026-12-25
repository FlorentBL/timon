/**
 * Same-origin proxy to the duplication of a Kanban step template, a built-in
 * included. Authentication: the session cookie only; the daemon requires
 * `kanban-pipelines:manage` and refuses a mission.
 */
import { proxyJson } from '@/lib/ui/proxy';
import { readKanbanPipelineBody } from '@/lib/kanban-pipelines-body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await props.params;
  const read = await readKanbanPipelineBody(req);
  if (!read.ok) return read.response;
  return proxyJson('POST', `/api/kanban/steps/${encodeURIComponent(id)}/duplicate`, read.body);
}
