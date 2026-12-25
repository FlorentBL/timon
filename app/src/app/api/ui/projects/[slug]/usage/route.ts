import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, props: { params: Promise<{ slug: string }> }): Promise<Response> {
  const params = await props.params;
  const since = new URL(req.url).searchParams.get('since');
  const query = since ? `?since=${encodeURIComponent(since)}` : '';
  return proxyJson('GET', `/api/projects/${encodeURIComponent(params.slug)}/usage${query}`);
}
