import { uiComputerThumbPath } from '@/lib/computer-card';
import { proxyBinary } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A capture the agent's screenshot left for its card in the thread. The daemon checks the session and the conversation. */
export async function GET(_req: Request, props: { params: Promise<{ mission: string; name: string }> }): Promise<Response> {
  const { mission, name } = await props.params;
  const path = uiComputerThumbPath(mission, name);
  if (!path) return Response.json({ error: 'not_found' }, { status: 404, headers: { 'cache-control': 'no-store' } });
  return proxyBinary(path, { securityHeaders: true });
}
