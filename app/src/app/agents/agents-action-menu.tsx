'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Plus } from 'lucide-react';
import { NativeViewCover } from '@/lib/native-view-cover';
import { AGENTS_ACTION_MENU_SLOT, AgentsActionMenuContext, type AgentsActionMenu } from '@/lib/agents-actions';
import { SlotSingle, useSlotEntries } from '@/lib/plugin-host/render';
import { t } from '@/lib/i18n';
import { placePopover } from '@/lib/popover-placement';

type Anchor = { x: number; y: number } | 'button';

/** The "+" button where it stands: floating (no host), in the phone's bar (its box), nowhere until that box is painted. */
function inBar(host: HTMLElement | null | undefined, button: ReactNode): ReactNode {
  if (host === undefined) return button;
  return host ? createPortal(button, host) : null;
}

const LOCAL_MENU = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="dialog"], [role="menu"], [data-agents-context-local]';
const MENU_ITEM = '[role="menuitem"], [data-slot-region="agents.toolbar"] :is(button, a[href])';

export function AgentsActionMenuHost({ children, run, canOpenOrganization, triggerHost }: {
  children: ReactNode;
  run: AgentsActionMenu['run'];
  canOpenOrganization: boolean;
  /**
   * On a phone, the box of the page's bottom bar the "+" button is painted in:
   * `null` until the bar is, absent on a wider screen (the floating button).
   */
  triggerHost?: HTMLElement | null;
}) {
  const id = useId();
  const scope = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [mounted, setMounted] = useState(false);
  const open = anchor !== null;
  // Nobody holds the menu for an account that may only see the Projects view
  // (the product's menu comes with the canvas): no "+" opening an empty box.
  const held = useSlotEntries(AGENTS_ACTION_MENU_SLOT).length > 0;
  // Mounted once the page has hydrated, not at the first opening: an entry may
  // hold a dialog another gesture opens (the assistant of a team pack just
  // turned on), which must show before anyone opened the menu.
  useEffect(() => { if (held) setMounted(true); }, [held]);

  const show = useCallback((next: Anchor) => {
    if (!menu.current?.contains(document.activeElement)) {
      const focused = document.activeElement;
      returnFocus.current = next !== 'button' && focused instanceof HTMLElement && scope.current?.contains(focused) ? focused : button.current;
    }
    setMounted(true);
    setAnchor(next);
  }, []);

  function close(restore = true) {
    setAnchor(null);
    if (restore) (returnFocus.current?.isConnected ? returnFocus.current : button.current)?.focus();
  }

  const items = useCallback(() => {
    return Array.from(menu.current?.querySelectorAll<HTMLElement>(MENU_ITEM) ?? []).filter((item) =>
      !item.matches(':disabled, [aria-disabled="true"]') && item.getClientRects().length > 0,
    );
  }, []);

  useLayoutEffect(() => {
    if (!anchor) return;
    const panel = menu.current;
    if (!panel) return;
    const pinned = anchor === 'button';
    const place = () => {
      const rect = pinned ? button.current?.getBoundingClientRect()
        : { top: anchor.y, bottom: anchor.y, left: anchor.x, right: anchor.x };
      if (!rect) return;
      const pos = placePopover(rect, { width: window.innerWidth, height: window.innerHeight }, {
        align: pinned ? 'end' : 'start', width: 248, maxHeight: 380,
      });
      panel.style.left = `${pos.left}px`;
      panel.style.top = pos.top === undefined ? '' : `${pos.top}px`;
      panel.style.bottom = pos.bottom === undefined ? '' : `${pos.bottom}px`;
      panel.style.width = `${pos.width}px`;
      panel.style.maxHeight = `${pos.maxHeight}px`;
    };
    place();
    (items()[0] ?? panel).focus();
    const onOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || panel.contains(event.target) || button.current?.contains(event.target)) return;
      setAnchor(null);
    };
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', onOutside);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', onOutside);
    };
  }, [anchor, items]);

  useEffect(() => {
    const fromPage = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
      const target = event.target;
      if (!(target instanceof Element) || target.closest(LOCAL_MENU)) return;
      if (target !== document.body && !scope.current?.contains(target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="dialog"][data-state="open"]')) return;
      event.preventDefault();
      const rect = target !== document.body && target !== scope.current && target !== button.current ? target.getBoundingClientRect() : null;
      show(rect ? { x: rect.left, y: rect.bottom } : 'button');
    };
    if (!held) return;
    window.addEventListener('keydown', fromPage);
    return () => window.removeEventListener('keydown', fromPage);
  }, [show, held]);

  function navigate(event: KeyboardEvent) {
    if (event.defaultPrevented || !menu.current?.contains(event.target as Node)) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const choices = items();
    if (!choices.length) return;
    event.preventDefault();
    const current = choices.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
      : event.key === 'ArrowDown' ? (current + 1) % choices.length
      : (current <= 0 ? choices.length : current) - 1;
    choices[next]?.focus();
  }

  return <div ref={scope} data-agents-page className="absolute inset-0" onContextMenu={(event) => {
    const target = event.target;
    if (!held || event.defaultPrevented || !(target instanceof Element) || !event.currentTarget.contains(target) || target.closest(LOCAL_MENU)) return;
    event.preventDefault();
    show({ x: event.clientX, y: event.clientY });
  }}>
    {children}
    {held && inBar(triggerHost, <button
      ref={button}
      type="button"
      data-agents-actions-trigger
      aria-label={t('agentsActions.label')}
      title={t('agentsActions.label')}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={mounted ? id : undefined}
      onClick={() => { if (open) close(); else show('button'); }}
      className={triggerHost === undefined
        ? 'fixed bottom-4 right-4 z-[7] grid size-12 place-items-center rounded-full bg-primary text-primary-foreground shadow-elev-2 transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'
        : 'grid size-11 place-items-center rounded-full bg-primary text-primary-foreground shadow-elev-1 transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card'}
    >
      <Plus className="size-6" aria-hidden="true" />
    </button>)}
    {/* Keep occupants mounted so a menu item can open its own portaled dialog. */}
    {mounted && createPortal(
      <div
        ref={menu}
        id={id}
        role="menu"
        hidden={!open}
        tabIndex={-1}
        aria-label={t('agentsActions.label')}
        onKeyDown={navigate}
        // The mouse moves the focus, as in a Radix menu: one highlighted
        // entry, not the focused one and the hovered one side by side.
        onPointerMove={(event) => {
          if (event.pointerType !== 'mouse') return;
          const target = event.target instanceof Element ? event.target.closest<HTMLElement>(MENU_ITEM) : null;
          if (target && event.currentTarget.contains(target) && document.activeElement !== target) target.focus({ preventScroll: true });
        }}
        onContextMenu={(event) => { if (event.currentTarget.contains(event.target as Node)) event.preventDefault(); }}
        onClick={(event) => {
          const target = event.target instanceof Element ? event.target.closest(MENU_ITEM) : null;
          if (target && event.currentTarget.contains(target) && !event.defaultPrevented) close();
        }}
        className="fixed z-[60] overflow-y-auto overscroll-contain rounded-xl bg-popover p-1.5 text-popover-foreground shadow-elev-3 outline-none [&_[data-slot-region]_a]:w-full [&_[data-slot-region]_button]:w-full [&_[data-slot-region]_button]:justify-start [&_[data-slot-region]_button]:border-transparent [&_[data-slot-region]_button]:bg-transparent [&_[data-slot-region]_button]:shadow-none [&_[data-slot-region]_button:hover]:bg-accent [&_[data-slot-region]_button:hover]:text-accent-foreground [&_[data-slot-region]_button:focus-visible]:bg-accent [&_[data-slot-region]_button:focus-visible]:text-accent-foreground"
      >
        {open && <NativeViewCover />}
        <AgentsActionMenuContext.Provider value={{ run, close, open, canOpenOrganization }}>
          <SlotSingle name={AGENTS_ACTION_MENU_SLOT} />
        </AgentsActionMenuContext.Provider>
      </div>, document.body,
    )}
  </div>;
}
