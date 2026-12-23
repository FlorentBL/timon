import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The path of a file the desktop app opens in VS Code. Called by the desktop
 *  shell with the user's session, never by the page itself: the daemon checks
 *  the file and the permission, and launches nothing. */
export async function POST(req: Request, props: { params: Promise<{ name: string }> }): Promise<Response> {
  const params = await props.params;
  const body = await req.json().catch(() => ({}));
  const { path, external } = (body ?? {}) as { path?: unknown; external?: unknown };
  return proxyJson('POST', `/api/agents/${encodeURIComponent(params.name)}/files/editor-target`, {
    path: typeof path === 'string' ? path : '',
    ...(external === true ? { external: true } : {}),
  });
}
