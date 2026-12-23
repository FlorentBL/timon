'use client';

/** The plugin's screenshots: one large, the others as thumbnails under it. */
import { useState, type ReactElement } from 'react';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export function Gallery({ slides, name }: { slides: readonly string[]; name: string }): ReactElement | null {
  const [chosen, setChosen] = useState(0);
  if (slides.length === 0) return null;
  const index = chosen < slides.length ? chosen : 0;

  return (
    <div className="flex flex-col gap-2" data-testid="page-gallery">
      {/* A file of the daemon (`/api/ui/…`), which next/image would only proxy again. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={slides[index]}
        alt={t('pluginsPlugin.shot', { number: index + 1, name })}
        className="aspect-[16/10] w-full rounded-2xl bg-card object-contain"
      />
      {slides.length > 1 && (
        <div className="flex gap-2 overflow-x-auto p-0.5">
          {slides.map((slide, number) => (
            <button
              key={slide}
              type="button"
              onClick={() => setChosen(number)}
              aria-pressed={number === index}
              aria-label={t('pluginsPlugin.shotPick', { number: number + 1 })}
              className={cn(
                'h-14 w-24 shrink-0 overflow-hidden rounded-lg bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                number === index ? 'ring-2 ring-primary' : 'opacity-70 hover:opacity-100',
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={slide} alt="" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
