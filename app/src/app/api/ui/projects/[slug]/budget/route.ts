import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const path = (slug: string): string => `/api/projects/${encodeURIComponent(slug)}/budget`;

export async function GET(_req: Request, props: { params: Promise<{ slug: string }> }): Promise<Response> {
  const params = await props.params;
  return proxyJson('GET', path(params.slug));
}

export async function PUT(req: Request, props: { params: Promise<{ slug: string }> }): Promise<Response> {
  const params = await props.params;
  return proxyJson('PUT', path(params.slug), await req.json().catch(() => ({})));
}

export async function DELETE(_req: Request, props: { params: Promise<{ slug: string }> }): Promise<Response> {
  const params = await props.params;
  return proxyJson('DELETE', path(params.slug));
}
