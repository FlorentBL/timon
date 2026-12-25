/** Same-origin proxy to `@timon/gpt-live`: enabled flag and speaking pace. */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  return proxyJson('GET', '/api/gpt-live/status');
}
