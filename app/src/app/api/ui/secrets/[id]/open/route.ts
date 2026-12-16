import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The opening card's two buttons: a secret a mission created is opened to that
 * mission's agent or project. Browser session only, superadmin: the proxy
 * forwards the cookie, never the daemon token.
 */
export async function POST(req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
 const params = await props.params;
 const body = await req.json().catch(() => ({}));
 return proxyJson('POST', `/api/secrets/${encodeURIComponent(params.id)}/open`, body);
}
