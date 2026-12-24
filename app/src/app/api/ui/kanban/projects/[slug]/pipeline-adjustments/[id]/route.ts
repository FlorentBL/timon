/**
 * Same-origin proxy to a project's adjustment of one Kanban pipeline: read,
 * replace, reset. Authentication: the session cookie only; the daemon judges
 * the rights (`kanban:read` to read; `kanban-pipelines:manage` and
 * `projects:manage` to write, never a mission).
 */
import { proxyJson } from '@/lib/ui/proxy';
import { readKanbanPipelineBody } from '@/lib/kanban-pipelines-body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string; id: string }> };

async function pathOf(props: Props): Promise<string> {
  const { slug, id } = await props.params;
  return `/api/kanban/projects/${encodeURIComponent(slug)}/pipeline-adjustments/${encodeURIComponent(id)}`;
}

export async function GET(_req: Request, props: Props): Promise<Response> {
  return proxyJson('GET', await pathOf(props));
}

export async function PUT(req: Request, props: Props): Promise<Response> {
  const read = await readKanbanPipelineBody(req);
  if (!read.ok) return read.response;
  return proxyJson('PUT', await pathOf(props), read.body);
}

export async function DELETE(_req: Request, props: Props): Promise<Response> {
  return proxyJson('DELETE', await pathOf(props));
}
