'use client';

/**
 * The card of the area's grids, for a plugin, a connector and a skill alike:
 * tile, name and who made it, two lines of description, then what it is and its one
 * action.
 */
import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { Blocks, Cpu, Palette, Plug, ScrollText, type LucideIcon } from 'lucide-react';
import type { BrowseType } from '@/lib/plugin-browse';
import { cn } from '@/lib/utils';
import { Marked } from './row-shell';

/** A grid of cards, one column on a phone. */
export const CARD_COLUMNS = 'm-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(258px,100%),1fr))] gap-3 p-0';

export const TYPE_ICONS: Record<BrowseType, LucideIcon> = { app: Blocks, mcp: Plug, skill: ScrollText, ai: Cpu, look: Palette };

export function KindTag({ tag }: { tag: { type: BrowseType; label: string } }): ReactElement {
  const Icon = TYPE_ICONS[tag.type];
  return (
    <span data-kind-tag={tag.type} className="inline-flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{tag.label}</span>
    </span>
  );
}

export function CardShell({ tile, name, href, badge, subtitle, description, emptyDescription, highlight, extra, footer, action, ...data }: {
  tile: ReactNode;
  name: string;
  href: string;
  badge?: ReactNode;
  subtitle: ReactNode;
  description: string | null;
  emptyDescription?: string;
  highlight?: readonly string[];
  /** Under the description: counts, a warning. */
  extra?: ReactNode;
  footer: ReactNode;
  action: ReactNode;
} & Record<`data-${string}`, string>): ReactElement {
  return (
    <div
      {...data}
      data-layout="card"
      // The card is white on the light page; its hover is a step off it.
      className="relative flex h-full min-w-0 flex-col gap-3 rounded-[20px] bg-card p-4 transition-colors hover:bg-muted [.light_&]:shadow-[0_1px_2px_hsl(20_25%_30%/0.05),0_8px_24px_-16px_hsl(20_30%_30%/0.22)]"
    >
      <div className="flex min-w-0 items-center gap-3">
        {tile}
        <div className="min-w-0 flex-1">
          {/* The badge drops under a long name rather than cutting it. */}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2">
            {/* The whole card is the link: its `after` covers it, the action sits above. */}
            <Link
              href={href}
              className="truncate text-[14.5px] font-semibold after:absolute after:inset-0 after:rounded-[20px] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              <Marked text={name} words={highlight} />
            </Link>
            {badge}
          </div>
          {subtitle && <p className="m-0 truncate text-[12.5px] text-muted-foreground">{subtitle}</p>}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        {(description || emptyDescription) && (
          <p className={cn('m-0 line-clamp-2 break-words text-[13.5px] text-muted-foreground', !description && 'italic opacity-70')}>
            {description ? <Marked text={description} words={highlight} /> : emptyDescription}
          </p>
        )}
        {extra}
      </div>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
        {footer}
        {action && <div className="relative z-[1] ml-auto flex shrink-0 items-center gap-2">{action}</div>}
      </div>
    </div>
  );
}
