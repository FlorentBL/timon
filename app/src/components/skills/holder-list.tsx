'use client';

/**
 * The agents a skill can be given to, one line each: how it reaches them
 * today, and the tools it would add to those that lack them. The control of a
 * line (a box to tick, a switch) is the caller's.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { glyphOf } from '@/components/agent-avatar';
import { Input } from '@/components/ui/input';
import { t } from '@/lib/i18n';
import type { SkillAttachment } from '@/lib/skill-attachments';
import { holdingOf, toolsAdded, type HolderAgent, type Holding } from '@/lib/skill-holders';
import type { SkillAccess } from './use-skill-access';

/** Past this, a filter field stands above the agents. */
const FILTER_FROM = 8;

/** Why the agent has the skill, or not, when its own box does not say it. */
function reach(holding: Holding): string | null {
  const { own, inherited, held } = holding;
  if (own?.exclude) return t('pluginsArea.skills.via.excluded');
  if (!held || (own && !own.exclude)) return null;
  const scope: SkillAttachment['scope'] | undefined = inherited?.scope;
  return scope && scope !== 'agent' ? t(`pluginsArea.skills.via.${scope}`) : null;
}

export function HolderList({ skill, access, toolsOfSkill, checked, control }: {
  skill: { id: string; tools: readonly string[] };
  access: SkillAccess;
  /** The `allowed-tools` of every Timon skill, by id. */
  toolsOfSkill: ReadonlyMap<string, readonly string[]>;
  checked: (holding: Holding) => boolean;
  /** The line's control; `id` ties the agent's name to it. */
  control: (holding: Holding, id: string) => ReactNode;
}): ReactElement {
  const [filter, setFilter] = useState('');
  const needle = filter.trim().toLowerCase();
  const matching = (agent: HolderAgent): boolean =>
    !needle || [agent.label, agent.name, agent.role, agent.project].some((word) => word?.toLowerCase().includes(needle));
  const holdings = access.agents.filter(matching).map((agent) => holdingOf(agent, access.bySkill.get(skill.id) ?? []));

  if (access.agents.length === 0) return <p className="m-0 text-[13px] text-muted-foreground">{t('pluginsArea.skills.noAgent')}</p>;
  return (
    <>
      {access.agents.length > FILTER_FROM && (
        <Input
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={t('pluginsArea.skills.filterAgents')}
          aria-label={t('pluginsArea.skills.filterAgents')}
          className="mb-2"
        />
      )}
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {holdings.map((holding) => {
          const { agent } = holding;
          const id = `skill-holder-${agent.name}`;
          const added = !holding.held && checked(holding) ? toolsAdded(agent, skill, access.bySkill, toolsOfSkill) : [];
          const lacking = !holding.held && !checked(holding) ? toolsAdded(agent, skill, access.bySkill, toolsOfSkill) : [];
          const detail = [agent.role, agent.project].filter(Boolean).join(' · ');
          const why = reach(holding);
          return (
            <li key={agent.name} data-holder={agent.name} className="flex items-center gap-3 rounded-[13px] px-3 py-2 hover:bg-muted">
              <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-[12px] font-semibold">
                {glyphOf(agent.label)}
              </span>
              <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
                <span className="block truncate text-sm font-medium">{agent.label}</span>
                {(detail || why) && (
                  <span className="block truncate text-[12.5px] text-muted-foreground">{[detail, why].filter(Boolean).join(' — ')}</span>
                )}
                {added && added.length > 0 && (
                  <span className="block break-words text-[12.5px] text-warning" data-tools-added>
                    {t('pluginsArea.skills.toolsAdded', { tools: added.join(', ') })}
                  </span>
                )}
                {lacking && lacking.length > 0 && (
                  <span className="block break-words text-[12.5px] text-muted-foreground" data-tools-lacking>
                    {t('pluginsArea.skills.toolsLacking', { tools: lacking.join(', ') })}
                  </span>
                )}
              </label>
              {control(holding, id)}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** What stands instead of the list while the agents cannot be shown. */
export function AccessNotice({ access }: { access: SkillAccess }): ReactElement | null {
  if (access.status === 'ready') return null;
  const key = access.status === 'loading' ? 'skillAttach.loading'
    : access.status === 'forbidden' ? 'pluginsArea.skills.holdersForbidden'
      : 'skillAttach.loadFailed';
  return <p className="m-0 text-[13px] text-muted-foreground" role={access.status === 'loading' ? 'status' : 'alert'}>{t(key)}</p>;
}
