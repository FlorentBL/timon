'use client';

/** The frame of a screen of the Plugins area: its column, its heading, its filter field. */
import type { ReactElement, ReactNode } from 'react';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { usePluginsArea } from './area-data';
import { CATALOG_COLUMN, READING_COLUMN } from './column';

/** `reading`: the page of one item, in its narrower column. */
export function Screen({ children, testId, reading = false }: { children: ReactNode; testId: string; reading?: boolean }): ReactElement {
  return (
    <div className={cn(reading ? READING_COLUMN : CATALOG_COLUMN, 'pb-16 pt-[30px] max-[680px]:pt-5')} data-testid={testId}>
      {children}
    </div>
  );
}

export function ScreenHead({ title, subtitle, aside }: { title: string; subtitle?: string | null; aside?: ReactNode }): ReactElement {
  return (
    <header className="flex flex-wrap items-end gap-4">
      <div className="min-w-0">
        <h1 className="m-0 text-[26px] font-semibold leading-tight -tracking-[0.018em] max-[680px]:text-[22px]">{title}</h1>
        {subtitle && <p className="m-0 mt-1.5 max-w-[60ch] text-muted-foreground">{subtitle}</p>}
      </div>
      {aside && <div className="ml-auto max-[680px]:ml-0 max-[680px]:w-full">{aside}</div>}
    </header>
  );
}

export function FilterField({ value, onChange, label, className }: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  className?: string;
}): ReactElement {
  return (
    <div className={cn('relative w-60 max-[680px]:w-full', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={label}
        aria-label={label}
        maxLength={100}
        className="rounded-[11px] border-transparent bg-foreground/[0.05] pl-9 shadow-none focus-visible:border-ring/60"
      />
    </div>
  );
}

/** A fixed composition and the last refusal of a switch, said above the lists. */
export function AreaNotices(): ReactElement {
  const { fixed, failure } = usePluginsArea();
  return (
    <>
      {fixed && <p className="m-0 mt-4 text-sm">{t('freeLicense.plugin_composition_fixed')}</p>}
      {failure && <p className="m-0 mt-4 text-sm text-destructive" role="alert">{failure}</p>}
    </>
  );
}

export function Loading(): ReactElement {
  return <p className="m-0 mt-6 text-sm text-muted-foreground">{t('common.loading')}</p>;
}

/** Writes a view's filters in its address without a history entry per keystroke. */
export function replaceAddress(href: string): void {
  window.history.replaceState(null, '', href);
}
