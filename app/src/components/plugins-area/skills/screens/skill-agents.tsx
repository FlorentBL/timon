'use client';

/** The Agents tab of a skill's page: a switch per agent, written as it is flipped. */
import { useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { deleteAttachment, postAttachment } from '@/components/skills/attachment-requests';
import { AccessNotice, HolderList } from '@/components/skills/holder-list';
import { lockedText, SkillRecipients } from '@/components/skills/skill-recipients';
import type { SkillAccess } from '@/components/skills/use-skill-access';
import { Switch } from '@/components/ui/switch';
import { t } from '@/lib/i18n';
import { holdingWrite, type Holding } from '@/lib/skill-holders';

export function SkillAgents({ skill, name, access, toolsOfSkill }: {
  skill: { id: string; tools: readonly string[] };
  name: string;
  access: SkillAccess;
  toolsOfSkill: ReadonlyMap<string, readonly string[]>;
}): ReactElement {
  const [busy, setBusy] = useState<string | null>(null);
  const writable = access.grants.manage === true;
  const locked = lockedText({ manage: access.grants.manage, privileged: null });

  async function flip(holding: Holding, wanted: boolean) {
    const write = holdingWrite(skill.id, holding, wanted);
    if (!write) return;
    setBusy(holding.agent.name);
    const failure = write.type === 'attach' ? await postAttachment(write.body) : await deleteAttachment(write.row);
    await access.reload();
    setBusy(null);
    if (failure) toast.error(`${holding.agent.label} — ${failure}`);
    else toast.success(t('pluginsArea.skills.saved'));
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-skill-agents>
      {locked && <p className="m-0 text-[13px] text-warning">{locked}</p>}
      <div className="min-w-0 rounded-[20px] bg-card p-2">
        <AccessNotice access={access} />
        {access.status === 'ready' && (
          <HolderList
            skill={skill}
            access={access}
            toolsOfSkill={toolsOfSkill}
            checked={(holding) => holding.held}
            control={(holding, id) => (
              <Switch
                id={id}
                checked={holding.held}
                disabled={!writable || busy !== null}
                onCheckedChange={(wanted) => void flip(holding, wanted)}
                aria-label={t('pluginsArea.skills.giveTo', { name, agent: holding.agent.label })}
              />
            )}
          />
        )}
      </div>
      {access.status === 'ready' && <div className="-mx-3 min-w-0"><SkillRecipients skill={skill.id} /></div>}
    </div>
  );
}
