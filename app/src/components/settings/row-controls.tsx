'use client';

import type { ReactElement } from 'react';
import { cn } from '@/lib/utils';

/**
 * A choice among two or three options, as the action of a settings row: one
 * plate, the chosen side raised (the look of the workspace background's
 * pattern / photo switch). Wider lists go through a `Select`.
 */
export function SegmentedChoice<T extends string>({ label, options, value, disabled, onChoose, name }: {
  label: string;
  options: readonly { id: T; label: string }[];
  value: T;
  disabled?: boolean;
  onChoose: (id: T) => void;
  /** Written as `data-choice` on the group and `data-option` on each button, for tests and probes. */
  name?: string;
}): ReactElement {
  return (
    <div role="group" aria-label={label} data-choice={name} className={cn('inline-flex shrink-0 gap-1 rounded-lg bg-foreground/[0.05] p-1', disabled && 'pointer-events-none opacity-60')}>
      {options.map((option) => {
        const chosen = option.id === value;
        return (
          <button
            key={option.id}
            type="button"
            aria-pressed={chosen}
            disabled={disabled}
            data-option={option.id}
            onClick={() => { if (!chosen) onChoose(option.id); }}
            className={cn(
              'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              chosen ? 'bg-field-page text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** A colour picker as a row's action: the swatch is the button. */
export function ColorAction({ value, label, disabled, onChange, ...data }: {
  value: string;
  label: string;
  disabled?: boolean;
  onChange: (hex: string) => void;
  [data: `data-${string}`]: string | undefined;
}): ReactElement {
  return (
    <input
      type="color"
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      aria-label={label}
      title={label}
      className="h-8 w-10 shrink-0 cursor-pointer rounded-md border border-border bg-transparent p-0.5 disabled:cursor-not-allowed disabled:opacity-60"
      {...data}
    />
  );
}
