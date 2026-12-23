'use client';

/** One entry of the Plugins sidebar: a row of the island, a pill of the narrow band. */
import { useEffect, useRef, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import { cn } from '@/lib/utils';

export const SIDEBAR_ENTRY = 'flex min-h-[34px] w-full items-center gap-2.5 whitespace-nowrap rounded-[10px] px-2.5 text-left text-muted-foreground '
  + 'hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring '
  + 'max-[900px]:min-h-8 max-[900px]:w-auto';

export function SidebarLink({ href, current, icon, count, hot = false, children }: {
  href: string;
  current: boolean;
  icon: ReactNode;
  count?: number | null;
  /** The count calls for an action: the updates waiting. */
  hot?: boolean;
  children: ReactNode;
}): ReactElement {
  const ref = useRef<HTMLAnchorElement>(null);
  // The narrow band scrolls sideways: the page one is on must not start out of sight.
  useEffect(() => {
    if (current) ref.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [current]);
  return (
    <Link
      ref={ref}
      href={href}
      aria-current={current ? 'page' : undefined}
      className={cn(SIDEBAR_ENTRY, current && 'bg-muted font-medium text-foreground hover:bg-muted [&>svg]:text-primary')}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {count !== null && count !== undefined && (
        <span
          className={cn(
            'text-[12px] font-normal tabular-nums',
            hot && 'grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-foreground',
          )}
        >
          {count}
        </span>
      )}
    </Link>
  );
}
