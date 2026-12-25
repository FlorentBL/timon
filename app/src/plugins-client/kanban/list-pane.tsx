'use client';

/**
 * The list of the pipelines page (pipelines, step templates). Beside its
 * content in a wide pane; in a narrow one, folded behind a button naming what
 * is shown, and unfolded in the page's own flow so the page keeps one scroll.
 */
import { useId, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export function ListPane({ label, current, icon, dirty, children }: {
  label: string;
  /** The name of what is shown, on the folded list's button. */
  current: string;
  icon?: ReactNode;
  /** Something in the list is unsaved: said on the button too. */
  dirty: boolean;
  children: ReactNode;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const close = () => {
    setOpen(false);
    toggle.current?.focus();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (open && e.key === 'Escape') close();
  };
  return (
    <>
      <button ref={toggle} type="button" data-list-toggle aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}
        onKeyDown={onKeyDown} className="timon-island flex w-full flex-none items-center gap-2.5 px-3 py-2.5 text-left pane-wide:hidden">
        {icon}
        <span className="min-w-0 flex-1 text-[13px] font-semibold [overflow-wrap:anywhere]">
          <span className="sr-only">{label}: </span>{current}
        </span>
        {dirty && (
          <span title={t('kanbanPipelines.edit.unsaved')} className="size-2 flex-none rounded-full bg-warning">
            <span className="sr-only">{t('kanbanPipelines.edit.unsaved')}</span>
          </span>
        )}
        <ChevronDown className={cn('size-4 flex-none text-muted-foreground transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {/* Every button in the list picks or creates something: each folds it back. */}
      <nav id={id} aria-label={label} onKeyDown={onKeyDown}
        onClick={(e) => { if (open && (e.target as Element).closest('button')) close(); }}
        className={cn('timon-island w-full flex-none flex-col gap-4 p-3 pane-wide:flex pane-wide:w-64 pane-wide:overflow-y-auto', open ? 'flex' : 'hidden')}>
        {children}
      </nav>
    </>
  );
}
