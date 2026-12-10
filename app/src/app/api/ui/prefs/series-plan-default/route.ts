import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The signed-in account's default series plan and its skip switch (issue #203). Session cookie only, like every proxy route. */
export async function GET(): Promise<Response> {
  return proxyJson('GET', '/api/prefs/series-plan-default');
}

/** Body: { value: { mode, primaryPresetId?, fallbackPresetId?, skipDialog? } | null }, validated by the daemon. */
export async function PUT(req: Request): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  return proxyJson('PUT', '/api/prefs/series-plan-default', body);
}
