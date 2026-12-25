'use client';

/**
 * A small drawing of Timon whose areas light up where the plugin shows, with
 * the list of those places. The drawing says nothing the list does not, so a
 * screen reader only gets the list.
 */
import { useState, type ReactElement } from 'react';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { ZONES, type Place, type Zone } from './places';

const ZONE_AREAS: Record<Zone, string> = {
  nav: 'col-start-1 row-start-1 row-span-3',
  wl: 'col-start-2 row-start-1',
  wl2: 'col-start-2 row-start-2 row-span-2',
  page: 'col-start-3 row-start-1 row-span-2',
  comp: 'col-start-3 row-start-3',
  isl: 'col-start-4 row-start-1 row-span-2',
  set: 'col-start-4 row-start-3',
  ov: 'absolute bottom-[24%] right-[26%] aspect-square w-[13%] rounded-full',
};

export function WhereItAppears({ places, route }: { places: readonly Place[]; route: string | null }): ReactElement | null {
  const [hot, setHot] = useState<readonly Zone[]>([]);
  if (places.length === 0) return null;
  const lit = new Set<Zone>(places.flatMap((place) => place.zones));

  return (
    <section className="grid items-center gap-6 rounded-2xl bg-card p-5 md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]" data-testid="page-where">
      <div aria-hidden className="relative grid aspect-[16/10] grid-cols-[7%_20%_1fr_20%] grid-rows-[1fr_1fr_17%] gap-1 rounded-xl bg-muted p-[5px]">
        {ZONES.map((zone) => (
          <i
            key={zone}
            data-zone={zone}
            data-lit={lit.has(zone) ? 'true' : undefined}
            data-hot={hot.includes(zone) ? 'true' : undefined}
            className={cn(
              'block rounded-md transition-colors',
              ZONE_AREAS[zone],
              hot.includes(zone) ? 'bg-primary' : lit.has(zone) ? 'bg-primary/40' : zone === 'ov' ? 'bg-transparent' : 'bg-background',
            )}
          />
        ))}
      </div>
      <div className="min-w-0">
        <h2 className="m-0 mb-2 text-[16px] font-semibold">{t('pluginsPlugin.where.title')}</h2>
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {places.map((place) => (
            <li
              key={place.id}
              data-place={place.id}
              onMouseEnter={() => setHot(place.zones)}
              onMouseLeave={() => setHot([])}
              className="-mx-2 rounded-lg px-2 py-1.5 hover:bg-background"
            >
              <span className="block text-[13.5px] font-medium">{t(`pluginsPlugin.where.${place.id}.name`)}</span>
              <span className="block text-[12.5px] text-muted-foreground">
                {place.id === 'page' && route
                  ? t('pluginsPlugin.where.page.at', { route })
                  : t(`pluginsPlugin.where.${place.id}.text`)}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
