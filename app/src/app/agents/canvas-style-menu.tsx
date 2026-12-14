'use client';

import { Shapes } from 'lucide-react';
import { Picto } from '@/components/picto';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/lib/i18n';
import type { AgentsViewEntry } from '@/lib/agents-views';
import { isArrangement } from './canvas-arrangements';

/** A style's picto, in the colour of what holds it. */
export function StyleIcon({ style }: { style: AgentsViewEntry }) {
  if (style.Icon) return <style.Icon className="size-4 shrink-0" />;
  if (style.icon) return <Picto icon={style.icon} className="size-4 shrink-0" />;
  return <Shapes className="size-4 shrink-0" />;
}

/**
 * Lists the styles of the `agents.canvas.style` slot, but the arrangements,
 * which have their own buttons. One style left leaves no choice to offer:
 * nothing is painted until a plugin adds another. On a computer it stands
 * beside the arrangements at the bottom left and opens upward; on a phone,
 * with the canvas's top-right controls.
 */
export function CanvasStyleMenu({ styles, active, select, corner = 'top-right' }: {
  styles: readonly AgentsViewEntry[];
  active: AgentsViewEntry;
  select: (key: string) => void;
  corner?: 'top-right' | 'bottom-left';
}) {
  const offered = styles.filter((style) => !isArrangement(style.key));
  if (offered.length < 2) return null;
  // An arrangement on screen checks no item: the trigger shows the style it would go back to.
  const shown = offered.find((style) => style.key === active.key) ?? offered.find((style) => style.isDefault) ?? offered[0]!;
  const label = t('agentsPage.graph.style');
  return <DropdownMenu>
    <DropdownMenuTrigger
      aria-label={label}
      title={label}
      className="flex size-9 items-center justify-center rounded-lg bg-card/90 text-muted-foreground shadow-elev-1 transition-colors hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <StyleIcon style={shown} />
    </DropdownMenuTrigger>
    <DropdownMenuContent align={corner === 'bottom-left' ? 'start' : 'end'} side={corner === 'bottom-left' ? 'top' : 'bottom'} aria-label={label}>
      <DropdownMenuRadioGroup value={active.key} onValueChange={select}>
        {offered.map((style) => <DropdownMenuRadioItem key={style.key} value={style.key} className="gap-2">
          <StyleIcon style={style} />
          {style.label}
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}
