import { redirectToArea, type LegacySearchParams } from '@/lib/legacy-area-page';

/** The former Capabilities page, now the Connectors and Skills spaces of Plugins. */
export default async function CapabilitiesPage(props: { searchParams: LegacySearchParams }) {
  return redirectToArea('capabilities', props.searchParams);
}
