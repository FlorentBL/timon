'use client';

/**
 * The canvas's workspaces on a phone: a drawer of three steps, risen from the
 * page's bottom bar.
 *
 * - Closed, a chip in the bar names the workspace in force, in its colour.
 * - Half open, the drawer holds the occupant of `agents.workspace.selector`
 *   (the product's wheel of cards), as tall as it is.
 * - Fully open, it fills the page under its top bar with the workspaces'
 *   cards as a carousel (`workspaces-carousel.tsx`).
 *
 * A tap on the chip or a swipe up from it opens the drawer half way; from
 * there a drag moves it to the step its speed points to, its handle goes to
 * the other step, Escape goes down one, its close button or the scrim closes
 * it, and so does a workspace chosen. The focus then goes back to the chip.
 *
 * The selector is the canvas's, unchanged but for `placement: 'sheet'` and
 * `close()`: the occupant paints the same choices and only learns where it
 * stands. The drawer is the page's `SteppedSheet`, portalled to the body but
 * kept to the page's box (`page-frame.tsx`).
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronUp } from 'lucide-react';
import { AGENTS_WORKSPACE_SELECTOR_SLOT, AgentsWorkspaceSelectorContext, type AgentsWorkspaceSelector } from '@/lib/agents-workspace-selector';
import { SlotSingle } from '@/lib/plugin-host/render';
import { t } from '@/lib/i18n';
import { WorkspaceLogo } from '@/components/workspace-logo';
import { SHEET_LOWER_LAYER, SHEET_UPPER_LAYER, SteppedSheet, type SheetStep } from './bottom-sheet';
import { PageFrameProbe } from './page-frame';
import { WorkspacesCarousel } from './workspaces-carousel';

/** A press on the chip that ran this far up, more than sideways, opens the drawer. */
const SWIPE_UP = 24;

/** The dot of the chip: the workspace's colour, the accent for every workspace, muted for none. */
function dotColour(selector: AgentsWorkspaceSelector): string {
  const choice = selector.workspaces.find((candidate) => candidate.key === selector.active);
  if (!choice || choice.kind === 'all') return 'hsl(var(--primary))';
  if (choice.kind === 'unassigned') return 'hsl(var(--muted-foreground))';
  return choice.color || 'hsl(var(--primary))';
}

export function WorkspaceSheetChip({ selector }: { selector: AgentsWorkspaceSelector }) {
  const id = useId();
  const chip = useRef<HTMLButtonElement>(null);
  const frame = useRef<HTMLSpanElement>(null);
  const [step, setStep] = useState<SheetStep>(0);
  const current = selector.workspaces.find((choice) => choice.key === selector.active) ?? null;
  const name = current?.name ?? '';
  // "All workspaces" does not fit beside the bar's buttons on a phone: the chip says "All", its label the whole name.
  const shown = current?.kind === 'all' ? t('agentsMobile.all') : name;

  const move = useCallback((next: SheetStep, restore = true) => {
    setStep(next);
    if (next === 0 && restore) chip.current?.focus({ preventScroll: true });
  }, []);
  const inSheet = useMemo<AgentsWorkspaceSelector>(
    () => ({ ...selector, placement: 'sheet', close: () => move(0) }),
    [selector, move],
  );

  /** A swipe up from the chip opens the drawer, before the finger is lifted. */
  const swipe = useRef<{ id: number; x: number; y: number; opened: boolean } | null>(null);
  const suppressClick = useRef(false);
  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || step !== 0) return;
    swipe.current = { id: event.pointerId, x: event.clientX, y: event.clientY, opened: false };
    // Held, the release and its click land on the chip, not on the drawer that rose under the finger.
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* pointer already gone */ }
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const press = swipe.current;
    if (!press || press.id !== event.pointerId || press.opened) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (dy > -SWIPE_UP || -dy <= Math.abs(dx)) return;
    press.opened = true;
    suppressClick.current = true;
    setStep(1);
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const press = swipe.current;
    if (!press || press.id !== event.pointerId) return;
    swipe.current = null;
    try { event.currentTarget.releasePointerCapture?.(press.id); } catch { /* never captured */ }
    if (press.opened) window.setTimeout(() => { suppressClick.current = false; }, 0);
  };

  const label = t('agentsMobile.workspace', { name });
  return <>
    <PageFrameProbe ref={frame} />
    <button
      ref={chip}
      type="button"
      data-agents-workspace-chip
      aria-haspopup="dialog"
      aria-expanded={step > 0}
      aria-controls={step > 0 ? id : undefined}
      aria-label={label}
      title={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClick={() => {
        if (suppressClick.current) { suppressClick.current = false; return; }
        if (step > 0) move(0);
        else setStep(1);
      }}
      className="flex h-11 w-full min-w-0 touch-none select-none items-center gap-1.5 rounded-full bg-muted/70 pl-3 pr-2 text-[13px] font-medium text-foreground transition-colors motion-reduce:transition-none hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent aria-expanded:text-accent-foreground"
    >
      {current?.logo
        ? <WorkspaceLogo src={current.logo} className="size-5" />
        : <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: dotColour(selector) }} />}
      <span className="min-w-0 flex-1 truncate text-start">{shown}</span>
      <ChevronUp aria-hidden className="size-4 shrink-0" />
    </button>
    {step > 0 && createPortal(
      <WorkspaceSheet id={id} step={step as 1 | 2} selector={inSheet} onStep={move} frame={frame} />,
      document.body,
    )}
  </>;
}

