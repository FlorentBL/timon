/** The facts beside an item's page: what it is and where it comes from. */
import type { ReactElement, ReactNode } from 'react';
import { t } from '@/lib/i18n';

export function ItemDetails({ facts }: { facts: readonly { label: string; value: ReactNode }[] }): ReactElement {
  return (
    <section className="rounded-2xl bg-card px-4 py-3.5">
      <h2 className="m-0 text-[13px] font-semibold">{t('pluginsArea.items.details')}</h2>
      <dl className="m-0 mt-2 flex flex-col gap-2">
        {facts.map((fact) => (
          <div key={fact.label} className="flex flex-wrap justify-between gap-x-3 text-[13px]">
            <dt className="text-muted-foreground">{fact.label}</dt>
            <dd className="m-0 min-w-0 break-words">{fact.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
