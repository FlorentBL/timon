'use client';

/**
 * On an installed plugin's page: the connectors and skills of this machine that
 * it brought, each one a way to its page. Only what the daemon traces to the
 * plugin is listed; nothing is drawn when it traces nothing.
 */
import type { ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { t } from '@/lib/i18n';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import { connectorTile } from './connectors/parts';
import type { AreaItem } from './items/context';
import { skillTile } from './items/entry-rows';
import { ItemRow, ItemTile } from './items/pieces';
import { RowList } from './pieces';
import { useOptionalAreaSources } from './sources';

/** `ids`: the plugin, and the plugins it contains when it is a bundle. */
export function PluginBrings({ ids }: { ids: readonly string[] }): ReactElement | null {
  const router = useRouter();
  const sources = useOptionalAreaSources();
  if (!sources) return null;
  const fromThese = (entry: { item: AreaItem }): boolean => entry.item.providedBy !== undefined && ids.includes(entry.item.providedBy.id);
  const brought = [
    ...sources.connectors.items.filter(fromThese).map((entry) => ({
      entry, tile: connectorTile(entry, 'md'), type: t('pluginsArea.items.connector'),
    })),
    ...sources.skills.items.filter(fromThese).map((entry) => ({
      entry, tile: skillTile(entry, 'md'), type: t('pluginsArea.items.skill'),
    })),
  ];
  if (brought.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" data-testid="page-brings">
      <h2 className="m-0 text-[16px] font-semibold">{t('pluginsArea.items.brings')}</h2>
      <RowList>
        {brought.map(({ entry, tile, type }) => (
          <li key={entry.href}>
            <PluginBoundary pluginId="items.row">
              <ItemRow
                value={{
                  item: entry.item,
                  tile: <ItemTile value={tile} />,
                  meta: [type],
                  href: entry.href,
                  open: () => router.push(entry.href),
                  action: null,
                }}
              />
            </PluginBoundary>
          </li>
        ))}
      </RowList>
    </section>
  );
}
