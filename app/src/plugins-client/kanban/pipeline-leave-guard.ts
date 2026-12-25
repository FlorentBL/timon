'use client';

/**
 * Asks before leaving a page that holds unsaved changes, in exactly two cases:
 *   - the page is closed or reloaded (or an address typed), through
 *     `beforeunload`;
 *   - an in-app link or button of the page leaves it: a click listener in the
 *     capture phase stops the click before Next's own handler sees it, asks,
 *     then clicks again once the person agreed — so the link navigates as it
 *     always does. (The editor's own buttons never navigate; the links around
 *     it, the sidebar's included, are the ways out a click takes.) A control
 *     of the page that unmounts the guarded view without a new address (the
 *     pipelines page's tabs) is named by a selector and asked about the same
 *     way.
 * History navigation between app routes (Back, Forward) is not questioned, on
 * purpose: no app-level router guard is added for it. The drafts stay in
 * `pipeline-draft-store.ts`, and the editor recovers them when the person
 * comes back.
 */
import { useEffect } from 'react';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { t } from '@/lib/i18n';

type Click = Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'target'>;

/** The in-app link a click leaves the page through, or null when it is not
 *  one to question: a modified click (new tab), a link to another site or a
 *  download, a link to the page already open. */
export function leavingLink(event: Click, current: URL): HTMLAnchorElement | null {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const target = event.target as Element | null;
  const anchor = target && typeof target.closest === 'function' ? target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!anchor || anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return null;
  const url = new URL(anchor.getAttribute('href') ?? '', current);
  if (url.origin !== current.origin || url.pathname === current.pathname) return null;
  return anchor;
}

/** An in-page control that leaves the guarded view without changing the
 *  address (a tab that unmounts it), named by the selector its guard gives.
 *  A plain click only, as for a link. */
export function leavingControl(event: Click, selector: string | undefined): HTMLElement | null {
  if (!selector || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const target = event.target as Element | null;
  return target && typeof target.closest === 'function' ? target.closest<HTMLElement>(selector) : null;
}

/** `leaves`: a selector for the page's own controls that drop the guarded
 *  view (the pipelines page's tabs), asked about like a link. */
export function useLeaveGuard(active: boolean, leaves?: string): void {
  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    // The link or control the person agreed to follow: its second click goes through.
    let allowed: HTMLElement | null = null;
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    const onClick = (e: MouseEvent) => {
      const anchor = leavingLink(e, new URL(window.location.href)) ?? leavingControl(e, leaves);
      if (!anchor) return;
      if (anchor === allowed) { allowed = null; return; }
      e.preventDefault();
      e.stopPropagation();
      void confirmAction({
        title: t('kanbanPipelines.leave.title'),
        description: t('kanbanPipelines.leave.description'),
        confirmLabel: t('kanbanPipelines.leave.confirm'),
        cancelLabel: t('kanbanPipelines.leave.cancel'),
        destructive: true,
      }).then((leave) => {
        if (!leave || !anchor.isConnected) return;
        allowed = anchor;
        anchor.click();
      });
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [active, leaves]);
}
