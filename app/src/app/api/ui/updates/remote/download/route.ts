/**
 * Same-origin proxy: the daemon downloads and verifies the installer of its
 * own machine. It requires `settings:write`; the body is always empty,
 * whatever the browser sent: the daemon picks the installer itself.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(): Promise<Response> {
  return proxyJson('POST', '/api/updates/remote/download', {});
}
