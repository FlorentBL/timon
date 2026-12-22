import { MarketplacePluginRoute } from '@/components/marketplace/plugin-page';

export const dynamic = 'force-dynamic';

/**
 * A plugin of the catalog, in the app (CDC F-APP-5). A Next route beside the
 * gallery it belongs to; the page itself is the `marketplace.page` slot's
 * occupant, so a plugin can redraw it.
 */
export default async function CatalogPluginPage(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  return <MarketplacePluginRoute id={decodeURIComponent(id)} />;
}
