import { redirectToArea, type LegacySearchParams } from '@/lib/legacy-area-page';

/**
 * The former MCP page, now the Connectors space of Plugins; an OAuth return
 * still lands here. `/mcp` is also the remote MCP endpoint: `proxy.ts` hands
 * every request of an MCP client to it, only a browser's navigation gets here.
 */
export default async function McpPage(props: { searchParams: LegacySearchParams }) {
  return redirectToArea('mcp', props.searchParams);
}
