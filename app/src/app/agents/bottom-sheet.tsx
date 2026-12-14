'use client';

/**
 * A drawer risen from the bottom of the Agents page on a phone: a scrim over
 * the page, a handle, a title, a close button, and what the caller puts in.
 * It closes on a swipe down, Escape, a tap on the scrim or its close button;
 * the caller gives the focus back to whatever opened it.
 *
 * The drawer and its scrim are portalled to the body by the caller but keep to
 * the page's box: the screen alone, the island when the screen is split
 * (`page-frame.tsx`). Its foot follows the soft keyboard (`visualViewport`):
 * a field at the bottom of the drawer stays above it.
 */
import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { NativeViewCover } from '@/lib/native-view-cover';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { readPageFrame, usePageFrame, type PageFrame } from './page-frame';

/** A press that ran this far down, more than sideways, drags the drawer. */
const DRAG_START = 8;
/** Released this far down, the drawer closes; less, it springs back. */
const CLOSE_AT = 72;
/** A `fill` drawer's height, as a share of the page's box: never more. */
const SHEET_FILL_SHARE = 0.6;
/** What a drawer squeezed by the keyboard keeps free under the page's top bar. */
const SHEET_TOP_ROOM = 8;

const FOCUSABLE = 'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])';

/** A modal drawer keeps the focus: Tab runs round what it holds. */
function keepFocusIn(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== 'Tab') return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter((el) => !el.closest('[inert], [aria-hidden="true"]'));
  if (!items.length) return;
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const at = document.activeElement;
  if (event.shiftKey && (at === first || at === event.currentTarget)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && at === last) { event.preventDefault(); first.focus(); }
}

