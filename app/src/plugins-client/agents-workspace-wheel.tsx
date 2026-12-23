'use client';

/**
 * The product's workspace selector of the Agents canvas: a wheel of cards at
 * the bottom of the canvas, fanned like a hand of poker. It turns under the
 * mouse wheel, a drag, a trackpad or a swipe, glides to a stop on a card and
 * never ends: after the last card comes the first. The card it rests on is
 * the workspace the canvas shows. Lowered, only the top of the cards stands
 * above the foot of the canvas, like tabs; a swipe up or down on a touch
 * screen raises or lowers it. In a phone's drawer (`placement: 'sheet'`) the
 * cards always stand, the swipe down belongs to the drawer, and a card
 * chosen by a tap or a key closes it.
 *
 * Fallback occupant of `agents.workspace.selector`: everything it knows comes
 * from `useAgentsWorkspaceSelector()`, so a plugin can replace it.
 */
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Archive, ChevronDown, ChevronUp, FolderClosed, Layers, Pencil, Plus, Users } from 'lucide-react';
import { AgentAvatar, agentIdentity, pseudoIdentity, useAgentIdentities, type AgentIdentity } from '@/components/agent-avatar';
import { defaultLookFor } from '@/components/mascot/agent-look';
import { usePrefersReducedMotion } from '@/components/mascot/agent-mascot';
import { useProjectMeta } from '@/hooks/use-project-meta';
import { WorkspaceLogo } from '@/components/workspace-logo';
import { WORKSPACE_SELECTOR_SHAPE_ATTR, useAgentsWorkspaceSelector, type AgentsWorkspaceChoice, type AgentsWorkspaceSelector } from '@/lib/agents-workspace-selector';
import { t } from '@/lib/i18n';
import { machineLocalStorage } from '@/lib/machines/machine-storage';
import { cn } from '@/lib/utils';
import {
  CARD_HEIGHT, CARD_SPACING, CARD_WIDTH, cardOfSlot, chase, directTarget, fanDrop, fanPose, fanReach, fanSlots, ringOffset, ringSize,
  snapTarget, targetFor, wheelCards, wheelKey, wrapIndex,
} from '@/lib/workspace-wheel';

const FOLD_STORAGE_KEY = 'timon:agents-workspace-wheel';
const ACCENT = 'hsl(var(--primary))';
/** Heads shown on a card before the rest is left to the counter. */
const FACES = 3;
/** A pointer that moved less than this is a click, not a drag. */
const DRAG_START = 6;
/** A wheel that has been quiet this long comes to rest on a card. */
const WHEEL_IDLE_MS = 140;
/** A release this long after the last move has no speed left. */
const STALE_MS = 80;
/** How far the fan's lowest corners may reach into the margin under the selector: half of it, the rest stays clear. */
const SPILL = 6;
/** Height of the stage once lowered: the top of the cards, faces and the first line of the name, stands above the selector's foot, like tabs. */
const PEEK = 64;
/** A touch that ran this far up or down, more than sideways, raises or lowers the cards. */
const SWIPE = 24;

type WheelCard = { kind: 'choice'; choice: AgentsWorkspaceChoice } | { kind: 'create' };

/** The canvas's drop halo, in small: the same glow that fades to nothing, in the workspace's colour. */
function haloOf(card: WheelCard): string {
  const color = card.kind === 'create' || card.choice.kind === 'unassigned' ? 'hsl(var(--muted-foreground))' : card.choice.color || ACCENT;
  const at = (share: number) => `color-mix(in srgb, ${color} ${share}%, transparent)`;
  return `radial-gradient(ellipse 85% 75% at 50% 32%, ${at(50)} 0%, ${at(26)} 48%, transparent 100%)`;
}

export function ProductWorkspaceWheel() {
  const selector = useAgentsWorkspaceSelector();
  return selector ? <WorkspaceWheel selector={selector} /> : null;
}

