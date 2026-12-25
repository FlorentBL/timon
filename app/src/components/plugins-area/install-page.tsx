'use client';

/**
 * The file being installed, held above every view of the area: whichever way it
 * came in (dropped anywhere, picked, found in the plugins folder), its page is
 * `/plugins/install`. The preview lives here with its token, never in the
 * address; leaving the page tells the daemon to forget it.
 */
import { createContext, useContext, useEffect, useMemo, useRef, type ReactElement, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useInstallSession, type InstallOffer, type InstallSession } from '@/components/use-install-session';
import { PLUGINS_INSTALL, PLUGINS_INSTALLED, pluginHref } from '@/lib/plugins-routes';

export type InstallPage = {
  session: InstallSession;
  /** Shows the plugin on its page. */
  open: (offer: InstallOffer) => void;
};

const InstallPageContext = createContext<InstallPage | null>(null);

/** `null` outside the area, where a plugin read from a file opens a window instead. */
export function useInstallPage(): InstallPage | null {
  return useContext(InstallPageContext);
}

export function InstallPageData({ children }: { children: ReactNode }): ReactElement {
  const router = useRouter();
  const pathname = usePathname();
  const session = useInstallSession({
    // In place of the install page: going back from the plugin skips it.
    onLanded: (outcome) => router.replace(outcome.ok ? pluginHref(outcome.id) : PLUGINS_INSTALLED),
  });
  const { begin, dismiss } = session;
  // The page is reached a moment after the preview: only leaving it from there counts.
  const reached = useRef(false);

  useEffect(() => {
    if (pathname === PLUGINS_INSTALL) {
      reached.current = true;
    } else if (reached.current) {
      reached.current = false;
      dismiss();
    }
  }, [pathname, dismiss]);

  const value = useMemo<InstallPage>(() => ({
    session,
    open: (offer) => {
      begin(offer);
      if (pathname !== PLUGINS_INSTALL) router.push(PLUGINS_INSTALL);
    },
  }), [session, begin, pathname, router]);

  return (
    <InstallPageContext.Provider value={value}>
      {children}
      {session.errorDialog}
    </InstallPageContext.Provider>
  );
}
