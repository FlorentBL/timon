import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The access journal of one mission (what it received at launch, what it did since). Never a value. */
export async function GET(_req: Request, props: { params: Promise<{ missionId: string }> }): Promise<Response> {
  const params = await props.params;
  return proxyJson('GET', `/api/secrets/missions/${encodeURIComponent(params.missionId)}/access`);
}
