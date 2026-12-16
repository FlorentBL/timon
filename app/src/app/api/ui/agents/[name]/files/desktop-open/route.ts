import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The path of a previewed file the desktop app opens with the system's own
 *  application. Called by the desktop shell with the user's session, never by
 *  the page itself: the daemon checks the file and launches nothing. */
export async function POST(req: Request, props: { params: Promise<{ name: string }> }): Promise<Response> {
  const params = await props.params;
  const body = await req.json().catch(() => ({}));
  const { path } = (body ?? {}) as { path?: unknown };
  return proxyJson('POST', `/api/agents/${encodeURIComponent(params.name)}/files/desktop-open`,
    { path: typeof path === 'string' ? path : '' });
}
