'use client';

/** The connectors that answer the words typed, then what the other spaces answer. */
import type { ReactElement } from 'react';
import { t } from '@/lib/i18n';
import { AlsoIn, SourceNotice } from '../../also-in';
import { ConnectorRows } from '../../items/entry-rows';
import { PluginEmptyState } from '../../pieces';
import { Loading, Screen, ScreenHead } from '../../screen-parts';
import { useAreaMatches } from '../../search';
import { useAreaSources } from '../../sources';

export function ConnectorsSearchScreen(): ReactElement {
  const source = useAreaSources().connectors;
  const { q, terms, connectors } = useAreaMatches();
  const found = q ? connectors : source.items;
  const reading = source.status === 'idle' || source.status === 'loading';
  return (
    <Screen testId="connectors-search">
      <ScreenHead title={q && !reading ? t('pluginsArea.search.connectors', { count: found.length, query: q }) : t('nav.connectors')} />
      <SourceNotice space="connectors" standing={source} />
      {reading && <Loading />}
      {source.status === 'ready' && found.length === 0 && <PluginEmptyState title={t('pluginsArea.search.noConnector')} />}
      {found.length > 0 && (
        <div className="mt-5">
          <ConnectorRows entries={found} highlight={terms.length > 0 ? terms : undefined} />
        </div>
      )}
      <AlsoIn space="connectors" />
    </Screen>
  );
}
