import { isStandaloneAppId } from '@/lib/standalone-app';
import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Only an app id reaches the daemon's path: anything else is the daemon's own 404, answered here. */
async function appPath(props: Params): Promise<string | null> {
  const { id } = await props.params;
  return isStandaloneAppId(id) ? `/api/standalone-apps/${id}` : null;
}

function unknownApp(): Response {
  return Response.json({ error: 'unknown standalone app', code: 'standalone_app_unknown' }, { status: 404 });
}

function unreachable(): Response {
  return Response.json({ error: 'daemon_unreachable' }, { status: 502, headers: { 'cache-control': 'no-store' } });
}

/** Renames an app or changes its logo (`PATCH /api/standalone-apps/:id`), for its owner only. */
export async function PATCH(req: Request, props: Params): Promise<Response> {
  const path = await appPath(props);
  if (!path) return unknownApp();
  const body: unknown = await req.json().catch(() => ({}));
  try {
    return await proxyJson('PATCH', path, body);
  } catch {
    return unreachable();
  }
}

/** Uninstalls an app (`DELETE /api/standalone-apps/:id`), for its owner only. */
export async function DELETE(_req: Request, props: Params): Promise<Response> {
  const path = await appPath(props);
  if (!path) return unknownApp();
  try {
    return await proxyJson('DELETE', path);
  } catch {
    return unreachable();
  }
}
