'use client';

/**
 * The search keys of the Agents page: F3, Ctrl/Cmd+F and Ctrl/Cmd+K (and `/`
 * from the page) put the cursor in the search of the view on screen — the
 * project search on the Projects view, the agent search on the canvas.
 *
 * They replace the browser's own find, so they are taken only on this page:
 * from inside it, or with nothing focused. Never from another field (a key
 * typed there belongs to it), nor under an open dialog. Each view registers
 * its handler while it is mounted, and only the view on screen is: there is
 * never a second handler to focus a second field, and the listener leaves
 * with the view.
 */
import { useEffect, useRef, type RefObject } from 'react';

/** What `aria-keyshortcuts` announces on a view's search field or button. */
export const VIEW_SEARCH_KEYSHORTCUTS = '/ F3 Control+F Meta+F Control+K Meta+K';

/**
 * `find` for the keys that also mean "find" to the browser, taken with
 * nothing focused too; `slash` for `/`, taken from the page only; `null` for
 * any other key. Shift and Alt leave the browser its own combinations
 * (Shift+F3 finds the previous match).
 */
export function viewSearchKey(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): 'find' | 'slash' | null {
  if (event.altKey || event.shiftKey) return null;
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (key === 'f3') return mod ? null : 'find';
  if (mod && (key === 'f' || key === 'k')) return 'find';
  if (event.key === '/' && !mod) return 'slash';
  return null;
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

const OPEN_DIALOG = '[role="dialog"][aria-modal="true"], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]';

/**
 * Calls `onSearch` when a search key is pressed on the page holding `anchor`
 * (its `[data-agents-page]`, else `anchor` itself). `field` is the view's own
 * search field, if it has one: the key pressed there selects it again rather
 * than letting the browser's find open. `enabled: false` registers nothing.
 */
export function useViewSearchShortcut({ anchor, field, enabled = true, onSearch }: {
  anchor: RefObject<HTMLElement | null>;
  field?: RefObject<HTMLElement | null>;
  enabled?: boolean;
  onSearch: () => void;
}): void {
  // Read at the key, not at registration: a new closure each render must not re-register.
  const latest = useRef(onSearch);
  latest.current = onSearch;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const kind = viewSearchKey(event);
      if (!kind) return;
      const target = event.target;
      // In its own field `/` is a character to type; only the find keys select it again.
      const own = kind === 'find' && !!field?.current && target === field.current;
      if (isEditable(target) && !own) return;
      const page = anchor.current?.closest('[data-agents-page]') ?? anchor.current;
      const onPage = target instanceof Node && !!page?.contains(target);
      if (!onPage && !(kind === 'find' && target === document.body)) return;
      if (document.querySelector(OPEN_DIALOG)) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled, anchor, field]);
}
