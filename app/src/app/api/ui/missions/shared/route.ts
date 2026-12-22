import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The conversations other accounts shared, read-only, with the signed-in person. */
export async function GET(): Promise<Response> {
  return proxyJson('GET', '/api/missions/shared');
}
