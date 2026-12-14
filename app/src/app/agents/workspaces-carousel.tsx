'use client';

/**
 * The canvas's workspaces on a phone, in its drawer fully open: one
 * workspace card a page, its neighbours turned back in perspective on each
 * side. A sideways swipe turns to the next card and glides to rest on one,
 * as far as the finger's speed carries it; the arrows, Home and End do the
 * same from the keyboard. A tap or the focus on a neighbour brings it to the
 * middle. A press that runs up or down is left to the drawer, or to the
 * card's own scroll when its content overflows.
 *
 * The cards are `workspace-card.tsx`, with their link (which
 * chooses the workspace and closes the drawer), their menu, their projects
 * (a tile opens the project's window) and the creation of a workspace last. The motion lives outside React: a frame writes
 * transforms and opacities only.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { usePrefersReducedMotion } from '@/components/mascot/agent-mascot';
import { announceAgentsChanged } from '@/lib/agents-changed';
import { useProjectsActivity } from '@/lib/projects-activity';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { PoleRecord } from './agents-client';
import { PoleDialog } from './pole-dialog';
import { WorkspaceCard } from './workspace-card';
import { useWorkspaceDirectory } from './workspace-directory';
import { NO_WORKSPACE } from './workspace-selection';

/** A card is this share of the carousel's width, this wide at most. */
const CARD_SHARE = 0.78;
const CARD_MAX = 360;
/** A neighbour stands this share of a card's width from the middle: its edge shows past the centred card. */
const NEIGHBOUR = 0.74;
/** Further cards stack behind the neighbours, this share of a card apart. */
const BEYOND = 0.22;
/** How far a neighbour turns away, and sinks back, in degrees and px. */
const TURN = 38;
const DEPTH = 150;
/** A pointer that moved less than this has not chosen an axis yet. */
const AXIS_AT = 8;
/** Released this far sideways, the carousel turns at least one card. */
const TURN_AT = 40;
/** How far a flick carries the carousel past the release: its speed over this many milliseconds. */
const FLING_MS = 160;
/** Past the first or the last card, the carousel gives this share of the finger's travel. */
const RUBBER = 0.3;
/** A release this long after the last move has no speed left. */
const STALE_MS = 80;

type Page = { key: string; workspace?: PoleRecord; create?: boolean };

/** Where a card stands, `offset` cards from the middle. Pure: a test can pin it. */
export function carouselPose(offset: number, width: number, reduced: boolean): { transform: string; opacity: number; z: number; hidden: boolean } {
  const a = Math.abs(offset);
  const side = Math.sign(offset);
  if (reduced) {
    // Flat: the neighbours slide in line, nothing turns.
    return { transform: `translate3d(${(offset * (width + 12)).toFixed(1)}px, 0, 0)`, opacity: a < 1 ? 1 : 0.55, z: 100 - Math.round(a * 10), hidden: a > 1.6 };
  }
  const x = side * (Math.min(a, 1) * width * NEIGHBOUR + Math.max(0, a - 1) * width * BEYOND);
  const turn = -side * Math.min(a, 1.25) * TURN;
  const depth = -Math.min(a, 2) * DEPTH;
  const opacity = a <= 1 ? 1 - a * 0.3 : Math.max(0, 0.7 - (a - 1) * 0.7);
  return {
    transform: `translate3d(${x.toFixed(1)}px, 0, ${depth.toFixed(1)}px) rotateY(${turn.toFixed(2)}deg)`,
    opacity,
    z: 100 - Math.round(a * 10),
    hidden: a > 2.2,
  };
}

