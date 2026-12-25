'use client';

/** The connectors and skills that answer the words typed. */
import { useSearchParams } from 'next/navigation';
import { searchTerms } from '@/lib/plugin-search';
import { searchConnectors, type ConnectorEntry } from './connectors/source';
import { searchSkills, type SkillEntry } from './skills/source';
import { useAreaSources } from './sources';

export type AreaMatches = {
  q: string;
  terms: string[];
  connectors: ConnectorEntry[];
  skills: SkillEntry[];
};

export function useAreaMatches(): AreaMatches {
  const q = useSearchParams().get('q') ?? '';
  const terms = q ? searchTerms(q) : [];
  const sources = useAreaSources();
  return {
    q,
    terms,
    connectors: terms.length ? searchConnectors(sources.connectors.items, terms) : [],
    skills: terms.length ? searchSkills(sources.skills.items, terms) : [],
  };
}
