import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string; userId: string }> };

function shareAddress(id: string, userId: string): string {
  return `/api/missions/${encodeURIComponent(id)}/shares/${encodeURIComponent(userId)}`;
}

/** Shares the conversation with that account, read-only. The session cookie is the caller's identity: the daemon lets only the owner at a screen do it. */
export async function PUT(_req: Request, props: Params): Promise<Response> {
  const params = await props.params;
  return proxyJson('PUT', shareAddress(params.id, params.userId), {});
}

/** Withdraws the share (the owner), or leaves a conversation shared with the caller (the reader). */
export async function DELETE(_req: Request, props: Params): Promise<Response> {
  const params = await props.params;
  return proxyJson('DELETE', shareAddress(params.id, params.userId));
}
