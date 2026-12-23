'use client';

/**
 * The page of one connector. Its gesture is to connect it, then to give it to
 * agents: connecting stays where the connector's card and form are.
 */
import type { ReactElement } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { CONNECTORS_HOME, connectorsCategoryHref, connectorsLocation } from '@/lib/plugins-routes';
import { SourceNotice } from '../../also-in';
import { useAreaNav } from '../../area-nav';
import { ItemDetails } from '../../items/details';
import { connectorTile } from '../../items/entry-rows';
import { ItemPage, ItemTile } from '../../items/pieces';
import { PluginEmptyState } from '../../pieces';
import { Loading, Screen } from '../../screen-parts';
import { useAreaSources } from '../../sources';
import type { ConnectorEntry } from '../source';

/** A connector of the catalogue is connected from its card; a server from its form. */
function manageHref(entry: ConnectorEntry): string {
  return entry.category ? connectorsCategoryHref(entry.category) : `${CONNECTORS_HOME}?edit=${encodeURIComponent(entry.item.id)}`;
}

function Gesture({ entry }: { entry: ConnectorEntry }): ReactElement {
  const { state } = entry.item;
  const label = state === 'available' ? 'apps.action.connect' : state === 'attention' ? 'apps.action.finishSignIn' : 'pluginsArea.items.manage';
  return (
    <>
      {state === 'connected' && (
        <span className="inline-flex items-center gap-1 text-[13px] text-muted-foreground">
          <Check className="h-3.5 w-3.5 text-success" aria-hidden />
          {t('apps.status.connected')}
        </span>
      )}
      <Button asChild variant={state === 'connected' ? 'secondary' : 'default'}>
        <Link href={manageHref(entry)}>{t(label)}</Link>
      </Button>
    </>
  );
}

export function ConnectorItemScreen(): ReactElement {
  const location = connectorsLocation(usePathname());
  const id = location.view === 'item' ? location.id : '';
  const source = useAreaSources().connectors;
  const { back } = useAreaNav();
  const entry = source.items.find((candidate) => candidate.item.id === id);

  if (!entry) {
    const reading = source.status === 'idle' || source.status === 'loading';
    return (
      <Screen testId="connectors-item">
        <SourceNotice space="connectors" standing={source} />
        {reading && <Loading />}
        {source.status === 'ready' && <PluginEmptyState title={t('pluginsArea.items.noConnector')} />}
      </Screen>
    );
  }

  return (
    <Screen testId="connectors-item">
      <ItemPage
        value={{
          item: entry.item,
          tile: <ItemTile value={connectorTile(entry, 'lg')} />,
          back: { label: t('nav.connectors'), run: back },
          action: <Gesture entry={entry} />,
          tabs: [],
          tab: '',
          selectTab: () => {},
          body: entry.examples.length > 0 && (
            <section className="rounded-2xl bg-card px-4 py-3.5">
              <h2 className="m-0 text-[13px] font-semibold">{t('apps.details.examples')}</h2>
              <ul className="m-0 mt-2 flex list-none flex-col gap-1.5 p-0 text-[13.5px]">
                {entry.examples.map((example) => <li key={example}>{example}</li>)}
              </ul>
            </section>
          ),
          aside: (
            <ItemDetails
              facts={[
                { label: t('pluginsArea.items.type'), value: t('pluginsArea.items.connector') },
                { label: t('pluginsArea.items.identifier'), value: entry.item.id },
              ]}
            />
          ),
        }}
      />
    </Screen>
  );
}
