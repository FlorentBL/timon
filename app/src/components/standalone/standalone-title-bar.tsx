'use client';

/**
 * The title bar of a standalone app's window: its logo, its name, and what
 * the page said it shows (`setTitle`). Nothing to click: the app is the page
 * below it.
 *
 * It takes the top bar's place in the frame of the desktop window
 * (`components/window-frame.tsx`): `timon-topbar-bar` makes it the drag area,
 * it is 3rem high like the band of the drawn buttons, and it keeps room at its
 * ends for them (Windows, Linux) or for the traffic lights (macOS). In a
 * browser those rooms are 0 and the bar is a plain header. Opened from a
 * phone's home screen, the page paints under the status bar
 * (`black-translucent`): the bar grows by the safe area above it.
 */
import type { ReactElement } from 'react';
import { AppWindow, Loader2 } from 'lucide-react';
import { t } from '@/lib/i18n';

export function StandaloneTitleBar({ name, logo, title, reconnecting = false }: {
  name: string | null;
  logo: string | null;
  title?: string | null;
  /** Timon stopped answering while the page stays on screen. */
  reconnecting?: boolean;
}): ReactElement {
  return (
    <header
      data-standalone-bar=""
      className="timon-topbar-bar relative flex h-[calc(3rem+env(safe-area-inset-top,0px))] shrink-0 items-center pt-[env(safe-area-inset-top,0px)] gap-2.5 bg-chrome pl-[calc(0.875rem+var(--timon-window-lights-w,0px))] pr-[calc(0.875rem+var(--timon-window-controls-w,0px))]"
    >
      {logo
        // eslint-disable-next-line @next/next/no-img-element -- a checked `data:` image, nothing to optimise
        ? <img src={logo} alt="" draggable={false} className="size-5 shrink-0 rounded-[5px] object-contain" />
        : <AppWindow className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      <div className="flex min-w-0 flex-1 items-baseline gap-2">
        {name && <h1 className="min-w-0 truncate text-sm font-semibold">{name}</h1>}
        {title && <span className="min-w-0 truncate text-sm text-muted-foreground">{title}</span>}
      </div>
      {reconnecting && (
        <span role="status" className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          {t('standaloneApp.reconnecting')}
        </span>
      )}
    </header>
  );
}
