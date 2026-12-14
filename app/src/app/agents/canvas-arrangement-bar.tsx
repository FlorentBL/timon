'use client';

/**
 * The canvas's arrangement buttons, at its bottom left: Free
 * constellation, Circle, Line, Org chart. Free constellation is the slot's
 * fallback, the reporting graph with its forces: the way out of an
 * arrangement, which is remembered across reloads. The pressed arrangement,
 * selected again, goes back there too. On a phone the same four are entries
 * of the bottom bar's menu, under the views.
 */
import { useRef, type ReactNode } from 'react';
import { Check, Orbit } from 'lucide-react';
import { MenuActionItem } from '@/components/ui/menu-action-item';
import type { AgentsViewEntry } from '@/lib/agents-views';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { ARRANGEMENTS } from './canvas-arrangements';
import { StyleIcon } from './canvas-style-menu';
import { useNoticesAbove } from './agents-view-selector';

type Choice = { key: string; label: string; icon: ReactNode; on: boolean; title: string; target: string };

/** The buttons the bar and the menu show: the fallback first, as Free constellation, then the arrangements. */
function arrangementChoices(styles: readonly AgentsViewEntry[], active: string | null): Choice[] {
  const fallback = styles.find((style) => style.isDefault) ?? null;
  const arrangements = ARRANGEMENTS.flatMap((key) => styles.filter((style) => style.key === key));
  if (!arrangements.length) return [];
  const free: Choice[] = fallback ? [{
    key: fallback.key,
    label: t('agentsArrangement.free'),
    icon: <Orbit className="size-4 shrink-0" />,
    on: fallback.key === active,
    title: t('agentsArrangement.free'),
    target: fallback.key,
  }] : [];
  return [...free, ...arrangements.map((style) => {
    const on = style.key === active;
    const back = on && fallback && fallback.key !== style.key ? fallback : null;
    return {
      key: style.key,
      label: style.label,
      icon: <StyleIcon style={style} />,
      on,
      title: back ? t('agentsArrangement.back', { name: style.label, fallback: t('agentsArrangement.free') }) : style.label,
      target: back ? back.key : style.key,
    };
  })];
}

/**
 * The bottom left corner of the canvas on a computer, where its style
 * buttons stand (the arrangements, and a plugin's styles): the view selector
 * is at the top of the page. The workspace dock and the canvas's fit measure
 * it by its marker; the notice cards stack above it while it is painted.
 */
export function CanvasStyleCorner({ children }: { children: ReactNode }) {
  const corner = useRef<HTMLDivElement>(null);
  // Measured, so an empty corner (no arrangement, one style) lifts nothing: it has no box.
  useNoticesAbove(corner, true, 'canvas-styles');
  return <div
    ref={corner}
    data-agents-bottom-left
    className="fixed bottom-4 left-[calc(var(--timon-nav-w)+16px)] z-[5] flex items-center gap-2 empty:hidden"
  >
    {children}
  </div>;
}

export function CanvasArrangementBar({ styles, active, select }: {
  /** Every style of `agents.canvas.style`: the bar shows the arrangements among them. */
  styles: readonly AgentsViewEntry[];
  /** Key of the style on screen. */
  active: string | null;
  select: (key: string) => void;
}) {
  const choices = arrangementChoices(styles, active);
  if (!choices.length) return null;
  return <div
    role="group"
    aria-label={t('agentsArrangement.label')}
    data-agents-arrangements
    className="pointer-events-auto flex items-center gap-0.5 rounded-xl bg-card/90 p-1 shadow-elev-1"
  >
    {choices.map((choice) => {
      const on = choice.on;
      return <button
        key={choice.key}
        type="button"
        data-arrangement={choice.key}
        aria-pressed={on}
        aria-label={choice.label}
        title={choice.title}
        onClick={() => select(choice.target)}
        // The picto has no colour of its own: it takes the button's, at rest, on hover, on focus and pressed.
        className={cn(
          'grid size-8 place-items-center rounded-lg transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          on
            ? 'bg-primary text-primary-foreground hover:bg-primary/90'
            : 'text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground',
        )}
      >
        {choice.icon}
      </button>;
    })}
  </div>;
}

/** The same choices as menu entries (the phone bar's menu, under the views), the one on screen checked; an arrangement chosen again goes back to the fallback. */
export function CanvasArrangementMenuItems({ styles, active, select }: {
  styles: readonly AgentsViewEntry[];
  active: string | null;
  select: (key: string) => void;
}) {
  const choices = arrangementChoices(styles, active);
  if (!choices.length) return null;
  return <div role="group" aria-label={t('agentsArrangement.label')} data-agents-arrangements>
    {/* Sets the arrangements apart from the views above them, whose entries look alike. */}
    <p aria-hidden className="px-2.5 pb-0.5 pt-1 text-[11px] font-medium text-muted-foreground">{t('agentsArrangement.label')}</p>
    {choices.map((choice) => <MenuActionItem
      key={choice.key}
      role="menuitemcheckbox"
      aria-checked={choice.on}
      data-arrangement={choice.key}
      icon={choice.icon}
      title={choice.title}
      onClick={() => select(choice.target)}
    >
      <span className="min-w-0 flex-1 truncate">{choice.label}</span>
      {choice.on && <Check aria-hidden className="size-4 shrink-0" />}
    </MenuActionItem>)}
  </div>;
}
