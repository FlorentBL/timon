import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const qs = new URLSearchParams();
  qs.set('limit', url.searchParams.get('limit') ?? '200');
  const project = url.searchParams.get('project');
  if (project) qs.set('project', project);
  const agent = url.searchParams.get('agent');
  if (agent) qs.set('agent', agent);
  // Validated by the daemon (400 on an unknown value).
  const origin = url.searchParams.get('origin');
  if (origin) qs.set('origin', origin);
  const ancestors = url.searchParams.get('ancestors');
  if (ancestors) qs.set('ancestors', ancestors);
  // hide | only | include, the person's own archive (TODO #1228); validated by the daemon too.
  const archived = url.searchParams.get('archived');
  if (archived) qs.set('archived', archived);
  // `1`: the person's pins older than the first page, under `pinned_missions`.
  const pinned = url.searchParams.get('pinned');
  if (pinned) qs.set('pinned', pinned);
  // Only the rows that fill a screen, `partial: true` when some were held back.
  const first = url.searchParams.get('first');
  if (first) qs.set('first', first);
  // Only these missions, in place of a page; validated by the daemon.
  const ids = url.searchParams.get('ids');
  if (ids) qs.set('ids', ids);
  // `agent`: per-agent sums of the page, and only the rows the Agents canvas draws.
  const totals = url.searchParams.get('totals');
  if (totals) qs.set('totals', totals);
  return proxyJson('GET', `/api/missions?${qs}`);
}

export async function POST(req: Request): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  return proxyJson('POST', '/api/missions', body);
}
