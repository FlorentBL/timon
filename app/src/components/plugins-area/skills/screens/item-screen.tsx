'use client';

/**
 * The page of one skill: what the agent reads, who has it and the tools it
 * asks for. `?source=&format=` name the entry when several share the id.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { AppWindow, Copy, Pencil, ScrollText, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { deleteSkill } from '@/components/skills/delete-skill';
import { useIsOperator, useSkillAccess } from '@/components/skills/use-skill-access';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/lib/brand';
import { copyToClipboard } from '@/lib/clipboard';
import { formatRelativeTime } from '@/lib/intl';
import { t } from '@/lib/i18n';
import { SKILLS_HOME, skillsLocation } from '@/lib/plugins-routes';
import { holdersOf } from '@/lib/skill-holders';
import { openSkillIsland } from '@/lib/skill-island-content';
import { canEditSkill, type Skill } from '@/lib/skill-sources';
import { SourceNotice } from '../../also-in';
import { useAreaNav } from '../../area-nav';
import { PluginCover } from '../../cover';
import { ItemDetails } from '../../items/details';
import { itemLook } from '../../icon-look';
import { ORIGIN_HUES, openSkill, skillTile } from '../../items/entry-rows';
import { ItemPage, ItemTile } from '../../items/pieces';
import { PluginEmptyState } from '../../pieces';
import { Loading, Screen } from '../../screen-parts';
import { useAreaSources } from '../../sources';
import { attachable, useSkillGestures } from '../gestures';
import { originLabel, type SkillEntry } from '../source';
import { SkillAgents } from './skill-agents';
import { SkillContent } from './skill-content';

export function SkillItemScreen(): ReactElement {
  const location = skillsLocation(usePathname());
  const params = useSearchParams();
  const id = location.view === 'item' ? location.id : '';
  const wantedSource = params.get('source');
  const wantedFormat = params.get('format');
  const source = useAreaSources().skills;
  const entry = source.items.find((candidate) => candidate.skill.id === id && (wantedSource
    ? candidate.skill.source === wantedSource && (!wantedFormat || candidate.skill.format === wantedFormat)
    : !candidate.skill.shadowed));

  if (!entry) {
    const reading = source.status === 'idle' || source.status === 'loading';
    return (
      <Screen testId="skills-item" reading>
        <SourceNotice space="skills" standing={source} />
        {reading && <Loading />}
        {source.status === 'ready' && <PluginEmptyState title={t('pluginsArea.items.noSkill')} />}
      </Screen>
    );
  }
  // Keyed: the tab and the agents read for one skill are not the next one's.
  return <SkillSheet key={entry.href} entry={entry} />;
}

/** A named action of the page, drawn as its icon. */
function IconAction({ label, onClick, disabled, danger = false, children }: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
  children: ReactNode;
}): ReactElement {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={danger ? 'text-destructive hover:bg-destructive/10 hover:text-destructive' : 'hover:bg-card'}
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      title={label}
    >
      {children}
    </Button>
  );
}

/** Why the skill cannot be given as it stands. */
function standingNote(skill: Skill): string | null {
  const brand = { brand: BRAND.displayName };
  if (skill.shadowed) return t('pluginsArea.skills.maskedHint');
  if (skill.source === 'project') return t('skillsPage.sectionProjectHint');
  if (skill.source !== 'timon') return t('skillMission.unavailableHint', brand);
  return null;
}

