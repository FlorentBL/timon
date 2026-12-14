import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The outside clients the signed-in person approved. */
export async function GET(): Promise<Response> {
  return proxyJson('GET', '/api/remote-access/clients', undefined, { machine: 'local' });
}
