'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type RefObject } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { openAgentEditor } from '@/components/agent-editor/agent-editor-modal';
import { keepEffort } from '@/components/agent-editor/thinking-slider';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { useCan } from '@/hooks/use-me';
import { AGENTS_NODE_CARD_SLOT, AgentNodeCardContext, type AgentNodeCard, type AgentNodeCardAgent } from '@/lib/agents-node-card';
import { announceAgentsChanged } from '@/lib/agents-changed';
import { apiErrorMessage } from '@/lib/api-error';
import { useBackendCatalog } from '@/lib/backends';
import { openChat } from '@/lib/chat-navigation';
import { chatHref } from '@/lib/chat-island-params';
import { t } from '@/lib/i18n';
import { inCardBridge, placeNodeCard, type CardRect } from '@/lib/node-card-placement';
import { SlotSingle } from '@/lib/plugin-host/render';
import { thinkingBarFor, thinkingValues } from '@/lib/thinking-bar';

/** Long enough for a pointer crossing the canvas not to open every card on its way. */
const OPEN_DELAY = 260;
/**
 * Grace after the pointer left the node, the card and the way between them.
 * On that way the card does not count time at all (`inCardBridge`): a slow
 * hand, or one that slants under a card sitting above the node, keeps it.
 */
const CLOSE_DELAY = 320;
/** The state and mission are re-read this often while the card is open. */
const REFRESH_MS = 2000;
/** Room kept between the card and the edges of the canvas. */
const EDGE = 8;

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** What the canvas tells the card about a node: null for a node that is not an agent. */
export type NodeCardSubject = { agent: AgentNodeCardAgent; reasoningEffort: string | null };

/** The canvas's side: its D3 handlers call these on the node's gestures. */
export type NodeCardController = {
  /** The mouse rests on the node. */
  hover(id: string): void;
  leave(id: string): void;
  /** A tap (touch, pen): opens the card at once, or closes it when it is that node's. */
  tap(id: string): void;
  /** The node got the keyboard focus. */
  focus(id: string): void;
  /** The page's search chose the node: its card opens at once and stays, as after a tap. */
  open(id: string): void;
  blur(id: string, next: EventTarget | null): void;
  /** Tab on the node: moves the focus into its card when it is open. */
  enter(id: string): boolean;
  close(): void;
  /** A drag or a menu started: close, and open nothing until `resume`. */
  suspend(): void;
  resume(): void;
};

type Target = { id: string; by: AgentNodeCard['openedBy'] };

/**
 * The card of a canvas node (`agents.node.card`). The host keeps what a
 * replacement should not have to redo: its place beside the node, followed
 * on every frame while the canvas zooms or pans, the open and close delays,
 * the focus, Escape, and the surface; the occupant paints the content.
 */
