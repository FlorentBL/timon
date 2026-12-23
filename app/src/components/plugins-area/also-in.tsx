'use client';

/**
 * Under the results of one space, what the two others answer to the same words.
 * Each reads on its own: a slow or failing one says so under its own name and
 * holds nothing back.
 */
import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AREA_SPACES, type AreaSpace } from '@/lib/area-spaces';
import { t } from '@/lib/i18n';
import { spaceSearchHref } from '@/lib/plugins-routes';
import { usePluginsArea } from './area-data';
import { ConnectorRows } from './items/entry-rows';
import { RowList } from './pieces';
import { SkillRows } from './skills/lists';
import { useAreaMatches } from './search';
import { useAreaSources } from './sources';
import { spaceName } from './space-name';
import { DirectoryAction, rowMeta, ViewRow } from './view-row';

/** Rows of another space shown here; the rest is on its own page. */
const SHOWN = 3;

type Standing = {
  status: 'idle' | 'loading' | 'ready' | 'failed';
  slow: boolean;
  partial: boolean;
  retry: () => void;
};

/** How each space's read stands: the plugins come from what the area already holds. */
export function useStandings(): Record<AreaSpace, Standing> {
  const { installed, installedFailed, catalogOn, catalog, reload, retryCatalog } = usePluginsArea();
  const sources = useAreaSources();
  return {
    plugins: {
      status: installedFailed && installed === null ? 'failed' : installed === null ? 'loading' : 'ready',
      // The catalog still being read: the installed plugins already answer.
      slow: installed === null || (catalogOn && catalog.loading && catalog.status === null),
      partial: catalogOn && catalog.error !== null,
      retry: () => {
        if (catalog.error) retryCatalog();
        void reload().catch(() => {});
      },
    },
    connectors: sources.connectors,
    skills: sources.skills,
  };
}

/** What a space's read has to say for itself; nothing when it is whole. */
export function SourceNotice({ space, standing }: { space: AreaSpace; standing: Standing }): ReactElement | null {
  const name = spaceName(space);
  if (standing.status === 'failed' || (standing.status === 'ready' && standing.partial)) {
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground" role="alert" data-source-failed={space}>
        <span>{t(standing.status === 'failed' ? 'pluginsArea.search.failed' : 'pluginsArea.search.partial', { space: name })}</span>
        <Button type="button" variant="ghost" size="sm" onClick={standing.retry}>
          <RotateCw aria-hidden />
          {t('pluginsPage.discover.retry')}
        </Button>
      </div>
    );
  }
  if (standing.slow) {
    return <p className="m-0 mt-2 text-sm text-muted-foreground" role="status" data-source-slow={space}>{t('pluginsArea.search.slow', { space: name })}</p>;
  }
  return null;
}

export function AlsoIn({ space, only }: {
  space: AreaSpace;
  /** The spaces shown here; every other one by default. */
  only?: readonly AreaSpace[];
}): ReactElement | null {
  const matches = useAreaMatches();
  const standings = useStandings();
  const { offered } = useAreaSources();
  if (!matches.q) return null;

  const rows: Record<AreaSpace, () => ReactNode> = {
    plugins: () => (
      <RowList>
        {matches.plugins.slice(0, SHOWN).map((view) => (
          <ViewRow key={view.id} view={view} lines={2} highlight={matches.terms} meta={rowMeta(view, { category: true })} action={<DirectoryAction view={view} />} />
        ))}
      </RowList>
    ),
    connectors: () => <ConnectorRows entries={matches.connectors.slice(0, SHOWN)} highlight={matches.terms} />,
    skills: () => <SkillRows entries={matches.skills.slice(0, SHOWN)} highlight={matches.terms} />,
  };

  return (
    <>
      {AREA_SPACES.filter((other) => other !== space && offered.includes(other) && (only?.includes(other) ?? true)).map((other) => {
        const count = matches[other].length;
        const standing = standings[other];
        const quiet = count === 0 && standing.status === 'ready' && !standing.partial && !standing.slow;
        if (quiet) return null;
        return (
          <section key={other} data-also-in={other} aria-label={t('pluginsArea.search.alsoIn', { space: spaceName(other) })} className="mt-9">
            {(count > 0 || standing.status === 'failed' || standing.partial || standing.slow) && (
              <header className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
                <h2 className="m-0 text-[17px] font-semibold">{t('pluginsArea.search.alsoIn', { space: spaceName(other) })}</h2>
                {count > SHOWN && (
                  <Link
                    href={spaceSearchHref(other, matches.q)}
                    className="inline-flex items-center gap-0.5 rounded text-[13px] font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {t('pluginsArea.search.seeAll', { count })}
                    <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                  </Link>
                )}
              </header>
            )}
            <SourceNotice space={other} standing={standing} />
            {count > 0 && rows[other]()}
          </section>
        );
      })}
    </>
  );
}
