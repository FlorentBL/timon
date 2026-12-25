/**
 * Same-origin proxy to one Kanban step template: read (its latest version, or
 * `?version=N`), change (with the version it starts from), delete.
 * Authentication: the session cookie only; the daemon judges the rights
 * (`kanban:read`, `kanban-pipelines:manage`) and the owner rules, a template
 * someone else owns answering 404.
 */
import { proxyJson } from '@/lib/ui/proxy';
import { readKanbanPipelineBody } from '@/lib/kanban-pipelines-body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ id: string }> };

/** A version number as the daemon reads one; anything else is not forwarded. */
const VERSION = /^[1-9][0-9]{0,8}$/;

export async function GET(req: Request, props: Props): Promise<Response> {
  const { id } = await props.params;
  const version = new URL(req.url).searchParams.get('version');
  const query = version && VERSION.test(version) ? `?version=${version}` : '';
  return proxyJson('GET', `/api/kanban/steps/${encodeURIComponent(id)}${query}`);
}

export async function PATCH(req: Request, props: Props): Promise<Response> {
  const { id } = await props.params;
  const read = await readKanbanPipelineBody(req);
  if (!read.ok) return read.response;
  return proxyJson('PATCH', `/api/kanban/steps/${encodeURIComponent(id)}`, read.body);
}

export async function DELETE(_req: Request, props: Props): Promise<Response> {
  const { id } = await props.params;
  return proxyJson('DELETE', `/api/kanban/steps/${encodeURIComponent(id)}`);
}
