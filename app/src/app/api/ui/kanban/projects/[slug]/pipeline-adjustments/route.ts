/**
 * Same-origin proxy to a project's adjustments of its Kanban pipelines: the
 * list. Authentication: the session cookie only; the daemon judges the rights
 * (`kanban:read`) and shows only the pipelines the caller sees.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function GET(_req: Request, props: Props): Promise<Response> {
  const { slug } = await props.params;
  return proxyJson('GET', `/api/kanban/projects/${encodeURIComponent(slug)}/pipeline-adjustments`);
}
