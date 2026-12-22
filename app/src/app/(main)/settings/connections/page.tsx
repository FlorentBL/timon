import { redirect } from 'next/navigation';
import { formatSettingsParam } from '@/lib/settings-layout';

/** Navigation only. The signed-in account's visible types decide which form can open. */
export default async function ConnectionsPage({ searchParams }: {
  searchParams: Promise<{ type?: string | string[]; new?: string | string[] }>;
}) {
  const params = await searchParams;
  const target = new URLSearchParams({ settings: formatSettingsParam({ category: 'secrets', tab: 'connections' }) });
  if (params.new === '1' && typeof params.type === 'string' && /^[a-z0-9-]{3,40}:[a-z][a-z0-9.-]{0,79}@[1-9][0-9]{0,15}$/.test(params.type)) {
    target.set('newConnection', params.type);
  }
  redirect(`/?${target}`);
}
