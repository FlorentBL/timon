import type { ReactNode, Ref } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';

import { t as i18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/* ─────────────────────────────────────────────────────────────────
   The find field both searches share (file preview, conversation): the
   query, the count, previous / next, close. It only draws; what is
   searched and how a match is shown is the caller's.
   ──────────────────────────────────────────────────────────────────── */

export function FindBar({ inputRef, query, onQueryChange, label, count, hasMatches, onStep, onClose, className, children }: {
  inputRef: Ref<HTMLInputElement>;
  query: string;
  onQueryChange: (query: string) => void;
  /** What the field searches, said to screen readers. */
  label: string;
  count: string;
  hasMatches: boolean;
  onStep: (direction: 1 | -1) => void;
  onClose: () => void;
  className?: string;
  /** A line under the field. */
  children?: ReactNode;
}) {
  const buttonClass = 'grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40';
  return (
    <div role="search" data-print-hide className={cn('shrink-0 bg-muted/40 px-2 py-1', className)}>
      <div className="flex items-center gap-1">
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); onStep(e.shiftKey ? -1 : 1); }
            else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          }}
          placeholder={i18n('filePreview.findPlaceholder')}
          aria-label={label}
          className="h-7 min-w-0 flex-1 rounded-md bg-field-page px-2 text-[12.5px] text-foreground outline-none ring-1 ring-border placeholder:text-muted-foreground focus:ring-ring [@media_(pointer:coarse)]:text-[16px]"
        />
        <span aria-live="polite" className="min-w-[3.5rem] shrink-0 px-1 text-center text-[11.5px] tabular-nums text-muted-foreground">{count}</span>
        <button type="button" className={buttonClass} disabled={!hasMatches} onClick={() => onStep(-1)} aria-label={i18n('filePreview.findPrevious')} title={i18n('filePreview.findPrevious')}>
          <ChevronUp className="size-3.5" />
        </button>
        <button type="button" className={buttonClass} disabled={!hasMatches} onClick={() => onStep(1)} aria-label={i18n('filePreview.findNext')} title={i18n('filePreview.findNext')}>
          <ChevronDown className="size-3.5" />
        </button>
        <button type="button" className={buttonClass} onClick={onClose} aria-label={i18n('filePreview.findClose')} title={i18n('filePreview.findClose')}>
          <X className="size-3.5" />
        </button>
      </div>
      {children}
    </div>
  );
}
