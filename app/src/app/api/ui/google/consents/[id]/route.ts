import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

// A plugin's request for a Google account, shown to the person before anything reaches Google.
export async function GET(_req: Request, props: Params): Promise<Response> {
  const { id } = await props.params;
  return proxyJson('GET', `/api/google/consents/${encodeURIComponent(id)}`);
}

/** The person agreed: the daemon starts the consent and answers Google's address. */
export async function POST(req: Request, props: Params): Promise<Response> {
  const { id } = await props.params;
  const body = await req.json().catch(() => ({}));
  return proxyJson('POST', `/api/google/consents/${encodeURIComponent(id)}`, body);
}

export async function DELETE(_req: Request, props: Params): Promise<Response> {
  const { id } = await props.params;
  return proxyJson('DELETE', `/api/google/consents/${encodeURIComponent(id)}`);
}
