'use client';

/**
 * The two pieces a `project.signal` line is painted with (client API 24),
 * the product's lines and a plugin's alike, so the card and the panel read as
 * one whoever wrote each line.
 *
 * A line is the picto, one line of state, then its gestures, on ONE row: an
 * indication and its buttons stay together (the maintainer, 03/12/2026). Each gesture is
 * an icon named by a real tooltip, never by the browser's `title` alone, and
 * stays visible: a button that appears on hover pushes its neighbours.
 *
 * On a card the line is compact; in the panel it is a row of the panel's
 * sections, the line's name above its state.
 */

import { forwardRef, type ComponentPropsWithoutRef, type MouseEvent, type ReactElement, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { ChatLink } from '@/components/chat/chat-link';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useProjectSignal } from './project-signal';
import { external } from './external-href';

/** The colour of a line's picto: only what waits for someone stands out. */
export type ProjectSignalLineTone = 'ok' | 'neutral' | 'attention' | 'broken';

const TIP = 'max-w-72 rounded-md bg-popover px-2 py-1 text-[11.5px] font-medium text-popover-foreground shadow-elev-2';

/**
 * The one tint of what waits for someone (`--warning`, muted in both themes)
 * and the red of what is broken. A picto or a dot only, never a line of text:
 * a card keeps at most one coloured mark at rest (the maintainer, 03/12/2026: "a
 * Christmas tree, fluorescent yellow everywhere in dark mode").
 */
export const ATTENTION_TEXT = 'text-warning';
export const BROKEN_TEXT = 'text-red-600 dark:text-red-400/90';

const PICTO_TONE: Record<ProjectSignalLineTone, string> = {
  ok: 'text-muted-foreground',
  neutral: 'text-muted-foreground/60',
  attention: ATTENTION_TEXT,
  broken: BROKEN_TEXT,
};

/** A tooltip on anything: the host's, never the browser's `title`. */
export function Tip({ text, children }: { text: ReactNode; children: ReactElement }): ReactElement {
  if (!text) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className={TIP}>{text}</TooltipContent>
    </Tooltip>
  );
}

export function ProjectSignalLine({ icon, label, text, tone = 'ok', detail, children }: {
  /** The line's picto: a React element. */
  icon: ReactNode;
  /** The line's name ("Git", "Containers"): a tooltip on the card, the title in the panel. */
  label: string;
  /** One line of state. */
  text: ReactNode;
  tone?: ProjectSignalLineTone;
  /** The longer text a tooltip shows on the state; the state itself when absent. */
  detail?: ReactNode;
  /** The gestures, each a `ProjectSignalAction`. */
  children?: ReactNode;
}): ReactElement {
  const mode = useProjectSignal()?.mode ?? 'card';
  const state = typeof text === 'string' || typeof text === 'number' ? text : null;

  if (mode === 'panel') {
    return (
      <TooltipProvider delayDuration={300} skipDelayDuration={300}>
        <div data-project-signal-line={label} data-tone={tone} className="flex min-w-0 items-center gap-3 rounded-lg px-3 py-2.5">
          <span aria-hidden className={cn('flex size-8 shrink-0 items-center justify-center rounded-lg bg-background [&_svg]:size-4', PICTO_TONE[tone])}>
            {icon}
          </span>
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="truncate text-[13px] font-medium">{label}</div>
            <Tip text={detail ?? state}>
              <div tabIndex={detail || state ? 0 : undefined} className="truncate rounded text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">{text}</div>
            </Tip>
          </div>
          {children ? <div className="flex shrink-0 items-center gap-0.5">{children}</div> : null}
        </div>
      </TooltipProvider>
    );
  }

  return (
    <TooltipProvider delayDuration={300} skipDelayDuration={300}>
      <div data-project-signal-line={label} data-tone={tone} className="flex h-6 min-w-0 items-center gap-1.5 text-[11.5px]">
        <Tip text={label}>
          <span role="img" aria-label={label} data-line-picto="" className={cn('flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5', PICTO_TONE[tone])}>
            {icon}
          </span>
        </Tip>
        <Tip text={detail ?? state}>
          <span tabIndex={detail || state ? 0 : undefined} className="min-w-0 flex-1 truncate rounded tabular-nums text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {text}
          </span>
        </Tip>
        {children ? <span className="-mr-1 flex shrink-0 items-center">{children}</span> : null}
      </div>
    </TooltipProvider>
  );
}

// A gesture takes its line's tint on hover only: at rest the line's picto
// already says it, and a second coloured mark on the same row is noise.
const ACTION_TONE = {
  attention: 'text-muted-foreground hover:bg-warning/10 hover:text-warning focus-visible:text-warning',
  broken: 'text-muted-foreground hover:bg-red-500/10 hover:text-red-700 focus-visible:text-red-700 dark:hover:text-red-300 dark:focus-visible:text-red-300',
} as const;

/**
 * An address outside the app, opened in a new tab; one of the app moves the
 * page. `http:` counts as well as `https:`: the containers line opens what a
 * stack publishes, `http://localhost:<port>` or a router without TLS.
 */
export function isExternalHref(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

type GestureLinkProps = Omit<ComponentPropsWithoutRef<'a'>, 'href'> & { href: string };

/**
 * The link of a gesture: a page outside the app opens in a new tab and never
 * goes through the chat navigation (`switchChat`, `preloadChatHref` only read
 * addresses of the app); any other address is a `ChatLink`.
 */
export const GestureLink = forwardRef<HTMLAnchorElement, GestureLinkProps>(function GestureLink({ href, ...rest }, ref) {
  if (isExternalHref(href)) return <a ref={ref} href={href} target="_blank" rel="noreferrer" {...rest} />;
  return <ChatLink ref={ref} href={href} {...rest} />;
});

export function ProjectSignalAction({ label, children, onClick, href, disabled = false, busy = false, tone }: {
  /** What the gesture does, or why it is refused: the tooltip and the accessible name. */
  label: string;
  /** The picto. */
  children: ReactNode;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  /** The gesture runs: a spinner replaces the picto. */
  busy?: boolean;
  tone?: 'attention' | 'broken';
}): ReactElement {
  const mode = useProjectSignal()?.mode ?? 'card';
  const className = cn(
    'inline-flex shrink-0 items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
    mode === 'panel' ? 'size-8 [&_svg]:size-4' : 'size-6 [&_svg]:size-3.5',
    tone ? ACTION_TONE[tone] : 'text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground',
    (disabled || busy) && 'cursor-not-allowed opacity-40 hover:bg-transparent',
  );
  const picto = busy ? <Loader2 aria-hidden className="animate-spin" /> : children;
  // `aria-disabled` rather than `disabled`: a disabled button gets no pointer
  // events, so its tooltip, which says why, would never show.
  const guard = (event: MouseEvent<HTMLElement>) => {
    event.stopPropagation();
    if (disabled || busy) event.preventDefault();
  };

  if (href && !disabled) {
    return <Tip text={label}><GestureLink href={href} aria-label={label} className={className} onClick={guard}>{picto}</GestureLink></Tip>;
  }
  return (
    <Tip text={label}>
      <button
        type="button"
        aria-label={label}
        aria-disabled={disabled || busy || undefined}
        data-busy={busy || undefined}
        className={className}
        onClick={(event) => {
          guard(event);
          if (!disabled && !busy) onClick?.();
        }}
      >
        {picto}
      </button>
    </Tip>
  );
}
