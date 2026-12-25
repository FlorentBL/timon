/**
 * Same-origin proxy to the Kanban pipelines of the signed-in account
 * (`plugins-bundled/kanban/kanban-pipeline-routes.ts`). Authentication: the
 * session cookie names the reader, as for every `/api/ui` route; the daemon
 * judges the rights (`kanban:read` to list, `kanban-pipelines:manage` to
 * create) and answers 401 without a session. The proxy never adds the daemon
 * token. Not the legacy workflow templates of `/api/ui/pipelines`.
 */
import { proxyJson } from '@/lib/ui/proxy';
import { readKanbanPipelineBody } from '@/lib/kanban-pipelines-body';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A project slug as the daemon reads one; anything else is not forwarded. */
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** An agent name as the daemon reads one (`agent-name.ts`); anything else is not forwarded. */
const AGENT = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}._-]{0,199}$/u;

/**
 * `?agent=<name>` (the new-task form) and `?project=<slug>`: the daemon then
 * says which pipelines a task on that agent, in that project or in none,
 * could not run, as it judges the task's creation.
 */
// The request is required: Next's route type check refuses an optional one.
export async function GET(req: Request): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const query = new URLSearchParams();
  const agent = params?.get('agent');
  const project = params?.get('project');
  if (agent && AGENT.test(agent)) query.set('agent', agent);
  if (project && PROJECT.test(project)) query.set('project', project);
  const search = query.toString();
  return proxyJson('GET', `/api/kanban/pipelines${search ? `?${search}` : ''}`);
}

export async function POST(req: Request): Promise<Response> {
  const read = await readKanbanPipelineBody(req);
  if (!read.ok) return read.response;
  return proxyJson('POST', '/api/kanban/pipelines', read.body);
}
