'use client';

/** The line a list of the area is made of: tile, name, description, what stands under it, one action. */
import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { highlightParts } from '@/lib/plugin-search';
import { cn } from '@/lib/utils';

/** `text` with the searched words marked. */
export function Marked({ text, words }: { text: string; words: readonly string[] | undefined }): ReactNode {
  if (!words?.length) return text;
  return highlightParts(text, words).map((part, index) => (part.mark
    ? <mark key={index} className="-mx-0.5 rounded bg-primary/15 px-0.5 text-primary">{part.text}</mark>
    : part.text));
}

export function RowShell({ tile, name, href, badge, description, meta, notice, action, dense = false, lines, highlight, ...data }: {
  tile: ReactNode;
  name: string;
  href: string;
  badge?: ReactNode;
  description: string | null;
  meta?: ReactNode;
  notice?: ReactNode;
  action: ReactNode;
  dense?: boolean;
  lines?: 1 | 2;
  highlight?: readonly string[];
} & Record<`data-${string}`, string>): ReactElement {
  return (
    <div
      {...data}
      // A row sits on its list's panel: the hover is a step off the panel.
      className={cn('relative flex min-w-0 items-center gap-3.5 rounded-[14px] px-3 transition-colors hover:bg-muted', dense ? 'py-2' : 'py-3')}
    >
      {tile}
      <div className="min-w-0 flex-1">
        {/* The badge drops under a long name rather than cutting it. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2">
          {/* The whole row is the link: its `after` covers it, the action sits above. */}
          <Link
            href={href}
            className={cn(
              'truncate font-semibold after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring',
              dense ? 'text-[13.5px]' : 'text-[14.5px]',
            )}
          >
            <Marked text={name} words={highlight} />
          </Link>
          {badge}
        </div>
        {description && (
          <p className={cn('m-0 text-muted-foreground', lines === 2 ? 'line-clamp-2' : 'line-clamp-1', dense ? 'text-[12.5px]' : 'text-[13.5px]')}>
            <Marked text={description} words={highlight} />
          </p>
        )}
        {meta}
        {notice}
      </div>
      {action && <div className="relative z-[1] flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}