export function BottomSheet({ id, name, title, onClose, frame, initialFocus, dragFrom = 'sheet', fill = false, under = false, children }: {
  id: string;
  /** Names the drawer's data attributes: `data-<name>`, `data-<name>-scrim`, `data-<name>-close`. */
  name: string;
  title: string;
  onClose: (restore?: boolean) => void;
  /** The page's frame probe: the scrim covers the page's box, the drawer stands at its foot. */
  frame: RefObject<HTMLElement | null>;
  /** What takes the focus once the content has painted; the drawer itself until then. */
  initialFocus?: (panel: HTMLElement) => HTMLElement | null;
  /**
   * Where a swipe down drags the drawer from: anywhere (`sheet`), or only its
   * head (`head`), when the content scrolls or takes text.
   */
  dragFrom?: 'sheet' | 'head';
  /**
   * The drawer holds a fixed height, 60% of the page's box at most (less when
   * the keyboard leaves less room), the content scrolling within it. A number
   * is that share instead of 60%.
   */
  fill?: boolean | number;
  /**
   * The drawer stands under the page's dialogs and menus (z-50), like the
   * stepped one: what its content opens (a "…" menu, a confirmation) shows
   * over it.
   */
  under?: boolean;
  children: ReactNode;
}) {
  const share = typeof fill === 'number' ? fill : SHEET_FILL_SHARE;
  const panel = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const initialRef = useRef(initialFocus);
  initialRef.current = initialFocus;

  const place = ({ box, content }: PageFrame) => {
    const shade = scrim.current;
    if (shade) Object.assign(shade.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const el = panel.current;
    if (!el) return;
    // The soft keyboard shrinks the visual viewport only: the drawer's foot rises to its top edge.
    const vv = window.visualViewport;
    const visibleFoot = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const foot = Math.min(box.top + box.height, visibleFoot);
    const keyboard = foot < box.top + box.height - 1;
    if (keyboard) el.dataset.keyboard = '';
    else delete el.dataset.keyboard;
    Object.assign(el.style, {
      left: `${content.left}px`,
      width: `${content.width}px`,
      bottom: `${window.innerHeight - foot}px`,
      // Its full height from the start: a list that shrinks as one types would make the drawer jump.
      height: fill ? `${Math.max(0, Math.min(box.height * share, foot - content.top - SHEET_TOP_ROOM))}px` : '',
    });
  };
  usePageFrame(frame, true, place);
  const placeRef = useRef(place);
  placeRef.current = place;
  useLayoutEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const run = () => { if (frame.current) placeRef.current(readPageFrame(frame.current)); };
    vv.addEventListener('resize', run);
    vv.addEventListener('scroll', run);
    return () => {
      vv.removeEventListener('resize', run);
      vv.removeEventListener('scroll', run);
    };
  }, [frame]);
  const drag = useRef<{ id: number; x: number; y: number; following: boolean } | null>(null);

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    // The content takes the focus once it has painted (a slot's occupant may paint a frame later).
    const frame = requestAnimationFrame(() => {
      initialRef.current?.(el)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const follow = (dy: number | null) => {
    const el = panel.current;
    if (!el) return;
    el.style.transform = dy === null ? '' : `translate3d(0, ${Math.max(0, dy)}px, 0)`;
    if (dy === null) delete el.dataset.dragging;
    else el.dataset.dragging = '';
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (dragFrom === 'head' && !(event.target instanceof Node && head.current?.contains(event.target))) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, following: false };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const press = drag.current;
    if (!press || press.id !== event.pointerId) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (!press.following) {
      // Sideways is the content's (a wheel turns), up is nothing: only a press that runs down drags the drawer.
      if (Math.abs(dx) >= DRAG_START || dy <= -DRAG_START) { drag.current = null; return; }
      if (dy < DRAG_START || dy <= Math.abs(dx)) return;
      press.following = true;
      // Captured, the release lands on the drawer: what the finger ends on is not chosen.
      try { event.currentTarget.setPointerCapture?.(press.id); } catch { /* pointer already gone */ }
    }
    follow(dy);
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const press = drag.current;
    if (!press || press.id !== event.pointerId) return;
    drag.current = null;
    if (!press.following) return;
    try { event.currentTarget.releasePointerCapture?.(press.id); } catch { /* never captured */ }
    if (event.type === 'pointerup' && event.clientY - press.y >= CLOSE_AT) onClose(true);
    else follow(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // A menu or a dialog the content opened is portalled out of the drawer: its keys are its own.
    if (event.defaultPrevented || !(event.target instanceof Node && event.currentTarget.contains(event.target))) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
      return;
    }
    keepFocusIn(event);
  };

  return <>
    <NativeViewCover />
    <div
      ref={scrim}
      {...{ [`data-${name}-scrim`]: '' }}
      aria-hidden
      onClick={() => onClose(true)}
      className={cn('fixed inset-0 bg-black/40 motion-safe:animate-in motion-safe:fade-in-0', under ? 'z-[48]' : 'z-[60]')}
    />
    <div
      ref={panel}
      id={id}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
      {...{ [`data-${name}`]: '' }}
      data-agents-context-local=""
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onContextMenu={(event) => event.stopPropagation()}
      className={cn(
        'agents-bottom-sheet fixed inset-x-0 bottom-0 rounded-t-2xl bg-popover pb-[calc(env(safe-area-inset-bottom,0px)+24px)] text-popover-foreground data-[keyboard]:pb-2 shadow-elev-3 outline-none motion-safe:animate-in motion-safe:slide-in-from-bottom motion-safe:duration-200',
        under ? 'z-[49]' : 'z-[61]',
        dragFrom === 'sheet' && 'touch-none select-none',
        fill && 'flex flex-col',
      )}
    >
      <div ref={head} className={cn('shrink-0', dragFrom === 'head' && 'touch-none select-none')}>
        <div aria-hidden className="flex justify-center pt-2">
          <span className="h-1 w-10 rounded-full bg-muted-foreground/40" />
        </div>
        <div className="flex items-center justify-between gap-2 pl-4 pr-1.5">
          <h2 id={`${id}-title`} className="truncate text-sm font-semibold">{title}</h2>
          <button
            type="button"
            {...{ [`data-${name}-close`]: '' }}
            aria-label={t('agentsMobile.close')}
            title={t('agentsMobile.close')}
            onClick={() => onClose(true)}
            className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X aria-hidden className="size-5" />
          </button>
        </div>
      </div>
      {children}
      <style>{`
        .agents-bottom-sheet { transition: transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1); }
        .agents-bottom-sheet[data-dragging] { transition: none; }
        @media (prefers-reduced-motion: reduce) { .agents-bottom-sheet { transition: none; } }
      `}</style>
    </div>
  </>;
}

