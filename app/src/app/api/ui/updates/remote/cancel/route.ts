/**
 * Same-origin proxy: stops the download of the installer on the daemon's
 * machine. It requires `settings:write`; the body is always empty.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(): Promise<Response> {
  return proxyJson('POST', '/api/updates/remote/cancel', {});
}
