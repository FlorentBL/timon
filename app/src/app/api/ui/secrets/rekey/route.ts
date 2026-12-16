import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Rotates the vault key. The daemon answers superadmins only. */
export async function POST(): Promise<Response> {
  return proxyJson('POST', '/api/secrets/rekey', {});
}
