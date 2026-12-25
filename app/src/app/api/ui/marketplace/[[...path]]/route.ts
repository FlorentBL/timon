/**
 * `/api/ui/marketplace/*` → the daemon's `/api/marketplace/*`, through the
 * allow-list of `lib/ui/marketplace-proxy.ts`.
 *
 * Auth: the `timon_session` cookie only (`proxyJson`). The daemon answers a
 * signed-in person, and its writes a superadmin signed in to the app; the
 * daemon token never travels here. The module off, the daemon answers 404.
 */
import { proxyBinary, proxyJson } from '@/lib/ui/proxy';
import { marketplaceBody, marketplaceMediaPath, marketplaceReadPath, marketplaceWritePath } from '@/lib/ui/marketplace-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ path?: string[] }> };

const notFound = (): Response => Response.json({ error: 'not found' }, { status: 404 });

export async function GET(request: Request, props: Params): Promise<Response> {
  const { path = [] } = await props.params;
  const url = new URL(request.url);
  const image = marketplaceMediaPath(path, url);
  if (image) return proxyBinary(image, { securityHeaders: true });
  const target = marketplaceReadPath(path, url);
  return target ? proxyJson('GET', target) : notFound();
}

async function write(method: 'POST' | 'PUT', request: Request, props: Params): Promise<Response> {
  const { path = [] } = await props.params;
  const target = marketplaceWritePath(method, path);
  if (!target) return notFound();
  const body = await marketplaceBody(request);
  if (body === undefined) return Response.json({ error: 'invalid-body' }, { status: 400 });
  return proxyJson(method, target, body);
}

export async function POST(request: Request, props: Params): Promise<Response> {
  return write('POST', request, props);
}

export async function PUT(request: Request, props: Params): Promise<Response> {
  return write('PUT', request, props);
}
