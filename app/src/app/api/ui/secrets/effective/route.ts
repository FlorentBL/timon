/**
 * Same-origin proxy to `GET /api/secrets/effective`: who receives what, for an
 * agent, a project and a backend. Pass-through only — the answer never carries
 * a value, and this layer adds no resolution of its own.
 */
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The three targets the sheets ask about; anything else is dropped here. */
const FORWARDED = ['agent', 'project', 'backend'] as const;

export async function GET(req: Request): Promise<Response> {
  const incoming = new URL(req.url).searchParams;
  const query = new URLSearchParams();
  for (const key of FORWARDED) {
    const value = incoming.get(key);
    if (value) query.set(key, value);
  }
  const suffix = query.size > 0 ? `?${query}` : '';
  return proxyJson('GET', `/api/secrets/effective${suffix}`);
}
