import { proxyJson, relay, sessionProxyHeaders, withUpstreamCookies } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: Request, props: { params: Promise<{ slug: string; file: string }> }): Promise<Response> {
  const params = await props.params;
  const upstream = await relay(
    `/api/projects/${encodeURIComponent(params.slug)}/memory/${encodeURIComponent(params.file)}`,
    { cache: 'no-store', headers: await sessionProxyHeaders() },
  );
  const text = await upstream.text();
  return withUpstreamCookies(new Response(text, {
    status: upstream.status,
    headers: {
      'content-type': upstream.headers.get('content-type') ?? 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      ...fileVersion(upstream),
    },
  }), upstream);
}

/** The file's version (`ETag`), relayed so the editor can send it back. */
function fileVersion(upstream: Response): Record<string, string> {
  const etag = upstream.headers.get('etag');
  return etag ? { etag } : {};
}

export async function PUT(req: Request, props: { params: Promise<{ slug: string; file: string }> }): Promise<Response> {
  const params = await props.params;
  const body = await req.text();
  // The version the editor read: the daemon refuses the write (409) when the
  // file changed since. Absent, the write lands as it always did.
  const ifMatch = req.headers.get('if-match');
  const upstream = await relay(
    `/api/projects/${encodeURIComponent(params.slug)}/memory/${encodeURIComponent(params.file)}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'text/plain; charset=utf-8', ...(ifMatch ? { 'if-match': ifMatch } : {}), ...(await sessionProxyHeaders()) },
      body,
      cache: 'no-store',
    },
  );
  const text = await upstream.text();
  return withUpstreamCookies(new Response(text, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json', ...fileVersion(upstream) },
  }), upstream);
}

export async function DELETE(_req: Request, props: { params: Promise<{ slug: string; file: string }> }): Promise<Response> {
  const params = await props.params;
  return proxyJson(
    'DELETE',
    `/api/projects/${encodeURIComponent(params.slug)}/memory/${encodeURIComponent(params.file)}`,
  );
}
