'use client';

/** Skills as the common card: the rows of the search, the cards of the space, and the cards filed by origin. */
import type { ReactElement, ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { PageTocLayout } from '@/components/page-toc/page-toc';
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { SKILL_ORIGINS, type SkillOrigin } from '@/lib/plugins-routes';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import type { SkillSource } from '@/lib/skill-sources';
import { skillTile } from '../items/entry-rows';
import { ItemRow, ItemTile } from '../items/pieces';
import { RowList } from '../pieces';
import { useSkillGestures, type SkillGestures } from './gestures';
import { originLabel, type SkillEntry } from './source';

const entryKey = (entry: SkillEntry): string => `${entry.skill.source}:${entry.skill.id}:${entry.skill.path}`;

function Entry({ entry, layout, highlight, gestures }: {
  entry: SkillEntry;
  layout: 'row' | 'card';
  highlight?: string[];
  gestures: SkillGestures;
}): ReactElement {
  const router = useRouter();
  return (
    <PluginBoundary pluginId="items.row">
      <ItemRow
        value={{
          item: entry.item,
          tile: <ItemTile value={skillTile(entry, 'md')} />,
          meta: [...(entry.item.author ? [entry.item.author] : []), ...entry.notes],
          highlight,
          href: entry.href,
          open: () => router.push(entry.href),
          action: gestures.action(entry),
          layout,
        }}
      />
    </PluginBoundary>
  );
}

export function SkillRows({ entries, highlight }: { entries: readonly SkillEntry[]; highlight?: string[] }): ReactElement {
  const gestures = useSkillGestures();
  return (
    <>
      <RowList>
        {entries.map((entry) => <li key={entryKey(entry)}><Entry entry={entry} layout="row" highlight={highlight} gestures={gestures} /></li>)}
      </RowList>
      {gestures.dialogs}
    </>
  );
}

function Cards({ entries, gestures }: { entries: readonly SkillEntry[]; gestures: SkillGestures }): ReactElement {
  return (
    <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(258px,100%),1fr))] gap-3 p-0">
      {entries.map((entry) => <li key={entryKey(entry)} className="min-w-0"><Entry entry={entry} layout="card" gestures={gestures} /></li>)}
    </ul>
  );
}

export function SkillCards({ entries }: { entries: readonly SkillEntry[] }): ReactElement {
  const gestures = useSkillGestures();
  return (
    <>
      <Cards entries={entries} gestures={gestures} />
      {gestures.dialogs}
    </>
  );
}

/** Where the files of each source live and what a mission reads of them. */
const SOURCES: { source: SkillSource; key: string }[] = [
  { source: 'timon', key: 'sectionTimon' },
  { source: 'claude-user', key: 'sectionUser' },
  { source: 'project', key: 'sectionProject' },
  { source: 'plugin', key: 'sectionPlugin' },
];

function Heading({ id, label, count, level }: { id: string; label: string; count: number; level: 1 | 2 }): ReactElement {
  const Tag = level === 1 ? 'h2' : 'h3';
  return (
    <Tag id={id} data-toc={label} data-toc-count={count} data-toc-level={level} className={level === 1 ? 'm-0 text-[18px] font-semibold' : 'm-0 text-[14px] font-semibold'}>
      {label} <span className="ml-1 font-normal tabular-nums text-muted-foreground">{count}</span>
    </Tag>
  );
}

function Hint({ children }: { children: ReactNode }): ReactElement {
  return <p className="m-0 mb-3 mt-0.5 break-words text-[12.5px] text-muted-foreground">{children}</p>;
}

/**
 * One section per origin; "yours" says apart what lives in the Timon folder,
 * in another tool's and in a project. `origin` keeps that one alone, without
 * its title (the screen already bears it).
 */
export function SkillSections({ entries, origin }: { entries: readonly SkillEntry[]; origin?: SkillOrigin }): ReactElement {
  const gestures = useSkillGestures();
  const brand = { brand: BRAND.displayName };
  const groups = SKILL_ORIGINS.filter((id) => !origin || id === origin)
    .map((id) => ({ id, entries: entries.filter((entry) => entry.origin === id) }))
    .filter((group) => group.entries.length > 0);

  return (
    <>
      <PageTocLayout>
        <div className="flex flex-col gap-9">
          {groups.map((group) => {
            const bySource = SOURCES.map((s) => ({ ...s, entries: group.entries.filter((entry) => entry.skill.source === s.source) }))
              .filter((s) => s.entries.length > 0);
            const split = bySource.length > 1;
            const hint = group.id === 'shipped' ? t('pluginsArea.skills.shippedHint', brand)
              : split ? null : t(`skillsPage.${bySource[0]!.key}Hint`, brand);
            return (
              <section key={group.id} data-origin={group.id} aria-label={originLabel(group.id)}>
                {!origin && <Heading id={`skills-${group.id}`} label={originLabel(group.id)} count={group.entries.length} level={1} />}
                {hint && <Hint>{hint}</Hint>}
                {!hint && !origin && <div className="h-3" />}
                {split ? (
                  <div className="flex flex-col gap-6">
                    {bySource.map((s) => (
                      <div key={s.source} data-source={s.source}>
                        <Heading id={`skills-${group.id}-${s.source}`} label={t(`skillsPage.${s.key}`, brand)} count={s.entries.length} level={2} />
                        <Hint>{t(`skillsPage.${s.key}Hint`, brand)}</Hint>
                        <Cards entries={s.entries} gestures={gestures} />
                      </div>
                    ))}
                  </div>
                ) : <Cards entries={group.entries} gestures={gestures} />}
              </section>
            );
          })}
        </div>
      </PageTocLayout>
      {gestures.dialogs}
    </>
  );
}
