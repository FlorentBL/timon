'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

type DataAttributes = Record<`data-${string}`, string>;

/**
 * A free text folded to a few lines, with a toggle shown only when it really
 * overflows. Renders the paragraph and its toggle as siblings: the caller lays
 * them out.
 */
export function ClampedText({ text, children, resetKey = text, clampClass, likelyOverflows, className, boxClassName, expandedClassName, textProps, toggleProps }: {
  text: string;
  /** What is painted when it is more than the bare `text`. */
  children?: ReactNode;
  /** Folds again when it changes: give one to a text that counts time. */
  resetKey?: string;
  /** The `line-clamp-*` class of the folded state. */
  clampClass: string;
  /** The answer when layout cannot be measured (SSR, jsdom, hidden element). */
  likelyOverflows: boolean;
  className?: string;
  /** A padded surface around the text: padding on the clamped box itself would
   *  show the top of its next line. */
  boxClassName?: string;
  /** Bounds the unfolded text, which then scrolls on its own. */
  expandedClassName?: string;
  textProps?: DataAttributes;
  toggleProps?: DataAttributes;
}) {
  const [expanded, setExpanded] = useState(false);
  const [measuredOverflow, setMeasuredOverflow] = useState<boolean | null>(null);
  const [prevKey, setPrevKey] = useState(resetKey);
  const textRef = useRef<HTMLParagraphElement | null>(null);

  if (prevKey !== resetKey) {
    setPrevKey(resetKey);
    setExpanded(false);
    setMeasuredOverflow(null);
  }

  useEffect(() => {
    if (!text || expanded) return;
    const el = textRef.current;
    if (!el) return;
    const measure = () => {
      if (el.clientHeight > 0) setMeasuredOverflow(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);

  const expandable = text ? (measuredOverflow ?? likelyOverflows) : false;
  const paragraph = (
    <p
      ref={textRef}
      {...textProps}
      // A scrolling box must be reachable to be scrolled from the keyboard.
      tabIndex={expanded && expandedClassName ? 0 : undefined}
      className={cn(
        className,
        !expanded && clampClass,
        expanded && expandedClassName && [expandedClassName, 'rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'],
      )}
    >
      {children ?? text}
    </p>
  );

  return (
    <>
      {text && (boxClassName ? <div className={boxClassName}>{paragraph}</div> : paragraph)}
      {expandable && (
        <button
          type="button"
          {...toggleProps}
          aria-expanded={expanded}
          onClick={() => {
            // A folded box keeps its scroll position: it would show the middle.
            if (textRef.current) textRef.current.scrollTop = 0;
            setExpanded((v) => !v);
          }}
          // Inside a draggable card, a press that moves is not a drag of the card.
          draggable
          onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
          className="inline-flex items-center gap-1 self-start rounded text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown className={cn('size-3.5 transition-transform', expanded && 'rotate-180')} aria-hidden="true" />
          {expanded ? t('notifications.showLess') : t('notifications.showMore')}
        </button>
      )}
    </>
  );
}
