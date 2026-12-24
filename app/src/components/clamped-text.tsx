'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

type DataAttributes = Record<`data-${string}`, string>;

/**
 * A free text folded to a few lines, with a toggle shown only when it really
 * overflows. Renders the paragraph and its toggle as siblings: the caller lays
 * them out.
 */
export function ClampedText({ text, clampClass, likelyOverflows, className, textProps, toggleProps }: {
  text: string;
  /** The `line-clamp-*` class of the folded state. */
  clampClass: string;
  /** The answer when layout cannot be measured (SSR, jsdom, hidden element). */
  likelyOverflows: boolean;
  className?: string;
  textProps?: DataAttributes;
  toggleProps?: DataAttributes;
}) {
  const [expanded, setExpanded] = useState(false);
  const [measuredOverflow, setMeasuredOverflow] = useState<boolean | null>(null);
  const [prevText, setPrevText] = useState(text);
  const textRef = useRef<HTMLParagraphElement | null>(null);

  if (prevText !== text) {
    setPrevText(text);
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

  return (
    <>
      {text && (
        <p ref={textRef} {...textProps} className={cn(className, !expanded && clampClass)}>
          {text}
        </p>
      )}
      {expandable && (
        <button
          type="button"
          {...toggleProps}
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1 self-start rounded text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown className={cn('size-3.5 transition-transform', expanded && 'rotate-180')} aria-hidden="true" />
          {expanded ? t('notifications.showLess') : t('notifications.showMore')}
        </button>
      )}
    </>
  );
}
