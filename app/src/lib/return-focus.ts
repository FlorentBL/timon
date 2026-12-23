/**
 * Gives the keyboard back when a dialog opened by code closes. Radix only
 * knows the way back to a `DialogTrigger`: without one, focus lands on `body`
 * and a keyboard reader starts again at the top of the app.
 */
import { useMemo, useRef } from 'react';

export type ReturnFocus = {
  /** At the click, before the opener is disabled: `control`, else what holds focus. */
  remember: (control?: HTMLElement | null) => void;
  /** The opener is about to go: close on the page instead. */
  forget: () => void;
  /** For the dialog's `onCloseAutoFocus`. */
  restore: (event: Event) => void;
};

/** An open dialog underneath is the page; else the app's main area. */
function pageOf(doc: Document): HTMLElement | null {
  return doc.querySelector<HTMLElement>('[role="dialog"][data-state="open"]') ?? doc.querySelector<HTMLElement>('main');
}

export function useReturnFocus(): ReturnFocus {
  const opener = useRef<HTMLElement | null>(null);
  return useMemo(() => ({
    remember: (control) => {
      const held = control ?? (document.activeElement as HTMLElement | null);
      opener.current = held && held !== document.body ? held : null;
    },
    forget: () => { opener.current = null; },
    restore: (event) => {
      const control = opener.current;
      const back = control?.isConnected && !control.matches(':disabled') ? control : pageOf(document);
      if (!back) return;
      event.preventDefault();
      if (back !== control && !back.hasAttribute('tabindex')) {
        back.tabIndex = -1;
        // A landing place, not a control: no ring around the whole page.
        back.style.outline = 'none';
      }
      back.focus({ preventScroll: true });
    },
  }), []);
}
