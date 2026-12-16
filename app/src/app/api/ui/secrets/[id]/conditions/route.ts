import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The conditions on a secret: a backend it is reserved to, the date after
 * which nobody receives it. Superadmin-only on the daemon, which keeps the
 * decision; this route only forwards the session.
 */
export async function POST(req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
  const params = await props.params;
  const body = await req.json().catch(() => ({}));
  return proxyJson('POST', `/api/secrets/${encodeURIComponent(params.id)}/conditions`, body);
}

/** `?kind=backend|expires_at` and, for a backend, `&ref=<id>`. */
export async function DELETE(req: Request, props: { params: Promise<{ id: string }> }): Promise<Response> {
  const params = await props.params;
  const url = new URL(req.url);
  const query = new URLSearchParams();
  const kind = url.searchParams.get('kind');
  const ref = url.searchParams.get('ref');
  if (kind) query.set('kind', kind);
  if (ref) query.set('ref', ref);
  return proxyJson('DELETE', `/api/secrets/${encodeURIComponent(params.id)}/conditions?${query.toString()}`);
}
