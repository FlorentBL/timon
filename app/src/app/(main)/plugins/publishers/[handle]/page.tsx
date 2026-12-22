import { PublisherRoute } from '@/components/marketplace/publisher-page';

export const dynamic = 'force-dynamic';

/** A publisher of the plugin catalog, in the app (CDC F-APP-6): who they are and their plugins. */
export default async function CatalogPublisherPage(props: { params: Promise<{ handle: string }> }) {
  const { handle } = await props.params;
  return <PublisherRoute handle={decodeURIComponent(handle)} />;
}
