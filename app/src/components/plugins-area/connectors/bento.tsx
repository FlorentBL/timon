'use client';

/**
 * The two large cells at the head of the Connectors space: what a connector is
 * for, shown with two entries of the catalogue and their own example
 * requests. Without the catalogue there is nothing to show.
 */
import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { ItemTile } from '../items/pieces';
import { connectorTile } from './parts';
import type { ConnectorEntry } from './source';

/** The entries the cells are built on, the first of each list the catalogue has. */
const WIDE = ['app-linear', 'app-github'];
const NARROW = ['app-notion', 'app-canva'];

function Cell({ entry, className, title, children }: {
  entry: ConnectorEntry;
  className: string;
  title: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <article className={cn('relative isolate flex min-h-[216px] min-w-0 flex-col overflow-hidden rounded-3xl', className)} data-connectors-bento={entry.item.id}>
      <Link
        href={entry.href}
        aria-label={t('connectorsSpace.bento.see', { name: entry.item.name })}
        className="absolute inset-0 z-[1] rounded-3xl ring-inset hover:ring-2 hover:ring-primary/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
      />
      {title}
      {children}
    </article>
  );
}

export function ConnectorsBento({ entries }: { entries: readonly ConnectorEntry[] }): ReactElement | null {
  const pick = (ids: readonly string[]): ConnectorEntry | undefined => (
    ids.map((id) => entries.find((entry) => entry.item.id === id && entry.view)).find(Boolean)
  );
  const wide = pick(WIDE);
  const narrow = pick(NARROW);
  if (!wide && !narrow) return null;
  return (
    <section aria-label={t('connectorsSpace.bento.label')} className="mt-6 grid grid-cols-12 gap-3">
      {wide && (
        <Cell
          entry={wide}
          className={cn('col-span-7 bg-[oklch(0.925_0.036_250)] dark:bg-[oklch(0.285_0.036_250)] max-[1080px]:col-span-12', !narrow && 'col-span-12')}
          title={(
            <div className="px-6 pt-[22px]">
              <h2 className="m-0 text-[18px] font-semibold -tracking-[0.01em]">{t('connectorsSpace.bento.askTitle')}</h2>
              <p className="m-0 mt-1.5 max-w-[38ch] text-[13.5px] opacity-80">{t('connectorsSpace.bento.askText')}</p>
            </div>
          )}
        >
          <div className="mt-auto flex flex-col gap-2 px-6 pb-6 pt-4 text-[13.5px]" aria-hidden>
            {wide.examples[0] && <span className="max-w-[88%] self-end rounded-2xl rounded-br-[5px] bg-foreground px-3.5 py-2 text-background">{wide.examples[0]}</span>}
            {wide.examples[1] && (
              <span className="flex max-w-[88%] items-center gap-2 self-start rounded-2xl rounded-bl-[5px] bg-card px-3.5 py-2">
                <ItemTile value={connectorTile(wide, 'sm')} />
                <span className="min-w-0">{wide.examples[1]}</span>
              </span>
            )}
          </div>
        </Cell>
      )}
      {narrow && (
        <Cell
          entry={narrow}
          className={cn('col-span-5 bg-card max-[1080px]:col-span-12', !wide && 'col-span-12')}
          title={(
            <div className="flex flex-col items-start gap-1.5 px-6 pt-[22px]">
              <ItemTile value={connectorTile(narrow, 'md')} />
              <h2 className="m-0 mt-1 text-[18px] font-semibold -tracking-[0.01em]">{narrow.item.name}</h2>
              <p className="m-0 max-w-[38ch] text-[13.5px] text-muted-foreground">{narrow.item.description}</p>
            </div>
          )}
        >
          {narrow.examples[0] && (
            <div className="mt-auto px-6 pb-6 pt-4" aria-hidden>
              <span className="inline-block max-w-[88%] rounded-2xl rounded-bl-[5px] bg-muted px-3.5 py-2 text-[13.5px]">{narrow.examples[0]}</span>
            </div>
          )}
        </Cell>
      )}
    </section>
  );
}
