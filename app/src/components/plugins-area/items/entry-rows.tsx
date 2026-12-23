'use client';

/** A connector and a skill as rows of the common card: the lists of the spaces and of the search. */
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

export const ORIGIN_HUES: Record<SkillOrigin, number> = { you: 250, shipped: 285, plugin: 70, imported: 200 };

export function skillTile(entry: SkillEntry, size: ItemTileValue['size']): ItemTileValue {
  return { kind: 'skill', id: entry.item.id, name: entry.item.name, logo: null, hue: ORIGIN_HUES[entry.origin], size };
}

/** A masked entry opens its own file, not the one masking it. */
export function openSkill(entry: SkillEntry): void {
  const { id, shadowed, source, format } = entry.skill;
  openSkillIsland(id, 'preview', shadowed ? { source, format } : undefined);
}

export function ConnectorRows({ entries, highlight }: { entries: readonly ConnectorEntry[]; highlight?: string[] }): ReactElement {
  const router = useRouter();
  return (
    <RowList>
      {entries.map((entry) => (
        <li key={entry.item.id}>
          <PluginBoundary pluginId="items.row">
            <ItemRow
              value={{
                item: entry.item,
                tile: <ItemTile value={connectorTile(entry, 'md')} />,
                meta: [
                  ...(entry.item.author ? [entry.item.author] : []),
                  ...(entry.server?.tools_count ? [t('mcpPage.toolCount', { count: entry.server.tools_count })] : []),
                ],
                highlight,
                href: entry.href,
                open: () => router.push(entry.href),
                action: <ConnectorRowAction entry={entry} />,
              }}
            />
          </PluginBoundary>
        </li>
      ))}
    </RowList>
  );
}

export function SkillRows({ entries, highlight }: { entries: readonly SkillEntry[]; highlight?: string[] }): ReactElement {
  const router = useRouter();
  return (
    <RowList>
      {entries.map((entry) => (
        <li key={`${entry.skill.source}:${entry.skill.id}:${entry.skill.path}`}>
          <PluginBoundary pluginId="items.row">
            <ItemRow
              value={{
                item: entry.item,
                tile: <ItemTile value={skillTile(entry, 'md')} />,
                meta: entry.item.author ? [entry.item.author] : [],
                highlight,
                href: entry.href,
                open: () => router.push(entry.href),
                action: (
                  <Button size="sm" variant="secondary" onClick={() => openSkill(entry)} aria-label={t('pluginsArea.skills.openNamed', { name: entry.item.name })}>
                    {t('pluginsArea.skills.open')}
                  </Button>
                ),
              }}
            />
          </PluginBoundary>
        </li>
      ))}
    </RowList>
  );
}
