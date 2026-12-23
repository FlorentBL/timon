'use client';

/**
 * The connectors and skills the whole area reads: the counts of the sidebar,
 * the switch and the one search. Each is read only while it shows somewhere,
 * and apart from the others.
 */
import { createContext, useContext, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { offeredSpaces, type AreaSpace } from '@/lib/area-spaces';
import { useCapabilities } from '@/lib/capabilities';
import { PLUGINS_HOME, spaceOfPath } from '@/lib/plugins-routes';
import { onSkillsChanged } from '@/lib/skill-island-content';
import { CONNECTORS_CHANGED, loadConnectors, type ConnectorEntry } from './connectors/source';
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
  const connectors = useSource(loadConnectors, wanted('connectors') || marks, `${pathname}:${connectorChanges}`);
  const skills = useSource(loadSkills, wanted('skills'), `${pathname}:${skillChanges}`);

  return <AreaSourcesProvider value={{ offered, connectors, skills }}>{children}</AreaSourcesProvider>;
}
