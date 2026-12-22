'use client';

/** Going back inside the Plugins area: the view the reader came from, else the area's home. */
import { createContext, useContext, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { t } from '@/lib/i18n';
import { PLUGINS_HOME, pluginsLocation, type PluginsLocation } from '@/lib/plugins-routes';

export type AreaNav = {
  /** The path of the view before this one; `null` when the reader arrived here directly. */
  previous: string | null;
  back: () => void;
};

const NavContext = createContext<AreaNav | null>(null);

export const AreaNavProvider = NavContext.Provider;

export function useAreaNav(): AreaNav {
  const router = useRouter();
  const nav = useContext(NavContext);
  return nav ?? { previous: null, back: () => router.push(PLUGINS_HOME) };
}

/** The words of a view, for the button that leads back to it. */
export function locationLabel(location: PluginsLocation): string {
  switch (location.view) {
    case 'installed': return t('pluginsArea.sidebar.installed');
    case 'modules': return t('pluginsArea.sidebar.modules');
    case 'search': return t('pluginsArea.sidebar.results');
    case 'category': return t(`pluginsArea.categories.${location.category}.name`);
    case 'publisher': return location.handle;
    case 'plugin': return t('pluginsPlugin.back');
    default: return t('pluginsArea.sidebar.label');
  }
}

export function AreaBackButton(): ReactElement {
  const { previous, back } = useAreaNav();
  return (
    <button
      type="button"
      onClick={back}
      className="-ml-1.5 inline-flex h-8 items-center gap-1.5 rounded-lg pl-1.5 pr-2.5 text-[13px] text-muted-foreground hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden />
      {locationLabel(pluginsLocation(previous ?? PLUGINS_HOME))}
    </button>
  );
}
