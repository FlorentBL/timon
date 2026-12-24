'use client';

/** A connector as a row of the common card, and what connectors and skills are drawn with. */
import type { ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { openSkillIsland } from '@/lib/skill-island-content';
import type { SkillOrigin } from '@/lib/plugins-routes';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import { ConnectorRowAction, connectorTile } from '../connectors/parts';
import type { ConnectorEntry } from '../connectors/source';
import type { SkillEntry } from '../skills/source';
import { RowList } from '../pieces';
import type { ItemTileValue } from './context';
import { ItemRow, ItemTile } from './pieces';

export const ORIGIN_HUES: Record<SkillOrigin, number> = { timon: 285, global: 250, project: 160, plugin: 70 };

export function skillTile(entry: SkillEntry, size: ItemTileValue['size']): ItemTileValue {
  return { kind: 'skill', id: entry.item.id, name: entry.item.name, logo: null, hue: ORIGIN_HUES[entry.origin], size };
}

/** A masked entry opens its own file, not the one masking it. */
export function openSkill(entry: SkillEntry): void {
  const { id, shadowed, source, format } = entry.skill;
  openSkillIsland(id, 'preview', shadowed ? { source, format } : undefined);
}

/** One connector, as a line of a list or as a card of a grid; the list item is the caller's. */
export function ConnectorEntryRow({ entry, highlight, layout }: {
  entry: ConnectorEntry;
  highlight?: string[];
  /** `card`: in a grid of cards, which say their type. */
  layout?: 'card';
}): ReactElement {
  const router = useRouter();
  return (
    <PluginBoundary pluginId="items.row">
      <ItemRow
        value={{
          item: entry.item,
          tile: <ItemTile value={connectorTile(entry, 'md')} />,
          meta: [
            // A card keeps its first word for who made it, even when nobody is named.
            ...(entry.item.author ? [entry.item.author] : layout === 'card' ? [''] : []),
            ...(entry.server?.tools_count ? [t('mcpPage.toolCount', { count: entry.server.tools_count })] : []),
          ],
          highlight,
          href: entry.href,
          open: () => router.push(entry.href),
          action: <ConnectorRowAction entry={entry} />,
          layout,
          kindTag: layout === 'card' ? { type: 'mcp', label: t('pluginsArea.types.one.mcp') } : undefined,
        }}
      />
    </PluginBoundary>
  );
}

export function ConnectorRows({ entries, highlight }: { entries: readonly ConnectorEntry[]; highlight?: string[] }): ReactElement {
  return (
    <RowList>
      {entries.map((entry) => <li key={entry.item.id}><ConnectorEntryRow entry={entry} highlight={highlight} /></li>)}
    </RowList>
  );
}
