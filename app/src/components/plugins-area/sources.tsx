'use client';

/**
 * The connectors and skills the whole area reads: the counts of the sidebar,
 * the switch and the one search. Each is read only while it shows somewhere,
 * and apart from the others.
 */
import { createContext, useContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { offeredSpaces, type AreaSpace } from '@/lib/area-spaces';
import { useCapabilities } from '@/lib/capabilities';
import { PLUGINS_HOME, pluginsLocation, spaceOfPath } from '@/lib/plugins-routes';
import { onSkillsChanged } from '@/lib/skill-island-content';
import { useOptionalPluginsArea } from './area-data';
import { CONNECTORS_CHANGED, loadConnectors, type ConnectorEntry } from './connectors/source';
import { withProviders } from './provided-by';
import { loadSkills, type SkillEntry } from './skills/source';
import { useSource, type Source } from './use-source';

export type AreaSources = {
  /** The spaces the menu and the switch offer to this viewer. */
  offered: AreaSpace[];
  connectors: Source<ConnectorEntry>;
  skills: Source<SkillEntry>;
};

const SourcesContext = createContext<AreaSources | null>(null);

/** For the area's screens and tests: a value given as is. */
export const AreaSourcesProvider = SourcesContext.Provider;

/** `null` outside the area. */
export function useOptionalAreaSources(): AreaSources | null {
  return useContext(SourcesContext);
}

export function useAreaSources(): AreaSources {
  const sources = useContext(SourcesContext);
  if (!sources) throw new Error('useAreaSources() outside the Plugins area');
  return sources;
}

export function AreaSourcesData({ children }: { children: ReactNode }): ReactElement {
  const offered = offeredSpaces(useCapabilities());
  const pathname = usePathname();
  const space = spaceOfPath(pathname);
  const searching = (useSearchParams().get('q') ?? '') !== '';
  const [connectorChanges, setConnectorChanges] = useState(0);
  const [skillChanges, setSkillChanges] = useState(0);

  useEffect(() => {
    const changed = (): void => setConnectorChanges((n) => n + 1);
    window.addEventListener(CONNECTORS_CHANGED, changed);
    return () => window.removeEventListener(CONNECTORS_CHANGED, changed);
  }, []);
  useEffect(() => onSkillsChanged(() => setSkillChanges((n) => n + 1)), []);

  const wanted = (other: AreaSpace): boolean => space === other || (searching && offered.includes(other));
  // Discover draws the connectors' marks on their card.
  const marks = pathname === PLUGINS_HOME && offered.includes('connectors');
  // A plugin's page says which skills and connectors it brings.
  const pluginPage = pluginsLocation(pathname ?? '').view === 'plugin';
  const brought = (other: AreaSpace): boolean => pluginPage && offered.includes(other);
  const connectors = useSource(loadConnectors, wanted('connectors') || brought('connectors') || marks, `${pathname}:${connectorChanges}`);
  const skills = useSource(loadSkills, wanted('skills') || brought('skills'), `${pathname}:${skillChanges}`);
  const views = useOptionalPluginsArea()?.views;
  const connectorItems = useMemo(() => withProviders(connectors.items, views ?? []), [connectors.items, views]);
  const skillItems = useMemo(() => withProviders(skills.items, views ?? []), [skills.items, views]);

  return (
    <AreaSourcesProvider value={{ offered, connectors: { ...connectors, items: connectorItems }, skills: { ...skills, items: skillItems } }}>
      {children}
    </AreaSourcesProvider>
  );
}