/** Where a stepped drawer stands: closed, as high as its lower content, or the whole page under its top bar. */
export type SheetStep = 0 | 1 | 2;

/** Released this far from where it was taken, the drawer moves at least one step. */
const STEP_AT = 56;
/** How far a flick carries the drawer past the release: its speed over this many milliseconds. */
const FLING_MS = 180;
/** Above its top step the drawer gives this share of the finger's travel. */
const RUBBER = 0.25;

/** The class of the content shown on the lower step; it fades out as the drawer rises. */
export const SHEET_LOWER_LAYER = 'stepped-sheet-lower';
/** The class of the content shown on the top step; it fades in as the drawer rises. */
export const SHEET_UPPER_LAYER = 'stepped-sheet-upper';

/**
 * A drawer of the page's box with two open steps: on the lower one it stands
 * as high as `lower`'s foot, on the upper one it fills the page under its top
 * bar. The panel always has the upper step's height and slides, so moving
 * from one step to the other is a transform, never a layout; the two contents
 * cross-fade as it rises (`--sheet-rise`, 0 on the lower step, 1 on the
 * upper one).
 *
 * A vertical drag anywhere on it moves it under the finger, past the steps,
 * and the release settles on the step the finger's speed points to: a
 * sideways press is the content's. Its handle is a button that moves to the
 * other step; Escape goes down one step, the close button and a tap on the
 * scrim close it.
 *
 * It stands under the page's dialogs and menus (z-50), which its cards open.
 */
