'use client';

/**
 * The agents a skill can be given to, one line each: how it reaches them
 * today, and the tools it would add to those that lack them. The control of a
 * line (a box to tick, a switch) is the caller's.
 *
 * `HolderList` is the host of `skills.holders`: it paints the slot's occupant,
 * the product's while no plugin took it.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { glyphOf } from '@/components/agent-avatar';
import { Input } from '@/components/ui/input';
import { t } from '@/lib/i18n';
import { SlotSingle, useSlotEntries } from '@/lib/plugin-host/render';
import { SKILLS_HOLDERS_SLOT } from '@/lib/plugin-host/slots';
import type { SkillAttachment } from '@/lib/skill-attachments';
import { holdingOf, toolsAdded, type Holding } from '@/lib/skill-holders';
import { SkillHoldersProvider, useSkillHolders, type SkillHolder, type SkillHoldersValue } from './slots-context';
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
  const claimed = useSlotEntries(SKILLS_HOLDERS_SLOT).length > 0;
  const rows = access.bySkill.get(skill.id) ?? [];
  const value: SkillHoldersValue = {
    skill: skill.id,
    agents: access.agents.map((agent): SkillHolder => {
      const holding = holdingOf(agent, rows);
      const controlId = `skill-holder-${agent.name}`;
      // `null`: the agent's tools cannot be read, so nothing is said of them.
      const tools = holding.held ? [] : toolsAdded(agent, skill, access.bySkill, toolsOfSkill) ?? [];
      const ticked = !holding.held && checked(holding);
      return {
        name: agent.name,
        label: agent.label,
        role: agent.role,
        project: agent.project,
        held: holding.held,
        note: reach(holding),
        adds: ticked ? tools : [],
        lacks: ticked ? [] : tools,
        control: control(holding, controlId),
        controlId,
      };
    }),
  };
  return (
    <SkillHoldersProvider value={value}>
      {claimed ? <SlotSingle name={SKILLS_HOLDERS_SLOT} /> : <ProductHolderList />}
    </SkillHoldersProvider>
  );
}

/** The product's list: the default occupant of `skills.holders`. */
export function ProductHolderList(): ReactElement | null {
  const holders = useSkillHolders();
  const [filter, setFilter] = useState('');
  if (!holders) return null;
  const { agents } = holders;
  const needle = filter.trim().toLowerCase();
  const matching = (agent: SkillHolder): boolean =>
    !needle || [agent.label, agent.name, agent.role, agent.project].some((word) => word?.toLowerCase().includes(needle));

  if (agents.length === 0) return <p className="m-0 text-[13px] text-muted-foreground">{t('pluginsArea.skills.noAgent')}</p>;
  return (
    <>
      {agents.length > FILTER_FROM && (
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
        {agents.filter(matching).map((agent) => {
          const detail = [agent.role, agent.project].filter(Boolean).join(' · ');
          return (
            <li key={agent.name} data-holder={agent.name} className="flex items-center gap-3 rounded-[13px] px-3 py-2 hover:bg-muted">
              <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-[12px] font-semibold">
                {glyphOf(agent.label)}
              </span>
              <label htmlFor={agent.controlId} className="min-w-0 flex-1 cursor-pointer">
                <span className="block truncate text-sm font-medium">{agent.label}</span>
                {(detail || agent.note) && (
                  <span className="block truncate text-[12.5px] text-muted-foreground">{[detail, agent.note].filter(Boolean).join(' — ')}</span>
                )}
                {agent.adds.length > 0 && (
                  <span className="block break-words text-[12.5px] text-warning" data-tools-added>
                    {t('pluginsArea.skills.toolsAdded', { tools: agent.adds.join(', ') })}
                  </span>
                )}
                {agent.lacks.length > 0 && (
                  <span className="block break-words text-[12.5px] text-muted-foreground" data-tools-lacking>
                    {t('pluginsArea.skills.toolsLacking', { tools: agent.lacks.join(', ') })}
                  </span>
                )}
              </label>
              {agent.control}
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
