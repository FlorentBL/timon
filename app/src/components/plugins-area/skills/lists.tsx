'use client';

/** The skills of the area as rows of the common card: the lists of the search. */
import type { ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import { openSkill, skillTile } from '../items/entry-rows';
import { ItemRow, ItemTile } from '../items/pieces';
import { RowList } from '../pieces';
import type { SkillEntry } from './source';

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
