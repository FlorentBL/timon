import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The person's answer to an MCP elicitation (accept with values, decline,
 * cancel). Browser session only: the proxy forwards the cookie, never the
 * daemon token, and the daemon accepts an `accept` from a person only. The body
 * is relayed as is and never logged.
 */
export async function POST(req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
  const params = await props.params;
  const body = await req.json().catch(() => ({}));
  return proxyJson('POST', `/api/elicitations/${encodeURIComponent(params.id)}/answer`, body);
}