function WorkspaceWheel({ selector }: { selector: AgentsWorkspaceSelector }) {
  const { workspaces, active, canManage } = selector;
  /** In a drawer: the cards stand, and the drawer owns the vertical swipe. */
  const sheet = selector.placement === 'sheet';
  const cards = useMemo<WheelCard[]>(
    () => [...workspaces.map((choice): WheelCard => ({ kind: 'choice', choice })), ...(canManage ? [{ kind: 'create' } as const] : [])],
    [workspaces, canManage],
  );
  const count = cards.length;
  const size = ringSize(count);
  const cardKeys = cards.map((card) => (card.kind === 'create' ? '+' : card.choice.key)).join('\n');
  const activeIndex = cards.findIndex((card) => card.kind === 'choice' && card.choice.key === active);
  const activeChoice = activeIndex >= 0 ? (cards[activeIndex] as { choice: AgentsWorkspaceChoice }).choice : null;

  const reduced = usePrefersReducedMotion();
  const { agents } = useAgentIdentities();
  const projects = useProjectMeta();
  // A face on a card is the agent's head as the Workspaces view shows it: its mascot when it has no picture.
  const faceOf = useMemo(() => {
    const byName = new Map<string, AgentIdentity>();
    for (const agent of agents) {
      byName.set(agent.name, agentIdentity(
        { ...agent, look: agent.look ?? defaultLookFor(agent.role ?? '') },
        agent.project ? projects.get(agent.project) ?? null : null,
      ));
    }
    return (name: string) => byName.get(name) ?? pseudoIdentity(name);
  }, [agents, projects]);
  const stageId = useId();
  const root = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const slotEls = useRef(new Map<number, HTMLDivElement>());
  const [width, setWidth] = useState(0);
  const reach = fanReach(width, size);
  /** The wheel stands this much above the selector's foot, so the fan's lowest corners stay on the page. */
  const lift = Math.max(0, Math.ceil(fanDrop(reach, size)) - SPILL);
  const [centre, setCentre] = useState(Math.max(0, activeIndex));
  /** null until the stored choice is read: nothing is painted before, so the wheel never flashes open then shut. */
  const [folded, setFolded] = useState<boolean | null>(sheet ? false : null);

  /** The wheel's motion lives outside React: a frame moves cards, it does not render. */
  const motion = useRef({
    position: Math.max(0, activeIndex), goal: Math.max(0, activeIndex), frame: 0, last: 0, idle: 0, pending: 0,
    press: null as null | {
      id: number; x: number; y: number; start: number; moved: boolean; at: number; velocity: number;
      /** A touch may raise or lower the cards; a mouse only turns them. */
      touch: boolean;
      /** Set once the press runs up or down: it raises or lowers the cards and never turns the wheel. */
      vertical: boolean;
    },
    /** The key this wheel asked the canvas for, so its own choice is not taken for one made elsewhere. */
    own: null as string | null,
    keyboard: false, suppressClick: false,
  });
  const live = useRef({ cards, count, size, reach, reduced, selector, active });
  live.current = { cards, count, size, reach, reduced, selector, active };

  const paint = useCallback(() => {
    const { size: ring, reach: span } = live.current;
    for (const [slot, el] of slotEls.current) {
      const pose = fanPose(ringOffset(slot, motion.current.position, ring), span, ring);
      el.style.transform = `translate3d(${pose.x.toFixed(2)}px, ${pose.y.toFixed(2)}px, 0) rotate(${pose.rotate.toFixed(2)}deg) scale(${pose.scale.toFixed(3)})`;
      el.style.opacity = pose.opacity.toFixed(2);
      el.style.zIndex = String(pose.z);
      el.style.visibility = pose.opacity < 0.02 ? 'hidden' : 'visible';
    }
  }, []);

  /** At rest on a card: the workspace under the centre becomes the canvas's, unless it is the "+" card. */
  const settle = useCallback(() => {
    const m = motion.current;
    const { cards: list, count: total, selector: page, active: current } = live.current;
    if (m.idle || m.press?.moved || !Number.isInteger(m.goal) || total === 0) return;
    // The ring's first turn shows every card once: at rest the centred card is never a second copy.
    m.position = m.goal = wrapIndex(m.goal, total);
    const card = list[cardOfSlot(m.goal, total)];
    if (card?.kind === 'choice' && card.choice.key !== current) {
      m.own = card.choice.key;
      page.select(card.choice.key);
    }
  }, []);

  const run = useCallback(() => {
    const m = motion.current;
    if (m.frame) return;
    m.last = performance.now();
    const step = (now: number) => {
      const { size: ring, reduced: still } = live.current;
      const elapsed = now - m.last;
      m.last = now;
      if (!m.press?.moved) m.position = still ? m.goal : chase(m.position, m.goal, elapsed);
      paint();
      const next = wrapIndex(Math.round(m.position), ring);
      setCentre((previous) => (previous === next ? previous : next));
      if (m.press?.moved || m.position !== m.goal) m.frame = requestAnimationFrame(step);
      else {
        m.frame = 0;
        settle();
        // Settling may have brought the wheel back to its first turn: the card in the middle is named again.
        const rested = wrapIndex(Math.round(m.position), ring);
        setCentre((previous) => (previous === rested ? previous : rested));
        paint();
      }
    };
    m.frame = requestAnimationFrame(step);
  }, [paint, settle]);

  const turnTo = useCallback((goal: number) => {
    const m = motion.current;
    if (m.idle) { window.clearTimeout(m.idle); m.idle = 0; }
    m.goal = goal;
    run();
  }, [run]);

  // A choice made elsewhere (a workspace's menu, the address, a card of the
  // Workspaces view) or a changed list of workspaces turns the wheel to the
  // card in force, by the shorter way round.
  const mounted = useRef(false);
  useEffect(() => {
    const m = motion.current;
    if (activeIndex < 0 || count === 0) return;
    if (!mounted.current) {
      mounted.current = true;
      m.position = m.goal = activeIndex;
      setCentre(activeIndex);
      paint();
      return;
    }
    if (m.own === active) { m.own = null; return; }
    m.own = null;
    turnTo(targetFor(activeIndex, m.position, count));
    // `cardKeys` stands for the cards: the list is rebuilt at every load of the canvas.
  }, [active, activeIndex, cardKeys, count, paint, turnTo]);

  useLayoutEffect(() => {
    paint();
    // The arrows carry the focus along: it stays on the card in the middle.
    if (motion.current.keyboard) stage.current?.querySelector<HTMLElement>('[data-wheel-card][data-centre]')?.focus({ preventScroll: true });
  }, [centre, reach, size, folded, cardKeys, paint]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, []);

  useEffect(() => {
    if (sheet) return;
    let stored: string | null = null;
    try { stored = machineLocalStorage()?.getItem(FOLD_STORAGE_KEY) ?? null; } catch { /* storage blocked */ }
    // A phone opens on the canvas, not on a hand of cards covering it.
    setFolded(stored ? stored === 'folded' : !!window.matchMedia?.('(max-width: 767px)').matches);
  }, [sheet]);

  const fold = (next: boolean) => {
    // A pencil going under the cut would keep the focus out of sight: its card, still showing, takes it.
    const focused = next ? document.activeElement : null;
    if (focused instanceof HTMLElement && focused.matches('[data-wheel-edit]') && root.current?.contains(focused)) {
      focused.closest('[data-wheel-slot]')?.querySelector<HTMLElement>('[data-wheel-card]')?.focus({ preventScroll: true });
    }
    setFolded(next);
    try { machineLocalStorage()?.setItem(FOLD_STORAGE_KEY, next ? 'folded' : 'open'); } catch { /* storage blocked */ }
  };

  // The wheel event is bound natively: React's is passive, and a turn of the
  // wheel over the cards must not scroll or zoom anything else.
  useEffect(() => {
    const el = stage.current;
    // Lowered, the tabs still turn: the stage is there either way.
    if (!el || folded === null) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const m = motion.current;
      const by = wheelCards(event.deltaX, event.deltaY, event.deltaMode);
      if (live.current.reduced) {
        // Whole cards only, at once: no glide to follow.
        m.pending += by;
        const whole = Math.trunc(m.pending);
        if (whole) { m.pending -= whole; turnTo(Math.round(m.goal) + whole); }
        return;
      }
      m.goal += by;
      if (m.idle) window.clearTimeout(m.idle);
      m.idle = window.setTimeout(() => { m.idle = 0; m.goal = directTarget(m.goal); run(); }, WHEEL_IDLE_MS);
      run();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [folded, run, turnTo]);

  useEffect(() => () => {
    const m = motion.current;
    if (m.frame) cancelAnimationFrame(m.frame);
    if (m.idle) window.clearTimeout(m.idle);
    m.frame = 0;
    m.idle = 0;
  }, []);

  /** A click or Enter on a card: it comes to the centre and is chosen; the "+" card opens the creation. */
  const activate = useCallback((slot: number) => {
    const m = motion.current;
    const { cards: list, count: total, size: ring, selector: page, active: current } = live.current;
    const card = list[cardOfSlot(slot, total)];
    if (!card) return;
    const from = Math.round(m.position);
    turnTo(from + ringOffset(slot, from, ring));
    // A drawer closes on a deliberate choice, before a dialog it opens takes the focus; a turn that settles keeps it open.
    if (card.kind === 'create') { page.close?.(); page.create(); }
    else {
      if (card.choice.key !== current) {
        m.own = card.choice.key;
        page.select(card.choice.key);
      }
      page.close?.();
    }
  }, [turnTo]);
  const edit = useCallback((key: string) => {
    const page = live.current.selector;
    page.close?.();
    page.edit(key);
  }, []);

  /** Stage height when the cards stand up; lowered, it sinks by all of it but the tabs. */
  const standing = CARD_HEIGHT + 4 + lift;
  const sunk = standing - PEEK;
  /** How far the cards have sunk, written on the stage: a swipe moves them under the finger, without a render. */
  const sinkTo = (px: number, following: boolean) => {
    const el = stage.current;
    if (!el) return;
    el.style.setProperty('--wheel-sink', `${px}px`);
    if (following) el.dataset.sinking = '';
    else delete el.dataset.sinking;
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const m = motion.current;
    m.keyboard = false;
    if (event.button !== 0 || (event.target as Element).closest('[data-wheel-skip]')) return;
    m.press = {
      id: event.pointerId, x: event.clientX, y: event.clientY, start: m.position, moved: false, at: performance.now(), velocity: 0,
      touch: event.pointerType !== 'mouse', vertical: false,
    };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const m = motion.current;
    const press = m.press;
    if (!press || press.id !== event.pointerId) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (!press.moved && !press.vertical) {
      // The first few pixels decide: up or down raises and lowers the cards, sideways turns them, never both.
      if (press.touch && Math.abs(dy) >= DRAG_START && Math.abs(dy) > Math.abs(dx)) {
        // In a drawer the swipe is the drawer's: the press is let go, uncaptured, for it to follow.
        if (sheet) { m.press = null; return; }
        press.vertical = true;
      } else if (Math.abs(dx) >= DRAG_START) press.moved = true;
      else return;
      if (m.idle) { window.clearTimeout(m.idle); m.idle = 0; }
      // A pointer that is already gone cannot be captured: the drag goes on without it.
      try { event.currentTarget.setPointerCapture?.(press.id); } catch { /* no capture */ }
      if (press.moved) event.currentTarget.dataset.dragging = '';
    }
    if (press.vertical) {
      sinkTo(Math.max(0, Math.min(sunk, (folded ? sunk : 0) + dy)), true);
      return;
    }
    const now = performance.now();
    const next = press.start - dx / CARD_SPACING;
    const elapsed = Math.max(1, now - press.at);
    // Smoothed, so one late event does not decide how far the wheel glides.
    press.velocity = 0.6 * press.velocity + 0.4 * ((next - m.position) / elapsed);
    press.at = now;
    m.position = m.goal = reduced ? directTarget(next) : next;
    run();
  };
  const onPointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const m = motion.current;
    const press = m.press;
    if (!press || press.id !== event.pointerId) return;
    m.press = null;
    if (!press.moved && !press.vertical) return;
    delete event.currentTarget.dataset.dragging;
    try { event.currentTarget.releasePointerCapture?.(press.id); } catch { /* never captured, or already released */ }
    // The click that ends a drag is not a choice.
    m.suppressClick = true;
    window.setTimeout(() => { m.suppressClick = false; }, 0);
    if (press.vertical) {
      const dy = event.clientY - press.y;
      // A cancelled touch puts the cards back where they were.
      const next = event.type === 'pointercancel' ? !!folded : dy >= SWIPE ? true : dy <= -SWIPE ? false : !!folded;
      sinkTo(next ? sunk : 0, false);
      if (next !== folded) fold(next);
      return;
    }
    const speed = performance.now() - press.at > STALE_MS ? 0 : press.velocity;
    turnTo(reduced ? directTarget(m.position) : snapTarget(m.position, speed));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || target.closest('[data-wheel-skip]')) return;
    const key = wheelKey(event.key);
    // Enter and Space on a card are the button's own click.
    if (!key || key.kind === 'activate') return;
    event.preventDefault();
    const m = motion.current;
    m.keyboard = true;
    if (key.kind === 'turn') turnTo(Math.round(m.goal) + key.by);
    else turnTo(targetFor(key.kind === 'first' ? 0 : count - 1, m.position, count));
  };

  if (folded === null || count === 0) return <div ref={root} className="w-full" />;

  const slots = fanSlots(centre, size, reach);
  const Chevron = folded ? ChevronUp : ChevronDown;
  return <div
    ref={root}
    data-workspace-wheel
    data-folded={folded ? '' : undefined}
    // The whole wheel takes the swipe, its arrow and the tabs of the lowered cards included.
    className={cn('relative w-full touch-none select-none', sheet ? 'pt-2' : 'pt-8')}
    onPointerDown={onPointerDown}
    onPointerMove={onPointerMove}
    onPointerUp={onPointerEnd}
    onPointerCancel={onPointerEnd}
    onClickCapture={(event) => {
      if (!motion.current.suppressClick) return;
      event.preventDefault();
      event.stopPropagation();
    }}
  >
    {!sheet && <button
      type="button"
      data-workspace-wheel-toggle
      aria-expanded={!folded}
      aria-controls={stageId}
      title={t(folded ? 'agentsWheel.unfold' : 'agentsWheel.fold')}
      aria-label={folded ? t('agentsWheel.unfoldNamed', { name: activeChoice?.name ?? '' }) : t('agentsWheel.fold')}
      onClick={() => fold(!folded)}
      // The accent, opaque, so it reads on any canvas, light or dark (3:1 at least against the background in both themes).
      className="pointer-events-auto absolute left-1/2 top-0 z-[1] grid size-7 -translate-x-1/2 place-items-center rounded-full bg-primary text-primary-foreground shadow-elev-2 transition-[filter] hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <Chevron aria-hidden className="size-4" />
    </button>}
    <div
      ref={stage}
      id={stageId}
      role="group"
      aria-label={t('agentsWheel.label')}
      aria-keyshortcuts="ArrowLeft ArrowRight Enter"
      data-reduced={reduced ? '' : undefined}
      className="workspace-wheel-stage pointer-events-none relative"
      style={{
        '--wheel-sink': `${folded ? sunk : 0}px`,
        height: `calc(${standing}px - var(--wheel-sink))`,
        // Lowered cards run on to the foot of the canvas, where the dock says it is; what lies past it is cut, pointer included.
        clipPath: `inset(-100vh -100vw calc(-1 * var(--workspace-dock-floor, ${SPILL}px)) -100vw)`,
      } as CSSProperties}
      onKeyDown={onKeyDown}
      onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) motion.current.keyboard = false; }}
    >
      {slots.map((slot) => {
        const card = cards[cardOfSlot(slot, count)]!;
        // A ring of two shows each card twice: the second copy is scenery.
        const copy = slot >= count;
        const centred = slot === centre;
        return <div
          key={slot}
          ref={(el) => { if (el) slotEls.current.set(slot, el); else slotEls.current.delete(slot); }}
          data-wheel-slot={slot}
          {...{ [WORKSPACE_SELECTOR_SHAPE_ATTR]: '' }}
          aria-hidden={copy || undefined}
          className="pointer-events-auto absolute left-1/2 origin-bottom will-change-transform"
          style={{ width: CARD_WIDTH, height: CARD_HEIGHT, marginLeft: -CARD_WIDTH / 2, bottom: `calc(${lift}px - var(--wheel-sink))` }}
        >
          <WheelCardFace
            card={card}
            slot={slot}
            centred={centred}
            reachable={centred && !copy}
            footHidden={!!folded}
            active={card.kind === 'choice' && card.choice.key === active}
            faceOf={faceOf}
            onActivate={activate}
            onEdit={canManage && card.kind === 'choice' && card.choice.kind === 'workspace' ? edit : undefined}
          />
        </div>;
      })}
    </div>
    <style>{`
      .workspace-wheel-stage { transition: height 240ms cubic-bezier(0.2, 0.8, 0.2, 1); }
      .workspace-wheel-stage [data-wheel-slot] { cursor: grab; transition: bottom 240ms cubic-bezier(0.2, 0.8, 0.2, 1); }
      [data-workspace-wheel][data-dragging] [data-wheel-slot] { cursor: grabbing; }
      .workspace-wheel-stage[data-sinking], .workspace-wheel-stage[data-sinking] [data-wheel-slot],
      .workspace-wheel-stage[data-reduced], .workspace-wheel-stage[data-reduced] [data-wheel-slot] { transition: none; }
    `}</style>
  </div>;
}

