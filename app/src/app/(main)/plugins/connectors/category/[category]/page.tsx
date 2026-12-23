import { notFound } from 'next/navigation';
import { ConnectorsCategoryScreen } from '@/components/plugins-area/connectors/screens/category-screen';
import { isConnectorCategory } from '@/lib/plugins-routes';

export default async function ConnectorsCategoryPage(props: { params: Promise<{ category: string }> }) {
  if (!isConnectorCategory((await props.params).category)) notFound();
  return <ConnectorsCategoryScreen />;
}
