import { notFound } from 'next/navigation';
import { ListScreen } from '@/components/plugins-area/screens/list-screen';
import { isPluginCategory } from '@/lib/plugin-categories';

export const dynamic = 'force-dynamic';

export default async function PluginCategoryPage(props: { params: Promise<{ category: string }> }) {
  const { category } = await props.params;
  if (!isPluginCategory(category)) notFound();
  return <ListScreen />;
}
