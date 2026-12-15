/**
 * Same-origin proxy: installs the verified installer on the daemon's machine,
 * then restarts the daemon on it. The daemon requires `settings:write` and a
 * signed-in person, and refuses any body but `{ version, force? }`.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return proxyJson('POST', '/api/updates/remote/install', await req.json().catch(() => ({})));
}
