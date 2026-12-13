import { useEffect, useRef, useState, type RefObject } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';

import { t as i18n } from '@/lib/i18n';
import { clearMatches, findInElement, paintMatches, revealMatch, stepMatch } from '@/lib/file-preview/find';

/* ─────────────────────────────────────────────────────────────────
   Find in the file preview: a field over the document, the number of
   matches, the current one painted apart. Enter / Shift+Enter go to the
   next / previous match, Escape closes the bar (not the preview).
   ──────────────────────────────────────────────────────────────────── */

/** Time for a sheet switched or a document loaded to settle before it is searched again. */
const RESEARCH_DELAY_MS = 60;

export function PreviewFindBar({ target, onClose }: {
  /** The element whose text is searched. */
  target: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<Range[]>([]);
  const [current, setCurrent] = useState(-1);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);

  // Searched again when the document under it changes (another sheet, the
  // document finishing to load), not only when the query does.
  useEffect(() => {
    const root = target.current;
    if (!root) return;
    const run = () => {
      const found = findInElement(root, query);
      setMatches(found);
      setCurrent((index) => (found.length === 0 ? -1 : Math.min(Math.max(index, 0), found.length - 1)));
    };
    run();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new MutationObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(run, RESEARCH_DELAY_MS);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); if (timer) clearTimeout(timer); };
  }, [target, query]);

  useEffect(() => {
    paintMatches(matches, current);
    const active = matches[current];
    if (active) revealMatch(active);
  }, [matches, current]);

  useEffect(() => clearMatches, []);

  const step = (direction: 1 | -1) => setCurrent((index) => stepMatch(index, matches.length, direction));
  const total = matches.length;
  const count = !query.trim() ? '' : total === 0 ? i18n('filePreview.findNone') : i18n('filePreview.findCount', { index: current + 1, total });
  const buttonClass = 'grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40';

  return (
    <div role="search" data-print-hide className="flex shrink-0 items-center gap-1 bg-muted/40 px-2 py-1">
      <input
        ref={input}
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
          else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
        }}
        placeholder={i18n('filePreview.findPlaceholder')}
        aria-label={i18n('filePreview.find')}
        className="h-7 min-w-0 flex-1 rounded-md bg-background px-2 text-[12.5px] text-foreground outline-none ring-1 ring-border placeholder:text-muted-foreground focus:ring-ring [@media_(pointer:coarse)]:text-[16px]"
      />
      <span aria-live="polite" className="min-w-[3.5rem] shrink-0 px-1 text-center text-[11.5px] tabular-nums text-muted-foreground">{count}</span>
      <button type="button" className={buttonClass} disabled={total === 0} onClick={() => step(-1)} aria-label={i18n('filePreview.findPrevious')} title={i18n('filePreview.findPrevious')}>
        <ChevronUp className="size-3.5" />
      </button>
      <button type="button" className={buttonClass} disabled={total === 0} onClick={() => step(1)} aria-label={i18n('filePreview.findNext')} title={i18n('filePreview.findNext')}>
        <ChevronDown className="size-3.5" />
      </button>
      <button type="button" className={buttonClass} onClick={onClose} aria-label={i18n('filePreview.findClose')} title={i18n('filePreview.findClose')}>
        <X className="size-3.5" />
      </button>
    </div>
  );
}
