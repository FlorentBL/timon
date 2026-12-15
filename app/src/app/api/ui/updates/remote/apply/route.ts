/**
 * Same-origin proxy: moves the daemon's service onto a version already
 * installed on its machine (by a person who ran the command the installation
 * asked for). Same rights and body as `install`.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request): Promise<Response> {
  return proxyJson('POST', '/api/updates/remote/apply', await req.json().catch(() => ({})));
}
