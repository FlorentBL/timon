import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Withdraws one account from one plugin. */
export async function DELETE(_req: Request, props: { params: Promise<{ id: string; plugin: string }> }): Promise<Response> {
  const { id, plugin } = await props.params;
  return proxyJson('DELETE', `/api/google/accounts/${encodeURIComponent(id)}/plugins/${encodeURIComponent(plugin)}`);
}
