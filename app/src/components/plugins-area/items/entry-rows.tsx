'use client';

/** A connector and a skill as rows of the common card: the lists of the spaces and of the search. */
import type { ReactElement } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { openSkillIsland } from '@/lib/skill-island-content';
import type { SkillOrigin } from '@/lib/plugins-routes';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import type { ConnectorEntry } from '../connectors/source';
import type { SkillEntry } from '../skills/source';
import { RowList } from '../pieces';
import type { ItemTileValue } from './context';
import { ItemRow, ItemTile } from './pieces';

export const CONNECTOR_HUE = 220;
export const ORIGIN_HUES: Record<SkillOrigin, number> = { you: 250, shipped: 285, plugin: 70, imported: 200 };

export function connectorTile(entry: ConnectorEntry, size: ItemTileValue['size']): ItemTileValue {
  return { kind: 'connector', id: entry.item.id, name: entry.item.name, logo: entry.logo, hue: CONNECTOR_HUE, size };
}

export function skillTile(entry: SkillEntry, size: ItemTileValue['size']): ItemTileValue {
  return { kind: 'skill', id: entry.item.id, name: entry.item.name, logo: null, hue: ORIGIN_HUES[entry.origin], size };
}

/** A masked entry opens its own file, not the one masking it. */
export function openSkill(entry: SkillEntry): void {
  const { id, shadowed, source, format } = entry.skill;
  openSkillIsland(id, 'preview', shadowed ? { source, format } : undefined);
}

function ConnectorStanding({ entry }: { entry: ConnectorEntry }): ReactElement {
  if (entry.item.state === 'connected') {
    return (
      <span className="inline-flex items-center gap-1 whitespace-nowrap text-[13px] text-muted-foreground">
        <Check className="h-3.5 w-3.5 text-success" aria-hidden />
        {t('apps.status.connected')}
      </span>
    );
  }
  return (
    <Button asChild size="sm" variant="secondary">
      <Link href={entry.href}>{t(entry.item.state === 'attention' ? 'apps.action.finishSignIn' : 'apps.action.connect')}</Link>
    </Button>
  );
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
                meta: entry.item.author ? [entry.item.author] : [],
                highlight,
                href: entry.href,
                open: () => router.push(entry.href),
                action: <ConnectorStanding entry={entry} />,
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
