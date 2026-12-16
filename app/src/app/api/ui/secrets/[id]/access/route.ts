import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
  const params = await props.params;
  const limit = Number.parseInt(new URL(req.url).searchParams.get('limit') ?? '', 10);
  const query = Number.isFinite(limit) && limit > 0 ? `?limit=${limit}` : '';
  return proxyJson('GET', `/api/secrets/${encodeURIComponent(params.id)}/access${query}`);
}