function SkillSheet({ entry }: { entry: SkillEntry }): ReactElement {
  const router = useRouter();
  const { back } = useAreaNav();
  const { items } = useAreaSources().skills;
  const operator = useIsOperator();
  const gestures = useSkillGestures();
  const { skill, item } = entry;
  const canGive = attachable(entry);
  const access = useSkillAccess(canGive);
  const [tab, setTab] = useState('overview');
  const [deleting, setDeleting] = useState(false);
  const editable = canEditSkill(skill, operator);
  const tools = skill.allowed_tools ?? [];
  const note = standingNote(skill);
  const toolsOfSkill = new Map(items.filter(attachable).map((other) => [other.skill.id, other.skill.allowed_tools ?? []] as const));
  // Read afresh here: a switch flipped must show at once, before the list is read again.
  const usedBy = access.status === 'ready'
    ? holdersOf(access.agents, access.bySkill.get(skill.id) ?? []).map((agent) => ({ id: agent.name, name: agent.label }))
    : item.usedBy;

  async function remove() {
    setDeleting(true);
    try {
      if (await deleteSkill(skill)) router.replace(SKILLS_HOME);
    } finally {
      setDeleting(false);
    }
  }

  async function copyPath() {
    if (await copyToClipboard(skill.path)) toast.success(t('skillIsland.pathCopied'));
    else toast.error(t('skillIsland.copyFailed'));
  }

  const origin = skill.shadowed ? { source: skill.source, format: skill.format } : undefined;
  const action = (
    <div className="flex flex-wrap items-center gap-1.5">
      {gestures.action(entry, 'default')}
      {editable && (
        <IconAction label={t('pluginsArea.skills.edit')} onClick={() => openSkillIsland(skill.id, 'edit', origin)}>
          <Pencil aria-hidden />
        </IconAction>
      )}
      <IconAction label={t('pluginsArea.skills.openWindow')} onClick={() => openSkill(entry)}>
        <AppWindow aria-hidden />
      </IconAction>
      {editable && (
        <IconAction label={t('skillIsland.delete')} danger disabled={deleting} onClick={() => void remove()}>
          <Trash2 aria-hidden />
        </IconAction>
      )}
    </div>
  );

  const overview = (
    <div className="flex min-w-0 flex-col gap-3">
      {note && <p className="m-0 break-words rounded-lg bg-muted px-3.5 py-2.5 text-[13px]" data-skill-standing>{note}</p>}
      {tools.length > 0 && (
        <section className="min-w-0 rounded-[20px] bg-card p-5" data-skill-tools>
          <h2 className="m-0 text-[16px] font-semibold">{t('pluginsArea.skills.toolsTitle')}</h2>
          <p className="m-0 mt-1 text-[13px] text-muted-foreground">{t('pluginsArea.skills.toolsText')}</p>
          <ul className="m-0 mt-3 flex list-none flex-wrap gap-1.5 p-0">
            {tools.map((tool) => <li key={tool} className="max-w-full break-all rounded-[9px] bg-muted px-2.5 py-1 text-[13px]">{tool}</li>)}
          </ul>
        </section>
      )}
      <SkillContent skill={skill} />
    </div>
  );

  const fact = (label: string, value: ReactNode) => ({ label: t(label), value });
  return (
    <Screen testId="skills-item" reading>
      <ItemPage
        value={{
          item: { ...item, usedBy },
          cover: (
            <PluginCover
              source={{ kind: 'skill', id: skill.id, name: item.name, imageUrl: null, look: itemLook(null, ORIGIN_HUES[entry.origin]), mark: <ScrollText className="size-full" strokeWidth={1.1} /> }}
            />
          ),
          tile: <ItemTile value={skillTile(entry, 'lg')} />,
          back: { label: t('nav.skills'), run: back },
          action,
          tabs: canGive ? [
            { id: 'overview', label: t('pluginsArea.skills.overview'), count: null },
            { id: 'agents', label: t('pluginsArea.skills.agents'), count: access.status === 'ready' ? usedBy.length : null },
          ] : [],
          tab,
          selectTab: setTab,
          body: tab === 'agents' && canGive
            ? <SkillAgents skill={{ id: skill.id, tools }} name={item.name} access={access} toolsOfSkill={toolsOfSkill} />
            : overview,
          aside: (
            <ItemDetails
              facts={[
                fact('pluginsArea.items.type', t(skill.format === 'claude-cmd' ? 'pluginsArea.skills.commandType' : 'pluginsArea.items.skill')),
                fact('pluginsArea.items.origin', originLabel(entry.origin)),
                fact('pluginsArea.items.identifier', `/${skill.id}`),
                fact('pluginsArea.skills.updated', formatRelativeTime(skill.updated_at)),
                fact('pluginsArea.skills.access', t(editable ? 'pluginsArea.skills.editable' : 'skillsPage.readOnly')),
                fact('pluginsArea.skills.file', (
                  <span className="flex min-w-0 items-center justify-between gap-1">
                    <span className="min-w-0 break-all">{skill.path}</span>
                    <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" onClick={() => void copyPath()} aria-label={t('skillIsland.copyPath')} title={t('skillIsland.copyPath')}>
                      <Copy aria-hidden />
                    </Button>
                  </span>
                )),
              ]}
            />
          ),
        }}
      />
      {gestures.dialogs}
    </Screen>
  );
}
