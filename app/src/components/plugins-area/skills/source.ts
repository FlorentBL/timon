/** What the Skills space counts and searches: the skills of this machine, as the common card. */
import { loadAttachments, type Attachments } from '@/components/skills/use-skill-access';
import { BRAND } from '@/lib/brand';
import { formatRelativeTime } from '@/lib/intl';
import { t } from '@/lib/i18n';
import { matchFields, type SearchFields } from '@/lib/plugin-search';
import { skillHref, type SkillOrigin } from '@/lib/plugins-routes';
import { SHIPPED_SKILL_IDS } from '@/lib/shipped-skills';
import { skillReachesMissions } from '@/lib/skill-import';
import { holdersOf } from '@/lib/skill-holders';
import { dedupeSkills, type Skill } from '@/lib/skill-sources';
import type { AreaItem } from '../items/context';
import { providedBy } from '../provided-by';
import type { SourceRead } from '../use-source';

export type SkillEntry = {
  item: AreaItem;
  href: string;
  origin: SkillOrigin;
  skill: Skill;
  /** The quiet words of its card: command, id, age and what it cannot do. */
  notes: string[];
};

/**
 * Every source has its origin. A skill a plugin brought is the plugin's,
 * wherever it was written; an imported copy is a plain Timon skill that nothing
 * tells apart, so it has no origin of its own.
 */
export function skillOrigin(skill: Pick<Skill, 'source' | 'provided_by'>): SkillOrigin {
  if (skill.source === 'plugin' || skill.provided_by) return 'plugin';
  if (skill.source === 'claude-user') return 'global';
  return skill.source === 'project' ? 'project' : 'timon';
}

/** Several files may share an id: source and path tell them apart. */
export function skillKey(entry: SkillEntry): string {
  return `${entry.skill.source}:${entry.skill.id}:${entry.skill.path}`;
}

export function originLabel(origin: SkillOrigin): string {
  return t(`pluginsArea.skills.origin.${origin}`, { brand: BRAND.displayName });
}

/** The plugin a `plugin` skill comes from: the namespace of its id. */
export function skillPlugin(skill: Pick<Skill, 'source' | 'id'>): string | null {
  return skill.source === 'plugin' && skill.id.includes(':') ? skill.id.slice(0, skill.id.indexOf(':')) : null;
}

/** Who wrote it, in words: what a card says under the name. */
export function skillAuthor(skill: Pick<Skill, 'source' | 'id' | 'provided_by'>): string {
  const brand = BRAND.displayName;
  const plugin = skillPlugin(skill);
  if (plugin) return t('pluginsArea.skills.by.plugin', { plugin });
  if (skill.source === 'claude-user') return t('pluginsArea.skills.by.global');
  if (skill.source === 'project') return t('pluginsArea.skills.by.project');
  if (skill.source === 'plugin') return originLabel('plugin');
  return t(`pluginsArea.skills.by.${SHIPPED_SKILL_IDS.has(skill.id) ? 'shipped' : 'you'}`, { brand });
}

function skillNotes(skill: Skill): string[] {
  return [
    skill.format === 'claude-cmd' ? t('skillIsland.command') : null,
    `/${skill.id}`,
    skill.shadowed ? t('skillsPage.shadowed') : formatRelativeTime(skill.updated_at) || null,
    skill.editable ? null : t('skillsPage.readOnly'),
    skillReachesMissions(skill.source) ? null : t('skillMission.unavailable'),
  ].filter((note): note is string => Boolean(note));
}

/** `attachments` absent or `null`: who holds what is not known, the cards say nothing of it. */
export function skillEntries(skills: readonly Skill[], attachments: Attachments | null = null): SkillEntry[] {
  return dedupeSkills([...skills]).map((skill) => {
    const origin = skillOrigin(skill);
    // A masked entry has its own address: the id alone names the one masking it.
    const href = skill.shadowed ? skillHref(skill.id, skill.source, skill.format) : skillHref(skill.id);
    // Attachments name a Timon skill: those of another source are never loaded through them.
    const holders = attachments && skill.source === 'timon' && !skill.shadowed
      ? holdersOf(attachments.agents, attachments.bySkill.get(skill.id) ?? [])
      : [];
    return {
      item: {
        kind: 'skill',
        id: skill.id,
        name: skill.title || skill.id,
        description: skill.description || null,
        author: skillAuthor(skill),
        ...(skill.provided_by ? providedBy(skill.provided_by) : {}),
        state: 'ready',
        note: null,
        usedBy: holders.map((agent) => ({ id: agent.name, name: agent.label })),
      },
      href,
      origin,
      skill,
      notes: skillNotes(skill),
    };
  });
}

export async function loadSkills(signal: AbortSignal): Promise<SourceRead<SkillEntry>> {
  let partial = false;
  const [response, attachments] = await Promise.all([
    fetch('/api/ui/skills', { cache: 'no-store', signal }),
    // Who holds what is an addition: its failure leaves the list whole.
    loadAttachments(signal).catch(() => { partial = true; return null; }),
  ]);
  if (!response.ok) throw new Error(`GET /api/ui/skills → ${response.status}`);
  const data = await response.json() as { skills?: Skill[] };
  return { items: skillEntries(data.skills ?? [], attachments), partial };
}

export function skillFields(entry: SkillEntry): SearchFields {
  const { item } = entry;
  return {
    name: [item.name, item.id],
    description: item.description ? [item.description] : [],
    keyword: [],
    category: [originLabel(entry.origin)],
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
