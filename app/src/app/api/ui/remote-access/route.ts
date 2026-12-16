import { proxyJson } from '@/lib/ui/proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The address an outside MCP client pastes, as THIS machine's daemon knows it. */
export async function GET(): Promise<Response> {
  return proxyJson('GET', '/api/remote-access', undefined, { machine: 'local' });
}
