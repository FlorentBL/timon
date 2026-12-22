import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Who a conversation is shared with: the owner's view, the daemon refuses anyone else. */
export async function GET(_req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
  const params = await props.params;
  return proxyJson('GET', `/api/missions/${encodeURIComponent(params.id)}/shares`);
}