/** Memoised: a turn of the wheel names a new centred card many times a second, and most faces do not change. */
const WheelCardFace = memo(function WheelCardFace({ card, slot, centred, reachable, footHidden, active, faceOf, onActivate, onEdit }: {
  card: WheelCard;
  slot: number;
  centred: boolean;
  /** In the tab order: the card in the middle only, the arrows bring the others there. */
  reachable: boolean;
  /** Lowered, the foot of the card is cut off, and its pencil with it. */
  footHidden: boolean;
  active: boolean;
  faceOf: (name: string) => AgentIdentity;
  onActivate: (slot: number) => void;
  onEdit?: (key: string) => void;
}) {
  const shell = 'group relative flex size-full flex-col items-center overflow-hidden rounded-xl text-card-foreground outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring';
  if (card.kind === 'create') {
    const label = t('agentsViews.createWorkspace');
    return <button
      type="button"
      data-wheel-card="+"
      data-centre={centred ? '' : undefined}
      tabIndex={reachable ? 0 : -1}
      title={label}
      onClick={() => onActivate(slot)}
      className={cn(shell, 'justify-center gap-2 border-2 border-dashed border-foreground/25 bg-card px-2 shadow-elev-1 hover:border-primary/60')}
    >
      <span aria-hidden className="grid size-10 place-items-center rounded-full bg-primary/15 text-primary"><Plus className="size-5" /></span>
      <span className="text-center text-[11px] font-medium leading-tight text-muted-foreground group-hover:text-foreground [overflow-wrap:anywhere]">{label}</span>
    </button>;
  }

  const { choice } = card;
  const projects = t('agentsWheel.projects', { count: choice.projects });
  const agents = t('agentsWheel.agents', { count: choice.agents });
  const faces = (choice.faces ?? choice.members).slice(0, FACES);
  const Emblem = choice.kind === 'unassigned' ? Archive : Layers;
  return <>
    <button
      type="button"
      data-wheel-card={choice.key}
      data-centre={centred ? '' : undefined}
      aria-pressed={active}
      tabIndex={reachable ? 0 : -1}
      title={choice.name}
      aria-label={t('agentsWheel.card', { name: choice.name, projects: choice.projects, agents: choice.agents })}
      onClick={() => onActivate(slot)}
      className={cn(shell, 'bg-card shadow-elev-2 ring-1 ring-foreground/10', active && 'ring-2 ring-[color:var(--wheel-color)]')}
      style={{ '--wheel-color': choice.color || ACCENT } as CSSProperties}
    >
      <span aria-hidden className="absolute inset-x-0 top-0 h-[92px]" style={{ background: haloOf(card) }} />
      <span aria-hidden className="relative mt-4 flex h-[34px] items-center justify-center -space-x-2.5">
        {choice.logo
          ? <WorkspaceLogo src={choice.logo} className="size-[34px]" />
          : faces.length > 0
          ? faces.map((name) => <AgentAvatar key={name} identity={faceOf(name)} size="md" live={false} roleBadge={false} />)
          : <span className="grid size-[34px] place-items-center rounded-full bg-foreground/[0.08] text-muted-foreground"><Emblem className="size-4" /></span>}
      </span>
      <span className="relative mt-2 line-clamp-2 w-full px-2 text-center text-[11.5px] font-semibold leading-tight [overflow-wrap:anywhere]">{choice.name}</span>
      {/* The pencil stands at the foot's right end: the counters keep the rest of the line, so a wide count never runs under it. */}
      <span aria-hidden className={cn('relative mb-2.5 mt-auto flex w-full items-center justify-center text-[10.5px] tabular-nums text-muted-foreground', onEdit ? 'gap-2 pl-1 pr-7' : 'gap-2.5 px-2')}>
        <span className="flex items-center gap-1" title={projects}><FolderClosed className="size-3" />{choice.projects}</span>
        <span className="flex items-center gap-1" title={agents}><Users className="size-3" />{choice.agents}</span>
      </span>
    </button>
    {onEdit && <button
      type="button"
      data-wheel-skip
      data-wheel-edit={choice.key}
      // Cut off with the foot: out of the tab order and of the accessibility tree until the foot shows again.
      tabIndex={reachable && !footHidden ? 0 : -1}
      inert={footHidden || undefined}
      aria-hidden={footHidden || undefined}
      title={t('agentsWheel.edit', { name: choice.name })}
      aria-label={t('agentsWheel.edit', { name: choice.name })}
      onClick={() => onEdit(choice.key)}
      // A sibling of the card, not inside it: a button cannot hold a button, and its click must not choose the card.
      // On the card's plain foot, level with the counters; the picto takes the button's colour, and both follow the product's ghost button on hover and focus.
      className="absolute bottom-1.5 right-1 grid size-6 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Pencil aria-hidden className="size-3" />
    </button>}
  </>;
});
