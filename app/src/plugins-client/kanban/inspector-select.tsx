'use client';

/**
 * The list control of the pipeline inspector: one bordered style for every
 * list of a step (the model pickers' triggers use the same surface), with the
 * browser's own arrow replaced by a chevron that keeps its distance from the
 * border, as the other drawn lists of the app do (`app/agents/queue-rail.tsx`).
 */
import type { ComponentPropsWithoutRef, ReactElement } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

/** The surface every list and list-like trigger of the inspector shares. */
export const INSPECTOR_FIELD = 'h-8 min-w-0 rounded-md border border-input bg-muted/40 text-[12.5px] [@media_(pointer:coarse)]:text-[16px]';

/** A native select drawn with the inspector's surface and its own chevron. */
export function InspectorSelect({ className, children, ...props }: ComponentPropsWithoutRef<'select'>): ReactElement {
  return (
    <span className="relative inline-flex min-w-0">
      <select {...props}
        className={cn(INSPECTOR_FIELD, 'w-full cursor-pointer appearance-none pl-2 pr-8 disabled:cursor-default disabled:opacity-60', className)}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
    </span>
  );
}
