import { redirect } from 'next/navigation';
import { HomeScreen } from '@/components/plugins-area/screens/home-screen';
import { legacyTarget } from '@/lib/plugins-routes';

export const dynamic = 'force-dynamic';

/**
 * The home of the Plugins area. Its views are Next routes rather than a
 * `kind: page` plugin (plan §10.12 allows it); this address also answers the
 * ones the old one-page gallery kept in its query.
 */
export default async function PluginsPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await props.searchParams;
  const target = legacyTarget({ get: (name) => [query[name]].flat()[0] ?? null });
  if (target) redirect(target);
  return <HomeScreen />;
}
