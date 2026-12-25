/**
 * Same-origin proxy to the step kinds and proofs plugins provide now
 * (`plugins-bundled/kanban/kanban-pipeline-routes.ts`), for the pipelines
 * editor. Authentication: the session cookie names the reader, as for every
 * `/api/ui` route; the daemon judges `kanban:read` and answers 401 without a
 * session. The proxy never adds the daemon token.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return proxyJson('GET', '/api/kanban/pipeline-extensions');
}
