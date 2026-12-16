import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Browser session only: the proxy forwards the cookie, never the daemon token. */
export async function DELETE(): Promise<Response> {
  return proxyJson('DELETE', '/api/secrets/source-file');
}
