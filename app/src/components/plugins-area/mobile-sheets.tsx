'use client';

/** The two panels that come up from the bottom of a narrow screen: the filters, and "+". */
import { useRef, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { t } from '@/lib/i18n';
import type { MobileFilters } from './mobile-filters';
import type { SpaceGesture } from './space-nav';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const HEAD_BUTTON = `h-9 rounded-lg px-2 text-[14px] font-semibold text-primary ${FOCUS}`;

function BottomSheet({ open, onClose, title, aside, onCloseAutoFocus, children }: {
  open: boolean;
  onClose: () => void;
  title: string;
  aside: ReactNode;
  /** Where the focus goes back: the sheet has no trigger Radix knows. */
  onCloseAutoFocus: (event: Event) => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent
        side="bottom"
        aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}
        // The sheet's own cross would sit on the head's button.
        className="max-h-[88dvh] overflow-y-auto rounded-t-[26px] bg-background px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-5 [&>button]:hidden"
      >
        <div className="flex min-h-9 items-center justify-between gap-3">
          <SheetTitle className="text-[18px]">{title}</SheetTitle>
          {aside}
        </div>
        {/* Wrapped: the rule above hides the sheet's own buttons, not these. */}
        <div>{children}</div>
      </SheetContent>
    </Sheet>
  );
}

export function FilterSheet({ open, onClose, onCloseAutoFocus, filters }: {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  filters: MobileFilters;
}): ReactElement {
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
      title={t('pluginsArea.mobile.filters')}
      aside={filters.active.length > 0 && (
        <Link href={filters.clearHref} className={`${HEAD_BUTTON} inline-flex items-center`}>{t('pluginsArea.mobile.clearAll')}</Link>
      )}
    >
      {filters.groups.map((group) => (
        <div key={group.id} role="group" aria-label={group.label}>
          <h3 className="m-0 mb-2 mt-3.5 text-[13px] font-medium text-muted-foreground">{group.label}</h3>
          <div className="grid grid-cols-2 gap-[7px]">
            {group.options.map((option) => (
              <Link
                key={option.id}
                href={option.href}
                aria-current={option.current ? 'true' : undefined}
                className={`flex min-h-11 min-w-0 items-center justify-between gap-1.5 rounded-[13px] bg-card px-3 py-1.5 leading-tight aria-[current=true]:bg-primary aria-[current=true]:font-semibold aria-[current=true]:text-primary-foreground ${FOCUS}`}
              >
                <span className="min-w-0 break-words">{option.label}</span>
                {option.count !== null && (
                  <span className={`text-[12px] tabular-nums ${option.current ? '' : 'text-muted-foreground'}`}>{option.count}</span>
                )}
              </Link>
            ))}
          </div>
        </div>
      ))}
      <button type="button" onClick={onClose} className={`mt-4 h-12 w-full rounded-[15px] bg-primary font-semibold text-primary-foreground ${FOCUS}`}>
        {t('pluginsArea.mobile.showResults')}
      </button>
    </BottomSheet>
  );
}

const ACTION = `mt-2 flex min-h-[58px] w-full items-center gap-3.5 rounded-[15px] bg-card px-3.5 py-2.5 text-left ${FOCUS}`;

export function AddSheet({ open, onClose, onCloseAutoFocus, gestures }: {
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  gestures: SpaceGesture[];
}): ReactElement {
  // A gesture run here opens a dialog, which holds the focus from then on.
  const ran = useRef(false);
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={t('pluginsArea.mobile.add')}
      aside={<button type="button" onClick={onClose} className={HEAD_BUTTON}>{t('common.close')}</button>}
      onCloseAutoFocus={(event) => {
        if (ran.current) event.preventDefault();
        else onCloseAutoFocus(event);
        ran.current = false;
      }}
    >
      <div className="mt-1">
        {[...gestures].sort((a, b) => a.sheet.rank - b.sheet.rank).map((gesture) => {
          const Icon = gesture.sheet.icon;
          const words = (
            <>
              <Icon className="size-[18px] shrink-0" aria-hidden />
              <span className="min-w-0">
                <span className="block font-semibold">{gesture.sheet.title}</span>
                <span className="block text-[13px] text-muted-foreground">{gesture.sheet.text}</span>
              </span>
            </>
          );
          return gesture.href !== undefined ? (
            <Link key={gesture.id} href={gesture.href} onClick={onClose} className={ACTION}>{words}</Link>
          ) : (
            <button key={gesture.id} type="button" onClick={() => { ran.current = true; onClose(); gesture.run?.(); }} className={ACTION}>
              {words}
            </button>
          );
        })}
      </div>
    </BottomSheet>
  );
}
