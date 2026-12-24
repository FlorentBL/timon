/**
 * Which agents hold a skill, as a mission would resolve it, and what giving or
 * removing it writes. Read from the attachments of every scope and the agent
 * list; the daemon stays the judge of every write.
 */
import { agentLabel } from './agent-display-name-rule';
import { compareText } from './intl';
import { attachBody, type AttachBody, type SkillAttachment } from './skill-attachments';

export type HolderAgent = {
  name: string;
  /** The name people read. */
  label: string;
  project: string | null;
  role: string | null;
  /** The tools its configuration pre-authorises; `null` when this account cannot read them. */
  allowedTools: string[] | null;
};

export type Holding = {
  agent: HolderAgent;
  /** A mission of this agent is given the skill. */
  held: boolean;
  /** The agent's own attachment: an import, a catalogue line or an exclusion. */
  own: SkillAttachment | null;
  /** The widest-scope attachment that decides without the agent's own. */
  inherited: SkillAttachment | null;
};

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** The answer of `GET /api/agents`: the lasting agents, in reading order. */
export function readHolderAgents(body: unknown): HolderAgent[] {
  const list = (body as { agents?: unknown } | null)?.agents;
  if (!Array.isArray(list)) return [];
  const agents: HolderAgent[] = [];
  for (const raw of list as Record<string, unknown>[]) {
    const name = text(raw?.name);
    if (!name || raw.ephemeral === true) continue;
    agents.push({
      name,
      label: agentLabel({ name, display_name: text(raw.display_name) }),
      project: text(raw.project),
      role: text(raw.role),
      allowedTools: Array.isArray(raw.allowed_tools) ? raw.allowed_tools.filter((tool): tool is string => typeof tool === 'string') : null,
    });
  }
  return agents.sort((a, b) => compareText(a.label, b.label));
}

/** The attachments of each skill, so that a long list is not read once per skill. */
export function attachmentsBySkill(attachments: readonly SkillAttachment[]): Map<string, SkillAttachment[]> {
  const bySkill = new Map<string, SkillAttachment[]>();
  for (const attachment of attachments) {
    const rows = bySkill.get(attachment.skill);
    if (rows) rows.push(attachment);
    else bySkill.set(attachment.skill, [attachment]);
  }
  return bySkill;
}

/** The narrowest attachment decides, as `resolveAgentSkills` does: role over project over every agent. */
export function holdingOf(agent: HolderAgent, rows: readonly SkillAttachment[]): Holding {
  const at = (scope: SkillAttachment['scope'], target: string): SkillAttachment | null =>
    rows.find((row) => row.scope === scope && row.target === target) ?? null;
  const own = at('agent', agent.name);
  const inherited = (agent.role ? at('role', agent.role) : null)
    ?? (agent.project ? at('project', agent.project) : null)
    ?? at('global', '');
  const deciding = own ?? inherited;
  return { agent, held: deciding !== null && !deciding.exclude, own, inherited };
}

/** The agents that hold the skill `rows` attaches. */
export function holdersOf(agents: readonly HolderAgent[], rows: readonly SkillAttachment[]): HolderAgent[] {
  if (rows.length === 0) return [];
  return agents.filter((agent) => holdingOf(agent, rows).held);
}

export type HoldingWrite = { type: 'attach'; body: AttachBody } | { type: 'detach'; row: SkillAttachment };

/**
 * The one write that gives the skill to the agent, or takes it away: the
 * agent's own attachment is removed when what it inherits already says so,
 * written otherwise. `null` when nothing is to change.
 */
export function holdingWrite(skill: string, holding: Holding, wanted: boolean): HoldingWrite | null {
  if (holding.held === wanted) return null;
  const { own, inherited, agent } = holding;
  const inheritedHeld = inherited !== null && !inherited.exclude;
  if (own && inheritedHeld === wanted) return { type: 'detach', row: own };
  return { type: 'attach', body: attachBody(skill, 'agent', agent.name, wanted ? 'include' : 'exclude') };
}

/**
 * Whether `declared` already pre-authorises `requested`, the daemon's rule
 * (`toolCovered` in `privileged-overrides.ts`): the same tool, a bare base
 * over its specialisations, or a literal `*` prefix.
 */
export function toolCovered(requested: string, declared: readonly string[]): boolean {
  const want = requested.trim();
  if (!want) return true;
  const base = want.split('(')[0]!.trim();
  return declared.some((raw) => {
    const have = raw.trim();
    if (have === want) return true;
    if (!have.includes('(')) return have === base;
    return have.endsWith('*)') && want.startsWith(have.slice(0, -2));
  });
}

/**
 * The tools this skill would add to an agent that does not hold it: what it
 * asks for, minus what the agent's configuration and its other skills already
 * pre-authorise. `null` when the agent's tools cannot be read.
 */
export function toolsAdded(
  agent: HolderAgent,
  skill: { id: string; tools: readonly string[] },
  bySkill: ReadonlyMap<string, SkillAttachment[]>,
  toolsOfSkill: ReadonlyMap<string, readonly string[]>,
): string[] | null {
  if (skill.tools.length === 0) return [];
  if (agent.allowedTools === null) return null;
  const granted = [...agent.allowedTools];
  for (const [id, tools] of toolsOfSkill) {
    if (id !== skill.id && tools.length > 0 && holdingOf(agent, bySkill.get(id) ?? []).held) granted.push(...tools);
  }
  return skill.tools.filter((tool) => !toolCovered(tool, granted));
}
