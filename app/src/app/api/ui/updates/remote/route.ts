/**
 * Same-origin proxy: where the update of the daemon's own machine stands
 * (download, installation, hand-over) and whether that machine can be updated
 * from here. The daemon requires `settings`; the session cookie is all that is
 * forwarded, never the daemon token.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return proxyJson('GET', '/api/updates/remote');
}
