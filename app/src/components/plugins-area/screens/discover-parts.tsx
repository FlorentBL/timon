'use client';

/** The pieces only Discover draws under its bento: a section and its shelf. */
import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { t } from '@/lib/i18n';
import type { PluginView } from '@/lib/plugin-view';
import { RowList } from '../pieces';
import { DirectoryAction, ViewRow } from '../view-row';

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

/** Short rows, two columns: the name, one line, the action. */
export function Shelf({ views }: { views: PluginView[] }): ReactElement {
  return (
    <RowList columns={2}>
      {views.map((view) => <ViewRow key={view.id} view={view} bare action={<DirectoryAction view={view} />} />)}
    </RowList>
  );
}
