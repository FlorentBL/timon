import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { SHIPPED_SKILL_IDS } from '@/lib/shipped-skills';

/** What `/api/skills` lists (`orchestrator/src/skill-registry.ts` `SkillEntry`). */
export type SkillSource = 'timon' | 'claude-user' | 'project' | 'plugin';
export type SkillFormat = 'timon' | 'claude-skill' | 'claude-cmd';

export type Skill = {
  id: string;
  title: string;
  description?: string;
  source: SkillSource;
  format: SkillFormat;
  scope: 'global' | 'project';
  path: string;
  editable: boolean;
  shadowed?: boolean;
  /** Id of the Timon plugin that created this Timon skill. */
  provided_by?: string;
  /** `allowed-tools` of the front matter: pre-authorised on the agents that hold it. */
  allowed_tools?: string[];
  size: number;
  updated_at: number;
};

export type SkillDetail = Skill & { content: string };

/**
 * Whether the app offers to edit or delete a skill. A plugin's skill is read
 * only, and a skill shipped with the product is too but for the operator
 * (`operator`: a superadmin session), whom the daemon alone lets write it.
 */
export function canEditSkill(skill: Pick<Skill, 'source' | 'id' | 'editable'>, operator: boolean): boolean {
  if (!skill.editable || skill.source === 'plugin') return false;
  return operator || !(skill.source === 'timon' && SHIPPED_SKILL_IDS.has(skill.id));
}

/** The body of a skill's file, without its front matter (`FRONTMATTER_RE` of the daemon). */
export function skillBody(content: string): string {
  return content.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '');
}

/** The colours of a source's badge, the same on the cards and in the island. */
export const SKILL_SOURCE_CLASS: Record<SkillSource, string> = {
  timon: 'bg-primary/15 text-primary border-primary/30',
  'claude-user': 'bg-sky-500/15 text-sky-500 border-sky-500/30',
  project: 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30',
  plugin: 'bg-amber-500/15 text-amber-500 border-amber-500/30',
};

export function skillSourceLabel(source: SkillSource): string {
  return source === 'timon' ? BRAND.displayName : t(`skillsPage.source.${source}`);
}

/** The React key of a skill row: one skill can appear under several paths (shadowed copies). */
export function skillRowKey(s: Pick<Skill, 'source' | 'id' | 'path'>): string {
  return `${s.source}:${s.id}:${s.path}`;
}

/** Drops entries listed twice by the same file, which would share one row key. */
export function dedupeSkills(skills: Skill[]): Skill[] {
  const seen = new Set<string>();
  return skills.filter((s) => {
    const key = skillRowKey(s);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