export function NodeCardHost({ controller, stageRef, describe, reload }: {
  controller: MutableRefObject<NodeCardController | null>;
  stageRef: RefObject<SVGSVGElement | null>;
  describe: (id: string) => NodeCardSubject | null;
  /** Re-reads the canvas once the daemon accepted a change made from the card. */
  reload: () => void;
}) {
  const [target, setTarget] = useState<Target | null>(null);
  const [placed, setPlaced] = useState(false);
  const [, setTick] = useState(0);
  const targetRef = useRef<Target | null>(null);
  targetRef.current = target;
  const describeRef = useRef(describe);
  describeRef.current = describe;
  const cardRef = useRef<HTMLDivElement>(null);
  /** Where the node's disc and the card stood on the last frame; null while the node is off screen. */
  const geometry = useRef<{ node: CardRect; card: CardRect } | null>(null);
  /** Whether the last mouse move landed on the node, the card or the way between them; null before any. */
  const near = useRef<boolean | null>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const pending = useRef<string | null>(null);
  /** Held open by the occupant (`keepOpen`: its picker) and while a model change is saved. */
  const kept = useRef(false);
  const busy = useRef(false);
  const held = () => kept.current || busy.current;
  const suspended = useRef(false);
  /** A node the focus goes back to after Escape: its focus must not open the card again. */
  const quietFocus = useRef<string | null>(null);
  const canEdit = useCan('agents:manage') === true;
  const catalog = useBackendCatalog();
  const router = useRouter();

  const nodeOf = useCallback((id: string): SVGGElement | null => {
    const stage = stageRef.current;
    return stage ? stage.querySelector<SVGGElement>(`g.node[data-id="${CSS.escape(id)}"]`) : null;
  }, [stageRef]);

  const clearTimers = useCallback(() => {
    if (openTimer.current != null) window.clearTimeout(openTimer.current);
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
    pending.current = null;
  }, []);

  const hide = useCallback((refocus = false) => {
    clearTimers();
    kept.current = false;
    const previous = targetRef.current;
    if (!previous) return;
    targetRef.current = null;
    geometry.current = null;
    near.current = null;
    setTarget(null);
    setPlaced(false);
    if (refocus) {
      quietFocus.current = previous.id;
      nodeOf(previous.id)?.focus({ preventScroll: true });
    }
  }, [clearTimers, nodeOf]);

  const show = useCallback((next: Target) => {
    clearTimers();
    if (!describeRef.current(next.id)) return;
    const current = targetRef.current;
    if (current?.id === next.id) return;
    targetRef.current = next;
    // The way to the previous card is not the way to this one.
    geometry.current = null;
    near.current = null;
    setTarget(next);
    // Moving from one node to the next keeps the card on screen: it slides
    // to its new place on the next frame instead of fading out and in.
    if (!current) setPlaced(false);
  }, [clearTimers]);

  const cancelClose = useCallback(() => {
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);

  /**
   * The focus in the card holds it open, as long as the keyboard put it
   * there: a click leaves the focus on the button it pressed (the model
   * picker gives it back to its trigger), and a mouse that then leaves the
   * card must still close it.
   */
  const focusHolds = useCallback((): boolean => {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !cardRef.current?.contains(active)) return false;
    if (targetRef.current?.by !== 'hover') return true;
    try { return active.matches(':focus-visible'); } catch { return true; }
  }, []);

  /**
   * Asked again when the close delay runs out, not only when it starts: the
   * node's native `pointerleave` reaches us after React already handled the
   * card's `pointerenter` for the same move (React reads it off `pointerout`),
   * so a clock started on leaving the node may be running while the pointer
   * rests on the card, a picker it opened included.
   */
  const stays = useCallback((): boolean => {
    if (held() || focusHolds()) return true;
    if (targetRef.current?.by !== 'hover') return false;
    return near.current === true || !!cardRef.current?.matches(':hover');
  }, [focusHolds]);

  const scheduleClose = useCallback(() => {
    if (held() || focusHolds()) return;
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      if (!stays()) hide();
    }, CLOSE_DELAY);
  }, [hide, focusHolds, stays]);

  const intend = useCallback((id: string, by: Target['by']) => {
    if (suspended.current) return;
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
    const current = targetRef.current;
    if (current?.id === id) return;
    if (current) { show({ id, by }); return; }
    if (pending.current === id) return;
    if (openTimer.current != null) window.clearTimeout(openTimer.current);
    pending.current = id;
    openTimer.current = window.setTimeout(() => show({ id, by }), OPEN_DELAY);
  }, [show]);

  useEffect(() => {
    controller.current = {
      hover: (id) => intend(id, 'hover'),
      leave: (id) => {
        if (pending.current === id) {
          if (openTimer.current != null) window.clearTimeout(openTimer.current);
          openTimer.current = null;
          pending.current = null;
        }
        const current = targetRef.current;
        if (current?.id === id && current.by !== 'tap') scheduleClose();
      },
      tap: (id) => {
        if (suspended.current) return;
        if (targetRef.current?.id === id) hide();
        else show({ id, by: 'tap' });
      },
      focus: (id) => {
        if (quietFocus.current === id) { quietFocus.current = null; return; }
        intend(id, 'keyboard');
      },
      blur: (id, next) => {
        if (next instanceof Node && cardRef.current?.contains(next)) return;
        if (quietFocus.current === id) quietFocus.current = null;
        controller.current?.leave(id);
      },
      enter: (id) => {
        const card = cardRef.current;
        if (targetRef.current?.id !== id || !card) return false;
        const first = card.querySelector<HTMLElement>(FOCUSABLE);
        if (!first) return false;
        first.focus();
        return true;
      },
      open: (id) => {
        if (suspended.current) return;
        if (targetRef.current?.id !== id) show({ id, by: 'tap' });
      },
      close: () => hide(),
      suspend: () => { suspended.current = true; hide(); },
      resume: () => { suspended.current = false; },
    };
    return () => { controller.current = null; clearTimers(); };
  }, [controller, intend, scheduleClose, show, hide, clearTimers]);

  // A press anywhere else closes the card, a tapped one included. Not while
  // something it opened (the model picker, a confirmation) is on screen.
  useEffect(() => {
    if (!target) return;
    const onDown = (event: PointerEvent) => {
      if (held()) return;
      const at = event.target;
      if (!(at instanceof Node)) return;
      if (cardRef.current?.contains(at)) return;
      // The node's own tap toggles the card in its click handler.
      if (nodeOf(target.id)?.contains(at)) return;
      hide();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [target, nodeOf, hide]);

  // A card the mouse opened follows the mouse, not a clock: it stays while
  // the pointer is on the node, on the card or on the way between them, and
  // starts closing once it is on none of them.
  useEffect(() => {
    if (!target || target.by !== 'hover') return;
    const onMove = (event: PointerEvent) => {
      // Read even while something holds the card: when it lets go, `leftAlone` asks where the pointer is.
      if (event.pointerType !== 'mouse') return;
      // The ref, not this render's target: a move onto another node lands
      // here after its `hover` switched the card, before React re-rendered.
      const current = targetRef.current;
      if (!current || current.by !== 'hover') return;
      const at = event.target;
      const on = at instanceof Node && (cardRef.current?.contains(at) || nodeOf(current.id)?.contains(at));
      const shape = geometry.current;
      near.current = !!on || (!!shape && inCardBridge({ x: event.clientX, y: event.clientY }, shape.node, shape.card));
      if (near.current) cancelClose();
      else if (closeTimer.current == null && !held()) scheduleClose();
    };
    // Out of the window there is no move left to read.
    const onOut = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.relatedTarget != null) return;
      near.current = false;
      scheduleClose();
    };
    document.addEventListener('pointermove', onMove, { capture: true, passive: true });
    document.addEventListener('pointerout', onOut, true);
    return () => {
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerout', onOut, true);
    };
  }, [target, nodeOf, cancelClose, scheduleClose]);

  // The state and the mission move while the card is open.
  useEffect(() => {
    if (!target) return;
    const timer = window.setInterval(() => setTick((n) => n + 1), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [target]);

  // Follows the node on every frame: the canvas zooms, pans and settles
  // under the card. Only a change of place is written.
  useLayoutEffect(() => {
    if (!target) return;
    const card = cardRef.current;
    if (!card) return;
    let frame = 0;
    let written = { left: 0, top: 0 };
    let shown: boolean | null = null;
    const step = () => {
      frame = requestAnimationFrame(step);
      const core = nodeOf(target.id)?.querySelector('circle.node-core');
      const area = stageRef.current?.parentElement;
      if (!core || !area) { hide(); return; }
      const box = area.getBoundingClientRect();
      // The top bar floats over the canvas; in an island its height is 0.
      const topBar = parseInt(getComputedStyle(area).getPropertyValue('--timon-topbar-h'), 10);
      const bounds: CardRect = {
        left: box.left + EDGE,
        top: box.top + (Number.isFinite(topBar) ? topBar : 0) + EDGE,
        right: box.right - EDGE,
        bottom: box.bottom - EDGE,
      };
      const disc = core.getBoundingClientRect();
      const visible = disc.right > bounds.left && disc.left < bounds.right && disc.bottom > bounds.top && disc.top < bounds.bottom;
      if (visible !== shown) {
        shown = visible;
        card.dataset.offscreen = visible ? '' : 'true';
      }
      if (!visible) { geometry.current = null; return; }
      const at = placeNodeCard({
        node: { left: disc.left, top: disc.top, right: disc.right, bottom: disc.bottom },
        card: { width: card.offsetWidth, height: card.offsetHeight },
        bounds,
        obstacles: obstaclesIn(bounds),
      });
      // `fixed` resolves against the page's island when there is one: the
      // card's own offset says where its box starts.
      const own = card.getBoundingClientRect();
      const left = Math.round(at.left - (own.left - written.left));
      const top = Math.round(at.top - (own.top - written.top));
      if (left !== written.left || top !== written.top) {
        written = { left, top };
        card.style.left = `${left}px`;
        card.style.top = `${top}px`;
        card.dataset.side = at.side;
      }
      geometry.current = {
        node: { left: disc.left, top: disc.top, right: disc.right, bottom: disc.bottom },
        card: { left: at.left, top: at.top, right: at.left + card.offsetWidth, bottom: at.top + card.offsetHeight },
      };
      setPlaced(true);
    };
    card.style.left = '0px';
    card.style.top = '0px';
    step();
    return () => cancelAnimationFrame(frame);
  }, [target, nodeOf, stageRef, hide]);

  const subject = target ? describe(target.id) : null;

  /** Once nothing holds the card, it closes unless the pointer (on its way included) or the focus is on it, as after leaving it. */
  const leftAlone = () => {
    const card = cardRef.current;
    if (!target || target.by === 'tap' || !card) return;
    const pointerNear = near.current ?? card.matches(':hover');
    if (!pointerNear) scheduleClose();
  };

  const value = useMemo<AgentNodeCard | null>(() => {
    if (!target || !subject) return null;
    const { agent } = subject;
    return {
      agent,
      canEdit,
      openedBy: target.by,
      openChat: () => { hide(); openChat(chatHref(agent.name), router); },
      openSettings: () => { hide(); openAgentEditor({ agent: agent.name }); },
      keepOpen: (on) => {
        kept.current = on;
        if (!on) leftAlone();
      },
      close: () => hide(target.by === 'keyboard'),
      setModel: async (pick) => {
        busy.current = true;
        try {
          if (agent.state === 'thinking' || agent.state === 'needs_action') {
            const yes = await confirmAction({
              title: t('agentsPage.card.modelWhileWorking', { agent: agent.label }),
              confirmLabel: t('agentsPage.card.modelConfirm'),
            });
            if (!yes) return false;
          }
          const patch: Record<string, unknown> = { backend: pick.backend, model: pick.model };
          // A thinking level the new model does not take would fail its next start.
          const effort = subject.reasoningEffort;
          if (effort && !keepEffort(effort, thinkingValues(thinkingBarFor(catalog, pick.backend, pick.model)))) patch.reasoningEffort = null;
          const res = await fetch(`/api/ui/agents/${encodeURIComponent(agent.name)}/config`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(patch),
          });
          if (!res.ok) {
            const body = await res.json().catch(() => null);
            toast.error(t('agentsPage.card.modelFailed', { error: apiErrorMessage(body, { status: res.status }) }));
            return false;
          }
          toast.success(t('agentsPage.card.modelSaved', { agent: agent.label, model: pick.model }));
          reload();
          announceAgentsChanged();
          return true;
        } catch (err) {
          toast.error(t('agentsPage.card.modelFailed', { error: String((err as Error).message || err) }));
          return false;
        } finally {
          busy.current = false;
          leftAlone();
        }
      },
    };
  }, [target, subject, canEdit, hide, router, scheduleClose, catalog, reload]);

  if (!target || !value) return null;

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      // A picker or a dialog the card opened closes first, on its own.
      if (held()) return;
      event.stopPropagation();
      hide(true);
      return;
    }
    if (event.key !== 'Tab') return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = items[0];
    const last = items[items.length - 1];
    // The card sits beside its node in the focus order: out of either end, back to the node.
    if ((!event.shiftKey && document.activeElement === last) || (event.shiftKey && document.activeElement === first)) {
      event.preventDefault();
      hide(true);
    }
  };

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={t('agentsPage.card.label', { name: value.agent.label })}
      data-agents-node-card=""
      // The page menu leaves a right click on the card alone.
      data-agents-context-local=""
      onKeyDown={onKeyDown}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') cancelClose();
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse' && target.by !== 'tap') scheduleClose();
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        if (target.by === 'keyboard' && !(next instanceof Node && nodeOf(target.id)?.contains(next))) scheduleClose();
      }}
      className="agents-node-card fixed z-[9] w-[288px] max-w-[calc(100vw-24px)] rounded-2xl bg-popover p-4 text-popover-foreground shadow-elev-3 motion-safe:transition-opacity motion-safe:duration-150 data-[offscreen=true]:pointer-events-none data-[offscreen=true]:opacity-0"
      style={{ visibility: placed ? 'visible' : 'hidden', opacity: placed ? undefined : 0 }}
    >
      <AgentNodeCardContext.Provider value={value}>
        <SlotSingle name={AGENTS_NODE_CARD_SLOT} />
      </AgentNodeCardContext.Provider>
    </div>
  );
}

/** What the card keeps clear of: the widget rails, the page's action and help buttons, the workspace selector, the phone's bottom bar and drawer. */
function obstaclesIn(bounds: CardRect): CardRect[] {
  const out: CardRect[] = [];
  const width = bounds.right - bounds.left;
  const add = (el: Element | null, wide = false) => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    // A rail unfolded over the whole canvas on a narrow screen is a sheet, not an edge.
    if (r.width <= 0 || r.height <= 0 || (!wide && r.width > width / 2)) return;
    out.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  };
  document.querySelectorAll('[id^="rail-agents."]').forEach((rail) => add(rail.firstElementChild));
  add(document.querySelector('[data-agents-actions-trigger]'));
  add(document.querySelector('[data-agents-help-trigger]'));
  // The workspace selector at the foot of the canvas is a band across it: an edge however wide.
  add(document.querySelector('[data-agents-workspace-dock]'), true);
  // On a phone: the page's bottom bar, and the workspace drawer while it is open.
  add(document.querySelector('[data-agents-mobile-bar]'), true);
  add(document.querySelector('[data-agents-workspace-sheet]'), true);
  return out;
}
