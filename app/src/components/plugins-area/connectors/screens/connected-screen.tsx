'use client';

/** Every declared server, what needs a repair first, then a plugin's own connected section. */
import { useMemo, type ReactElement } from 'react';
import { t } from '@/lib/i18n';
import { MCP_FEATURED_SLOT, McpTabProvider } from '@/lib/mcp-tab-context';
import { Slot } from '@/lib/plugin-host/render';
import { SourceNotice } from '../../also-in';
import { ConnectorRows } from '../../items/entry-rows';
import { PluginEmptyState } from '../../pieces';
import { Loading, Screen, ScreenHead } from '../../screen-parts';
import { useAreaSources } from '../../sources';
import { useConnectorActions } from '../actions-context';
import { OutcomeBanner } from '../outcome-banner';
import { declaredFirst } from '../source';

export function ConnectorsConnectedScreen(): ReactElement {
  const source = useAreaSources().connectors;
  const { outcome } = useConnectorActions();
  const declared = declaredFirst(source.items);
  const reading = source.status === 'idle' || source.status === 'loading';
  const tab = useMemo(() => ({ query: '', connectedOnly: true }), []);
  return (
    <Screen testId="connectors-connected">
      <ScreenHead title={t('pluginsArea.connectors.connected')} subtitle={t('pluginsArea.connectors.connectedSubtitle')} />
      {outcome && <OutcomeBanner outcome={outcome} />}
      <SourceNotice space="connectors" standing={source} />
      {reading && <Loading />}
      {source.status === 'ready' && declared.length === 0 && (
        <PluginEmptyState title={t('connectorsSpace.connected.empty')} />
      )}
      {declared.length > 0 && <div className="mt-5"><ConnectorRows entries={declared} /></div>}
      <div className="mt-8">
        <McpTabProvider value={tab}>
          <Slot name={MCP_FEATURED_SLOT} />
        </McpTabProvider>
      </div>
    </Screen>
  );
}
