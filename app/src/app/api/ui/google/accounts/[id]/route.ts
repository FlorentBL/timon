import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: Request, props: Params): Promise<Response> {
  const { id } = await props.params;
  return proxyJson('GET', `/api/google/accounts/${encodeURIComponent(id)}`);
}

/** Disconnects: Google revokes the grant, the daemon purges what agents read from the account. */
export async function DELETE(_req: Request, props: Params): Promise<Response> {
  const { id } = await props.params;
  return proxyJson('DELETE', `/api/google/accounts/${encodeURIComponent(id)}`);
}
