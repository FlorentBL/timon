import { PluginScreen } from '@/components/plugins-area/screens/plugin-screen';
import { pluginIdFromSegments } from '@/lib/plugins-routes';

export const dynamic = 'force-dynamic';

/**
 * A plugin's page (CDC F-APP-5), listed by the catalog or only installed here.
 * A catch-all: a scoped id (`@scope/name`) takes two segments.
 */
export default async function PluginPage(props: { params: Promise<{ id: string[] }> }) {
  const { id } = await props.params;
  return <PluginScreen id={pluginIdFromSegments(id)} />;
}
