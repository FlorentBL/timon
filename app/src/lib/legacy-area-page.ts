import { redirect } from 'next/navigation';
import { legacyAreaTarget } from './plugins-routes';

export type LegacySearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The server page of an address the Plugins area replaced: forwards to its space, parameters kept. */
export async function redirectToArea(page: 'capabilities' | 'mcp' | 'skills', searchParams: LegacySearchParams): Promise<never> {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(await searchParams)) {
    for (const item of [value].flat()) if (item !== undefined) params.append(name, item);
  }
  redirect(legacyAreaTarget(page, params));
}
