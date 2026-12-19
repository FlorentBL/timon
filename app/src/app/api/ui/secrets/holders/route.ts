import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The inventory of what Timon keeps sealed: labels and counts, never a value. */
export async function GET(): Promise<Response> {
  return proxyJson('GET', '/api/secrets/holders');
}