export function SteppedSheet({ id, name, title, step, onStep, onRise, frame, lower, handleLabel, initialFocus, children }: {
  id: string;
  /** Names the drawer's data attributes: `data-<name>`, `data-<name>-scrim`, `data-<name>-close`, `data-<name>-handle`. */
  name: string;
  title: string;
  step: 1 | 2;
  /** Asks for another step, 0 to close; `restore` gives the focus back to what opened the drawer. */
  onStep: (step: SheetStep, restore?: boolean) => void;
  /** A drag starts rising from the lower step: the upper content may be wanted soon. */
  onRise?: () => void;
  frame: RefObject<HTMLElement | null>;
  /** The lower step's content: the drawer stands as high as its foot. */
  lower: RefObject<HTMLElement | null>;
  /** The handle's name: what a press on it does from this step. */
  handleLabel: string;
  initialFocus?: (panel: HTMLElement) => HTMLElement | null;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const clip = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLButtonElement>(null);
  const initialRef = useRef(initialFocus);
  initialRef.current = initialFocus;
  const stepRef = useRef(step);
  stepRef.current = step;
  /** The room under the top bar and the lower step's height, in px. */
  const geo = useRef({ room: 0, lower: 0 });
  const drag = useRef<{ id: number; x: number; y: number; from: number; following: boolean; at: number; offset: number; speed: number } | null>(null);
  const suppressClick = useRef(false);

  const offsetOf = (at: SheetStep) => {
    const { room, lower: high } = geo.current;
    return at === 2 ? 0 : at === 1 ? Math.max(0, room - high) : room;
  };
  const show = (offset: number) => {
    const el = panel.current;
    if (!el) return;
    const low = offsetOf(1);
    el.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0)`;
    el.style.setProperty('--sheet-rise', (low > 0 ? Math.min(1, Math.max(0, 1 - offset / low)) : 1).toFixed(3));
  };
  const measure = () => {
    const el = panel.current;
    const content = lower.current;
    if (!el || !content) return;
    // Both boxes move with the panel's transform: their difference does not.
    const pad = parseFloat(window.getComputedStyle(el).paddingBottom) || 0;
    geo.current.lower = Math.ceil(content.getBoundingClientRect().bottom - el.getBoundingClientRect().top + pad);
  };
  const rest = () => {
    if (!drag.current?.following) show(offsetOf(stepRef.current));
  };

  usePageFrame(frame, true, ({ box, content }) => {
    const shade = scrim.current;
    if (shade) Object.assign(shade.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    const vv = window.visualViewport;
    const foot = Math.min(box.top + box.height, vv ? vv.offsetTop + vv.height : window.innerHeight);
    const room = Math.max(0, foot - content.top);
    geo.current.room = room;
    const area = clip.current;
    if (area) Object.assign(area.style, { left: `${content.left}px`, width: `${content.width}px`, top: `${content.top}px`, height: `${room}px` });
    measure();
    rest();
  });

  // The lower content settles its height after its first paint (the wheel measures its width): the step follows it.
  useLayoutEffect(() => {
    const content = lower.current;
    if (!content || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => { measure(); rest(); });
    observer.observe(content);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lower]);

  useLayoutEffect(() => {
    rest();
    // The content of the step left behind is inert now: the focus goes to the handle rather than nowhere.
    const at = document.activeElement;
    if (at instanceof HTMLElement && at.closest('[inert]') && panel.current?.contains(at)) handle.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const raf = requestAnimationFrame(() => {
      initialRef.current?.(el)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const following = (on: boolean) => {
    const el = panel.current;
    if (!el) return;
    if (on) el.dataset.dragging = '';
    else delete el.dataset.dragging;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    drag.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, from: offsetOf(stepRef.current),
      following: false, at: performance.now(), offset: offsetOf(stepRef.current), speed: 0,
    };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const press = drag.current;
    if (!press || press.id !== event.pointerId) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (!press.following) {
      // The first few pixels decide, once: sideways is the content's (a wheel, a carousel), up or down the drawer's.
      if (Math.max(Math.abs(dx), Math.abs(dy)) < DRAG_START) return;
      if (Math.abs(dx) >= Math.abs(dy)) { drag.current = null; return; }
      press.following = true;
      following(true);
      if (dy < 0 && stepRef.current === 1) onRise?.();
      try { event.currentTarget.setPointerCapture?.(press.id); } catch { /* pointer already gone */ }
    }
    const raw = press.from + dy;
    const offset = raw < 0 ? raw * RUBBER : raw;
    const now = performance.now();
    // Smoothed, so one late event does not decide where a flick lands.
    press.speed = 0.6 * press.speed + 0.4 * ((offset - press.offset) / Math.max(1, now - press.at));
    press.at = now;
    press.offset = offset;
    show(offset);
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const press = drag.current;
    if (!press || press.id !== event.pointerId) return;
    drag.current = null;
    if (!press.following) return;
    try { event.currentTarget.releasePointerCapture?.(press.id); } catch { /* never captured */ }
    following(false);
    // The click that ends a drag (on the handle, a card) is not a press.
    suppressClick.current = true;
    window.setTimeout(() => { suppressClick.current = false; }, 0);
    const from = stepRef.current;
    if (event.type === 'pointercancel') { show(offsetOf(from)); return; }
    const speed = performance.now() - press.at > 80 ? 0 : press.speed;
    const projected = press.offset + speed * FLING_MS;
    const steps: SheetStep[] = [2, 1, 0];
    let next = steps.reduce((best, at) => (Math.abs(offsetOf(at) - projected) < Math.abs(offsetOf(best) - projected) ? at : best), from as SheetStep);
    const moved = press.offset - press.from;
    // A deliberate swipe always moves one step, however short the lower step is.
    if (next === from && Math.abs(moved) >= STEP_AT) next = (moved > 0 ? Math.max(0, from - 1) : Math.min(2, from + 1)) as SheetStep;
    if (next === from) show(offsetOf(from));
    else onStep(next, true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // A dialog or a menu a card opened is portalled out of the drawer: its keys are its own.
    if (event.defaultPrevented || !(event.target instanceof Node && event.currentTarget.contains(event.target))) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onStep((stepRef.current - 1) as SheetStep, true);
      return;
    }
    keepFocusIn(event);
  };

  return <>
    <NativeViewCover />
    <div
      ref={scrim}
      {...{ [`data-${name}-scrim`]: '' }}
      aria-hidden
      onClick={() => onStep(0, true)}
      className="fixed inset-0 z-[48] bg-black/40 motion-safe:animate-in motion-safe:fade-in-0"
    />
    {/* The drawer slides inside the page's box: what runs below its foot is cut, an island under it untouched. */}
    <div ref={clip} className="pointer-events-none fixed z-[49] overflow-hidden">
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        data-step={step}
        {...{ [`data-${name}`]: '' }}
        data-agents-context-local=""
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClickCapture={(event) => {
          if (!suppressClick.current) return;
          event.preventDefault();
          event.stopPropagation();
        }}
        onContextMenu={(event) => event.stopPropagation()}
        className="stepped-sheet pointer-events-auto absolute inset-0 flex touch-none select-none flex-col rounded-t-2xl bg-popover pb-[calc(env(safe-area-inset-bottom,0px)+24px)] text-popover-foreground shadow-elev-3 outline-none motion-safe:animate-in motion-safe:slide-in-from-bottom motion-safe:duration-200"
      >
        <div className="relative shrink-0 pt-3">
          <button
            ref={handle}
            type="button"
            {...{ [`data-${name}-handle`]: '' }}
            aria-expanded={step === 2}
            aria-controls={id}
            aria-label={handleLabel}
            title={handleLabel}
            onClick={() => onStep(step === 1 ? 2 : 1, true)}
            className="group absolute left-1/2 top-0 grid h-11 w-16 -translate-x-1/2 place-items-start justify-center rounded-full pt-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span aria-hidden className="h-1 w-10 rounded-full bg-muted-foreground/40 transition-colors group-hover:bg-muted-foreground/70 group-focus-visible:bg-muted-foreground/70" />
          </button>
          <div className="grid grid-cols-[1fr_4rem_1fr] items-center pl-4 pr-1.5">
            <h2 id={`${id}-title`} className="min-w-0 truncate text-sm font-semibold" title={title}>{title}</h2>
            <span aria-hidden />
            <button
              type="button"
              {...{ [`data-${name}-close`]: '' }}
              aria-label={t('agentsMobile.close')}
              title={t('agentsMobile.close')}
              onClick={() => onStep(0, true)}
              className="grid size-11 shrink-0 place-items-center justify-self-end rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X aria-hidden className="size-5" />
            </button>
          </div>
        </div>
        {children}
        <style>{`
          .stepped-sheet { transition: transform 260ms cubic-bezier(0.2, 0.8, 0.2, 1); }
          .stepped-sheet .${SHEET_LOWER_LAYER} { opacity: calc(1 - var(--sheet-rise, 0)); transition: opacity 260ms ease, visibility 260ms; }
          .stepped-sheet .${SHEET_UPPER_LAYER} { opacity: var(--sheet-rise, 0); transition: opacity 260ms ease, visibility 260ms; }
          .stepped-sheet[data-step="1"]:not([data-dragging]) .${SHEET_UPPER_LAYER},
          .stepped-sheet[data-step="2"]:not([data-dragging]) .${SHEET_LOWER_LAYER} { visibility: hidden; pointer-events: none; }
          .stepped-sheet[data-dragging], .stepped-sheet[data-dragging] .${SHEET_LOWER_LAYER}, .stepped-sheet[data-dragging] .${SHEET_UPPER_LAYER} { transition: none; }
          @media (prefers-reduced-motion: reduce) {
            .stepped-sheet, .stepped-sheet .${SHEET_LOWER_LAYER}, .stepped-sheet .${SHEET_UPPER_LAYER} { transition: none; }
          }
        `}</style>
      </div>
    </div>
  </>;
}
