'use client';

/**
 * Every declared server, what needs a repair first, then a plugin's own
 * connected section. The area's search narrows it.
 */
import { useMemo, type ReactElement } from 'react';
import { useSearchParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { MCP_FEATURED_SLOT, McpTabProvider } from '@/lib/mcp-tab-context';
import { Slot } from '@/lib/plugin-host/render';
import { searchTerms } from '@/lib/plugin-search';
import { SourceNotice } from '../../also-in';
import { useSpaceRights } from '../../browse';
import { ConnectorRows } from '../../items/entry-rows';
import { PluginEmptyState } from '../../pieces';
import { Loading, Screen, ScreenHead, useSearchEverywhere } from '../../screen-parts';
import { useAreaSources } from '../../sources';
import { useConnectorActions } from '../actions-context';
import { OutcomeBanner } from '../outcome-banner';
import { declaredFirst, searchConnectors } from '../source';

export function ConnectorsConnectedScreen(): ReactElement {
  const source = useAreaSources().connectors;
  const { outcome } = useConnectorActions();
  const q = useSearchParams().get('q') ?? '';
  const rights = useSpaceRights();
  const everywhere = useSearchEverywhere(q, rights.plugins ? 'plugins' : 'connectors');
  const declared = declaredFirst(source.items);
  const shown = q ? searchConnectors(declared, searchTerms(q)) : declared;
  const reading = source.status === 'idle' || source.status === 'loading';
  const tab = useMemo(() => ({ query: q, connectedOnly: true }), [q]);
  return (
    <Screen testId="connectors-connected">
      <ScreenHead title={t('pluginsArea.connectors.connected')} subtitle={t('pluginsArea.connectors.connectedSubtitle')} />
      {outcome && <OutcomeBanner outcome={outcome} />}
      <SourceNotice space="connectors" standing={source} />
      {reading && <Loading />}
      {source.status === 'ready' && declared.length === 0 && (
        <PluginEmptyState title={t('connectorsSpace.connected.empty')} />
      )}
      {declared.length > 0 && shown.length === 0 && (
        <PluginEmptyState title={t('pluginsArea.search.noConnected')} action={everywhere} />
      )}
      {shown.length > 0 && <div className="mt-5"><ConnectorRows entries={shown} /></div>}
      <div className="mt-8">
        <McpTabProvider value={tab}>
          <Slot name={MCP_FEATURED_SLOT} />
        </McpTabProvider>
      </div>
    </Screen>
  );
}
