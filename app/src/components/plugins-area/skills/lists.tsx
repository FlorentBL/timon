'use client';

/** Skills as the common card: the rows of the search, the cards of the space, and the cards filed by origin. */
import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PageTocLayout } from '@/components/page-toc/page-toc';
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { SKILL_ORIGINS, skillsOriginHref, type SkillOrigin } from '@/lib/plugins-routes';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import { useSlotEntries } from '@/lib/plugin-host/render';
import { PAGE_TOC_SLOT } from '@/lib/plugin-host/slots';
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

/** A skill of the Timon folder under "brought by a plugin" was created by a Timon plugin, and says so. */
function sourceWords(origin: SkillOrigin, source: { source: SkillSource; key: string }, brand: { brand: string }): { title: string; hint: string } {
  if (origin === 'plugin' && source.source === 'timon') {
    return { title: t('pluginsArea.skills.timonPlugins', brand), hint: t('pluginsArea.skills.timonPluginsHint', brand) };
  }
  return { title: t(`skillsPage.${source.key}`, brand), hint: t(`skillsPage.${source.key}Hint`, brand) };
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

/** How many cards of an origin Discover shows before it sends to the origin's page. */
const PREVIEW = 6;

/** The first skills of each origin that holds any. */
export function SkillPreviews({ entries }: { entries: readonly SkillEntry[] }): ReactElement {
  const gestures = useSkillGestures();
  // The area's sidebar already lists the origins: a table of contents is
  // painted only for a plugin that took its slot.
  const tocClaimed = useSlotEntries(PAGE_TOC_SLOT).length > 0;
  const sections = (
    <div className="flex flex-col gap-9">
      {SKILL_ORIGINS.map((id) => {
        const group = entries.filter((entry) => entry.origin === id);
        if (group.length === 0) return null;
        return (
          <section key={id} data-origin={id} aria-label={originLabel(id)}>
            <div className="mb-3 flex items-baseline gap-3">
              <Heading id={`skills-${id}`} label={originLabel(id)} count={group.length} level={1} />
              {group.length > PREVIEW && (
                <Link href={skillsOriginHref(id)} className="ml-auto shrink-0 text-[13px] font-medium text-primary hover:underline focus-visible:underline">
                  {t('pluginsArea.skills.seeAll')}
                </Link>
              )}
            </div>
            <Cards entries={group.slice(0, PREVIEW)} gestures={gestures} />
          </section>
        );
      })}
    </div>
  );
  return (
    <>
      {tocClaimed ? <PageTocLayout>{sections}</PageTocLayout> : sections}
      {gestures.dialogs}
    </>
  );
}

/**
 * Every skill of one origin, under the screen's own title; "yours" says apart
 * what lives in the Timon folder, in another tool's and in a project.
 */
export function SkillSections({ entries, origin }: { entries: readonly SkillEntry[]; origin: SkillOrigin }): ReactElement {
  const gestures = useSkillGestures();
  const brand = { brand: BRAND.displayName };
  const group = entries.filter((entry) => entry.origin === origin);
  const bySource = SOURCES.map((s) => ({ ...s, entries: group.filter((entry) => entry.skill.source === s.source) }))
    .filter((s) => s.entries.length > 0);
  const split = bySource.length > 1;
  const hint = origin === 'shipped' ? t('pluginsArea.skills.shippedHint', brand)
    : split || !bySource[0] ? null : sourceWords(origin, bySource[0], brand).hint;

  return (
    <>
      <PageTocLayout>
        <section data-origin={origin} aria-label={originLabel(origin)}>
          {hint && <Hint>{hint}</Hint>}
          {split ? (
            <div className="flex flex-col gap-6">
              {bySource.map((s) => (
                <div key={s.source} data-source={s.source}>
                  <Heading id={`skills-${origin}-${s.source}`} label={sourceWords(origin, s, brand).title} count={s.entries.length} level={2} />
                  <Hint>{sourceWords(origin, s, brand).hint}</Hint>
                  <Cards entries={s.entries} gestures={gestures} />
                </div>
              ))}
            </div>
          ) : <Cards entries={group} gestures={gestures} />}
        </section>
      </PageTocLayout>
      {gestures.dialogs}
    </>
  );
}