export function WorkspacesCarousel({ active, onOpen }: {
  /** The key of the workspace the canvas shows: the carousel opens on its card. */
  active: string;
  onOpen: (key: string) => void;
}) {
  const { canManage, data, failed, reload, directory, dialog, setDialog, deleting, remove } = useWorkspaceDirectory({ onChanged: announceAgentsChanged });
  const reduced = usePrefersReducedMotion();
  // Read once for every card: each would otherwise poll the route on its own.
  const activity = useProjectsActivity();
  const pages = useMemo<Page[]>(() => !data ? [] : [
    ...data.workspaces.map((workspace) => ({ key: workspace.slug, workspace })),
    { key: NO_WORKSPACE },
    ...(canManage ? [{ key: '+', create: true }] : []),
  ], [data, canManage]);
  const count = pages.length;

  const stage = useRef<HTMLDivElement>(null);
  const slots = useRef(new Map<number, HTMLDivElement>());
  const [width, setWidth] = useState(0);
  const [index, setIndex] = useState(0);
  const motion = useRef({
    position: 0, goal: 0, frame: 0, last: 0, placed: false,
    press: null as null | { id: number; x: number; y: number; start: number; axis: 'x' | null; at: number; speed: number; dx: number },
    suppressClick: false,
  });
  const live = useRef({ width, reduced, count });
  live.current = { width, reduced, count };

  const paint = useCallback(() => {
    const { width: card, reduced: flat } = live.current;
    for (const [at, el] of slots.current) {
      const pose = carouselPose(at - motion.current.position, card, flat);
      el.style.transform = pose.transform;
      el.style.opacity = pose.opacity.toFixed(2);
      el.style.zIndex = String(pose.z);
      el.style.visibility = pose.hidden ? 'hidden' : 'visible';
    }
  }, []);

  const run = useCallback(() => {
    const m = motion.current;
    if (m.frame) return;
    m.last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(64, now - m.last);
      m.last = now;
      const left = m.goal - m.position;
      if (live.current.reduced || Math.abs(left) < 0.002) {
        m.position = m.goal;
        m.frame = 0;
        paint();
        return;
      }
      // Eased towards the goal: fast at first, settling softly.
      m.position += left * (1 - Math.exp(-dt / 90));
      paint();
      m.frame = requestAnimationFrame(step);
    };
    m.frame = requestAnimationFrame(step);
  }, [paint]);

  const go = useCallback((to: number) => {
    const total = live.current.count;
    if (!total) return;
    const next = Math.max(0, Math.min(total - 1, to));
    motion.current.goal = next;
    setIndex(next);
    run();
  }, [run]);

  // The carousel opens on the workspace the canvas shows, without a glide.
  useLayoutEffect(() => {
    const m = motion.current;
    if (m.placed || !count) return;
    m.placed = true;
    const at = Math.max(0, pages.findIndex((page) => page.key === active));
    m.position = m.goal = at;
    setIndex(at);
  }, [count, pages, active]);

  // A card that was deleted takes its neighbour's place.
  useEffect(() => {
    if (count && index > count - 1) go(count - 1);
  }, [count, index, go]);

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setWidth(Math.round(Math.min(CARD_MAX, el.clientWidth * CARD_SHARE)));
    measure();
    if (typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [data]);

  // Every render may add or remove a card: they are all posed again.
  useLayoutEffect(() => {
    paint();
    // A card whose content overflows scrolls under a vertical swipe; the others leave it to the drawer.
    // Never `auto`: the body is a scroll container, which cuts the stage's `touch-none` off, and under
    // `auto` the browser takes a sideways swipe after a few pixels and cancels the pointer.
    for (const body of Array.from(stage.current?.querySelectorAll<HTMLElement>('[data-card-scroll]') ?? [])) {
      body.style.touchAction = body.scrollHeight > body.clientHeight + 1 ? 'pan-y' : 'none';
    }
  });

  useEffect(() => () => {
    const m = motion.current;
    if (m.frame) cancelAnimationFrame(m.frame);
    m.frame = 0;
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    // A card's menu opens on the press: it is not the start of a swipe.
    if (event.button !== 0 || target.closest('[aria-haspopup="menu"]')) return;
    const m = motion.current;
    m.press = { id: event.pointerId, x: event.clientX, y: event.clientY, start: m.position, axis: null, at: performance.now(), speed: 0, dx: 0 };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const m = motion.current;
    const press = m.press;
    if (!press || press.id !== event.pointerId) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (!press.axis) {
      // The axis is chosen once, on the first pixels: up or down is the drawer's, and never turns a card.
      if (Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_AT) return;
      if (Math.abs(dx) <= Math.abs(dy)) { m.press = null; return; }
      press.axis = 'x';
      if (m.frame) { cancelAnimationFrame(m.frame); m.frame = 0; }
      try { event.currentTarget.setPointerCapture?.(press.id); } catch { /* pointer already gone */ }
      event.currentTarget.dataset.dragging = '';
    }
    const spacing = Math.max(1, live.current.width * NEIGHBOUR);
    const last = live.current.count - 1;
    const raw = press.start - dx / spacing;
    const next = raw < 0 ? raw * RUBBER : raw > last ? last + (raw - last) * RUBBER : raw;
    const now = performance.now();
    // Smoothed, so one late event does not decide how far the carousel glides.
    press.dx = dx;
    press.speed = 0.6 * press.speed + 0.4 * ((next - m.position) / Math.max(1, now - press.at));
    press.at = now;
    m.position = m.goal = next;
    paint();
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const m = motion.current;
    const press = m.press;
    if (!press || press.id !== event.pointerId) return;
    m.press = null;
    if (!press.axis) return;
    delete event.currentTarget.dataset.dragging;
    try { event.currentTarget.releasePointerCapture?.(press.id); } catch { /* never captured */ }
    // The click that ends a swipe opens nothing.
    m.suppressClick = true;
    window.setTimeout(() => { m.suppressClick = false; }, 0);
    const from = Math.round(press.start);
    // A cancel carries no position worth reading: the last move says whether the swipe was already a turn.
    if (event.type === 'pointercancel') { go(Math.abs(press.dx) >= TURN_AT ? from + (press.dx < 0 ? 1 : -1) : from); return; }
    const speed = performance.now() - press.at > STALE_MS ? 0 : press.speed;
    let to = Math.round(m.position + speed * FLING_MS);
    const dx = event.clientX - press.x;
    if (to === from && Math.abs(dx) >= TURN_AT) to = from + (dx < 0 ? 1 : -1);
    go(to);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // A card's menu is portalled out of the carousel: its arrows are its own.
    if (event.defaultPrevented || !(event.target instanceof Node && event.currentTarget.contains(event.target))) return;
    const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const to = by ? index + by : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : null;
    if (to === null) return;
    event.preventDefault();
    go(to);
    // The focus follows the card brought to the middle.
    requestAnimationFrame(() => {
      slots.current.get(Math.max(0, Math.min(count - 1, to)))?.querySelector<HTMLElement>('a[href], button')?.focus({ preventScroll: true });
    });
  };

  if (failed) {
    return <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <p role="alert" className="text-sm text-muted-foreground">{t('agentsViews.workspacesFailed')}</p>
      <Button type="button" size="sm" variant="outline" onClick={reload}>{t('chatEntry.retry')}</Button>
    </div>;
  }
  if (!data || !directory) {
    return <p role="status" className="grid h-full place-items-center text-sm text-muted-foreground">{t('agentsViews.workspacesLoading')}</p>;
  }

  return <div className="flex h-full flex-col">
    <div
      ref={stage}
      role="group"
      aria-roledescription={t('agentsMobile.carousel')}
      aria-label={t('agentsViews.workspaces')}
      data-workspaces-carousel
      data-reduced={reduced ? '' : undefined}
      className="relative min-h-0 flex-1 touch-none select-none overflow-hidden [perspective:1100px]"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
      onClickCapture={(event) => {
        if (!motion.current.suppressClick) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {width > 0 && pages.map((page, at) => {
        const centred = at === index;
        return <div
          key={page.key}
          ref={(el) => { if (el) slots.current.set(at, el); else slots.current.delete(at); }}
          role="group"
          aria-roledescription={t('agentsMobile.slide')}
          aria-label={t('agentsMobile.slidePosition', { index: at + 1, count })}
          data-carousel-centre={centred ? '' : undefined}
          className="absolute inset-y-3 left-1/2 [backface-visibility:hidden] will-change-transform"
          style={{ width, marginLeft: -width / 2 }}
          // A neighbour tapped comes to the middle first: what it holds is not pressed through.
          onClickCapture={(event) => {
            if (centred) return;
            event.preventDefault();
            event.stopPropagation();
            go(at);
          }}
          onFocus={() => { if (!centred) go(at); }}
        >
          {page.create
            ? <button
              type="button"
              onClick={() => setDialog({ mode: 'create-workspace' })}
              className="group flex size-full flex-col items-center justify-center gap-2.5 rounded-xl bg-card px-4 py-5 text-sm font-medium text-muted-foreground shadow-elev-2 outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <Plus className="size-6 shrink-0 text-primary group-hover:text-current" aria-hidden />
              {t('agentsViews.createWorkspace')}
            </button>
            : <WorkspaceCard
              workspace={page.workspace}
              members={directory.byWorkspace.get(page.key) ?? { projects: [], agents: [] }}
              activity={activity}
              onEdit={page.workspace && canManage ? setDialog : undefined}
              onDelete={page.workspace && canManage ? remove : undefined}
              deleting={deleting}
              onOpen={onOpen}
              fill
            />}
        </div>;
      })}
    </div>
    <div aria-hidden className="flex h-6 shrink-0 items-center justify-center gap-1.5">
      {pages.map((page, at) => (
        <span
          key={page.key}
          className={cn('h-1.5 rounded-full transition-all motion-reduce:transition-none', at === index ? 'w-4 bg-foreground/70' : 'w-1.5 bg-foreground/25')}
        />
      ))}
    </div>
    {dialog && <PoleDialog
      {...dialog}
      agents={data.agents.map((agent) => agent.name)}
      onClose={() => setDialog(null)}
      // The canvas under the drawer reloads too: a workspace renamed or recoloured shows there at once.
      onSaved={announceAgentsChanged}
    />}
  </div>;
}
