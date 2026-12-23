'use client';

/** How many of each kind answer the words typed: the switch and the "Also in" sections. */
import { useSearchParams } from 'next/navigation';
import { directoryViews, filterViews } from '@/lib/plugin-view';
import { searchTerms } from '@/lib/plugin-search';
import { usePluginsArea } from './area-data';
import { searchConnectors, type ConnectorEntry } from './connectors/source';
import { searchSkills, type SkillEntry } from './skills/source';
import { useAreaSources } from './sources';

export type AreaMatches = {
  q: string;
  terms: string[];
  plugins: ReturnType<typeof filterViews>;
  connectors: ConnectorEntry[];
  skills: SkillEntry[];
};

export function useAreaMatches(): AreaMatches {
  const q = useSearchParams().get('q') ?? '';
  const terms = q ? searchTerms(q) : [];
  const { views } = usePluginsArea();
  const sources = useAreaSources();
  return {
    q,
    terms,
    plugins: q ? filterViews(directoryViews(views), { q }) : [],
    connectors: terms.length ? searchConnectors(sources.connectors.items, terms) : [],
    skills: terms.length ? searchSkills(sources.skills.items, terms) : [],
  };
}