function WorkspaceSheet({ id, step, selector, onStep, frame }: {
  id: string;
  step: 1 | 2;
  selector: AgentsWorkspaceSelector;
  onStep: (step: SheetStep, restore?: boolean) => void;
  frame: RefObject<HTMLElement | null>;
}) {
  const lower = useRef<HTMLDivElement>(null);
  // The carousel loads the Workspaces view's data: it is mounted once the drawer heads for the top, then kept.
  const [upper, setUpper] = useState(step === 2);
  useEffect(() => { if (step === 2) setUpper(true); }, [step]);
  const rise = useCallback(() => setUpper(true), []);
  const open = useCallback((key: string) => {
    selector.select(key);
    onStep(0, true);
  }, [selector, onStep]);

  return <SteppedSheet
    id={id}
    name="agents-workspace-sheet"
    title={t(step === 2 ? 'agentsViews.workspaces' : 'agentsWheel.label')}
    step={step}
    onStep={onStep}
    onRise={rise}
    frame={frame}
    lower={lower}
    handleLabel={t(step === 2 ? 'agentsMobile.collapseWorkspaces' : 'agentsMobile.expandWorkspaces')}
    // The card in the middle takes the focus: the arrows turn the wheel, or the carousel, at once.
    initialFocus={(panel) => panel.querySelector<HTMLElement>(step === 2 ? '[data-carousel-centre] a' : '[data-wheel-card][data-centre]')}
  >
    <div className="relative min-h-0 flex-1">
      {/* The fan's lowest corners may run into the drawer's foot, not past it. */}
      <div
        ref={lower}
        inert={step === 2 || undefined}
        className={`${SHEET_LOWER_LAYER} absolute inset-x-0 top-0 px-2`}
        style={{ '--workspace-dock-floor': '24px' } as CSSProperties}
      >
        <AgentsWorkspaceSelectorContext.Provider value={selector}>
          <SlotSingle name={AGENTS_WORKSPACE_SELECTOR_SLOT} />
        </AgentsWorkspaceSelectorContext.Provider>
      </div>
      {upper && <div inert={step === 1 || undefined} className={`${SHEET_UPPER_LAYER} absolute inset-0`}>
        <WorkspacesCarousel active={selector.active} onOpen={open} />
      </div>}
    </div>
  </SteppedSheet>;
}
