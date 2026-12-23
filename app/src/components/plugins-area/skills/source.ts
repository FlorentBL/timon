/** What the Skills space counts and searches: the skills of this machine, as the common card. */
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { matchFields, type SearchFields } from '@/lib/plugin-search';
import { skillHref, type SkillOrigin } from '@/lib/plugins-routes';
import { SHIPPED_SKILL_IDS } from '@/lib/shipped-skills';
import { dedupeSkills, type Skill } from '@/lib/skill-sources';
import type { AreaItem } from '../items/context';
import type { SourceRead } from '../use-source';

export type SkillEntry = {
  item: AreaItem;
  href: string;
  origin: SkillOrigin;
  skill: Skill;
};

export function skillOrigin(skill: Pick<Skill, 'source' | 'id'>): SkillOrigin {
  if (skill.source === 'plugin') return 'plugin';
  if (skill.source === 'claude-user') return 'imported';
  return skill.source === 'timon' && SHIPPED_SKILL_IDS.has(skill.id) ? 'shipped' : 'you';
}

export function originLabel(origin: SkillOrigin): string {
  return t(`pluginsArea.skills.origin.${origin}`, { brand: BRAND.displayName });
}

export function skillEntries(skills: readonly Skill[]): SkillEntry[] {
  return dedupeSkills([...skills]).map((skill) => {
    const origin = skillOrigin(skill);
    // A masked entry has its own address: the id alone names the one masking it.
    const href = skill.shadowed ? skillHref(skill.id, skill.source, skill.format) : skillHref(skill.id);
    return {
      item: {
        kind: 'skill',
        id: skill.id,
        name: skill.title || skill.id,
        description: skill.description ?? null,
        author: originLabel(origin),
        state: 'ready',
        note: null,
        usedBy: [],
      },
      href,
      origin,
      skill,
    };
  });
}

export async function loadSkills(signal: AbortSignal): Promise<SourceRead<SkillEntry>> {
  const response = await fetch('/api/ui/skills', { cache: 'no-store', signal });
  if (!response.ok) throw new Error(`GET /api/ui/skills → ${response.status}`);
  const data = await response.json() as { skills?: Skill[] };
  return { items: skillEntries(data.skills ?? []), partial: false };
}

export function skillFields(entry: SkillEntry): SearchFields {
  const { item } = entry;
  return {
    name: [item.name, item.id],
    description: item.description ? [item.description] : [],
    keyword: [],
    category: [],
    publisher: item.author ? [item.author] : [],
  };
}

export function searchSkills(entries: readonly SkillEntry[], terms: readonly string[]): SkillEntry[] {
  return entries
    .map((entry) => ({ entry, hit: matchFields(terms, skillFields(entry)) }))
    .filter((match) => match.hit !== null)
    .sort((a, b) => b.hit!.score - a.hit!.score || a.entry.item.name.localeCompare(b.entry.item.name))
    .map((match) => match.entry);
}
