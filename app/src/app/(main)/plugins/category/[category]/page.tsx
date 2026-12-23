import { notFound, redirect } from 'next/navigation';
import { ListScreen } from '@/components/plugins-area/screens/list-screen';
import { isBrowseDomain } from '@/lib/plugin-browse';
import { legacyCategoryTarget } from '@/lib/plugins-routes';

export const dynamic = 'force-dynamic';

export default async function PluginCategoryPage(props: {
  params: Promise<{ category: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { category } = await props.params;
  const query = await props.searchParams;
  const target = legacyCategoryTarget(category, { get: (name) => [query[name]].flat()[0] ?? null });
  if (target) redirect(target);
  if (!isBrowseDomain(category)) notFound();
  return <ListScreen />;
}
