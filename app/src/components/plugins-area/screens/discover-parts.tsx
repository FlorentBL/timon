'use client';

/** The pieces only Discover draws: what is put forward, the providers' grid and a shelf. */
import { useState, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { t } from '@/lib/i18n';
import { screenshotOf } from '@/lib/plugin-discover';
import type { PluginView } from '@/lib/plugin-view';
import { pluginHref } from '@/lib/plugins-routes';
import { cn } from '@/lib/utils';
import { RowList } from '../pieces';
import { DirectoryAction, standing, ViewRow, ViewTile } from '../view-row';

export function Section({ title, all, children }: { title: string; all?: string; children: ReactNode }): ReactElement {
  return (
    <section className="mt-[42px]">
      <header className="mb-3 flex items-baseline gap-3">
        <h2 className="m-0 text-[18px] font-semibold">{title}</h2>
        {all && (
          <Link href={all} className="ml-auto inline-flex items-center gap-0.5 self-center rounded text-[13px] font-medium text-primary underline-offset-4 hover:underline">
            {t('pluginsDiscover.all')}
            <ChevronRight aria-hidden className="size-3.5" />
          </Link>
        )}
      </header>
      {children}
    </section>
  );
}

function FeaturedCard({ view, shot, big, span, onShotError }: {
  view: PluginView;
  shot: string | null;
  big: boolean;
  span: boolean;
  onShotError: () => void;
}): ReactElement {
  return (
    <Link
      href={pluginHref(view.id)}
      data-featured={view.id}
      className={cn(
        'group relative flex min-h-[206px] min-w-0 flex-col overflow-hidden rounded-[20px] bg-card transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        span && 'min-[681px]:row-span-2',
        big && 'min-h-[360px] min-[681px]:min-h-[424px]',
      )}
    >
      <span className={cn('flex flex-col items-start gap-2', big ? 'px-7 pb-5 pt-[26px]' : 'px-[22px] py-5')}>
        <ViewTile view={view} />
        <h3 className={cn('m-0 max-w-full truncate font-semibold', big ? 'text-[22px]' : 'text-[17px]')}>{view.name}</h3>
        {view.description && <span className="line-clamp-3 max-w-[42ch] text-[13.5px] text-muted-foreground">{view.description}</span>}
      </span>
      {big && shot && (
        <span className="relative ml-7 min-h-[180px] flex-1 overflow-hidden rounded-tl-[14px] transition-transform motion-safe:group-hover:-translate-x-1 motion-safe:group-hover:-translate-y-1">
          <img src={shot} alt="" onError={onShotError} className="absolute inset-0 h-full w-full object-cover object-left-top" />
        </span>
      )}
    </Link>
  );
}

/** One large plugin with its screenshot and two smaller; without a screenshot, equal cards. */
export function Featured({ views }: { views: PluginView[] }): ReactElement {
  const [broken, setBroken] = useState<string | null>(null);
  const [first] = views;
  const shot = first ? screenshotOf(first) : null;
  const large = shot !== null && shot !== broken;
  return (
    <section
      aria-label={t('pluginsDiscover.featured')}
      className={cn(
        'mt-[34px] grid grid-cols-[minmax(0,1fr)] gap-3',
        views.length > 1 && (large ? 'min-[681px]:grid-cols-[minmax(0,1.62fr)_minmax(0,1fr)]' : views.length === 2 ? 'min-[681px]:grid-cols-2' : 'min-[681px]:grid-cols-3'),
      )}
    >
      {views.map((view, index) => (
        <FeaturedCard
          key={view.id}
          view={view}
          shot={index === 0 ? shot : null}
          big={index === 0 && large}
          span={index === 0 && large && views.length === 3}
          onShotError={() => setBroken(shot)}
        />
      ))}
    </section>
  );
}

function providerState(view: PluginView): { label: string; tone: string } {
  const stands = standing(view);
  if (stands) return { label: t(stands.key), tone: stands.tone };
  if (view.state === 'active') return { label: t('pluginsDiscover.active'), tone: 'text-success' };
  return { label: t('pluginsArea.pieces.install'), tone: 'text-muted-foreground' };
}

export function ProviderGrid({ views }: { views: PluginView[] }): ReactElement {
  return (
    <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(158px,1fr))] gap-2 p-0">
      {views.map((view) => {
        const state = providerState(view);
        return (
          <li key={view.id} data-provider={view.id} className="min-w-0">
            <Link
              href={pluginHref(view.id)}
              className="flex h-full min-w-0 items-center gap-2.5 rounded-[14px] bg-card p-[9px] hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ViewTile view={view} size="sm" />
              <span className="min-w-0">
                <span className="line-clamp-2 break-words text-[13.5px] font-medium leading-tight">{view.name}</span>
                <span className={cn('block text-xs', state.tone)}>{state.label}</span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Short rows, two columns: the name, one line, the action. */
export function Shelf({ views }: { views: PluginView[] }): ReactElement {
  return (
    <RowList columns={2}>
      {views.map((view) => <ViewRow key={view.id} view={view} bare action={<DirectoryAction view={view} />} />)}
    </RowList>
  );
}
