'use client';

/**
 * "Who can use it?": the agents ticked have the skill, saved together. The
 * wider attachments (every agent, a project, a role) and their modes stay in
 * `SkillRecipients`, under the list.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import { holdingOf, holdingWrite, type Holding } from '@/lib/skill-holders';
import { deleteAttachment, postAttachment } from './attachment-requests';
import { AccessNotice, HolderList } from './holder-list';
import { lockedText, SkillRecipients } from './skill-recipients';
import { useSkillAccess } from './use-skill-access';

export function GiveSkillDialog({ skill, name, author, tile, toolsOfSkill, onClose }: {
  skill: { id: string; tools: readonly string[] };
  name: string;
  author: string | null;
  tile: ReactNode;
  toolsOfSkill: ReadonlyMap<string, readonly string[]>;
  onClose: () => void;
}): ReactElement {
  const access = useSkillAccess(true);
  /** The boxes touched since the dialog opened or the last save. */
  const [pending, setPending] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState<string[]>([]);
  // Only the agent scope is written here: `agents:manage` is what it takes.
  const writable = access.grants.manage === true;
  const locked = lockedText({ manage: access.grants.manage, privileged: null });
  const checked = (holding: Holding): boolean => pending.get(holding.agent.name) ?? holding.held;

  async function save() {
    setBusy(true);
    setFailures([]);
    const rows = access.bySkill.get(skill.id) ?? [];
    const failed: string[] = [];
    const kept = new Map(pending);
    for (const agent of access.agents) {
      const wanted = pending.get(agent.name);
      if (wanted === undefined) continue;
      const write = holdingWrite(skill.id, holdingOf(agent, rows), wanted);
      const failure = !write ? null : write.type === 'attach' ? await postAttachment(write.body) : await deleteAttachment(write.row);
      if (failure) failed.push(`${agent.label} — ${failure}`);
      else kept.delete(agent.name);
    }
    await access.reload();
    setBusy(false);
    setPending(kept);
    setFailures(failed);
    if (failed.length === 0) {
      toast.success(t('pluginsArea.skills.saved'));
      onClose();
    }
  }

  const changes = access.agents.some((agent) => {
    const wanted = pending.get(agent.name);
    return wanted !== undefined && wanted !== holdingOf(agent, access.bySkill.get(skill.id) ?? []).held;
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-24px)] max-w-[520px] grid-cols-[minmax(0,1fr)] overflow-y-auto">
        <DialogHeader>
          <div className="flex min-w-0 items-center gap-3 pr-6 text-left">
            {tile}
            <div className="min-w-0">
              <DialogTitle className="truncate">{name}</DialogTitle>
              {author && <p className="m-0 truncate text-[13px] text-muted-foreground">{author}</p>}
            </div>
          </div>
          <DialogDescription className="pt-2 text-left text-sm font-medium text-foreground">
            {t('pluginsArea.skills.whoCanUse')}
          </DialogDescription>
        </DialogHeader>
        {skill.tools.length > 0 && (
          <p className="m-0 break-words rounded-lg bg-muted px-3 py-2 text-[13px]" data-skill-tools>
            {t('pluginsArea.skills.toolsAsked', { tools: skill.tools.join(', ') })}
          </p>
        )}
        {locked && <p className="m-0 text-[13px] text-warning">{locked}</p>}
        <div className="min-w-0">
          <AccessNotice access={access} />
          {access.status === 'ready' && (
            <HolderList
              skill={skill}
              access={access}
              toolsOfSkill={toolsOfSkill}
              checked={checked}
              control={(holding, id) => (
                <input
                  id={id}
                  type="checkbox"
                  className="size-[17px] shrink-0 accent-primary"
                  checked={checked(holding)}
                  disabled={!writable || busy}
                  onChange={(event) => setPending((current) => new Map(current).set(holding.agent.name, event.target.checked))}
                />
              )}
            />
          )}
        </div>
        {failures.length > 0 && (
          <div role="alert" className="text-sm text-destructive">
            {failures.map((failure) => <p key={failure} className="m-0 break-words">{failure}</p>)}
          </div>
        )}
        {access.status === 'ready' && <div className="-mx-3 min-w-0"><SkillRecipients skill={skill.id} /></div>}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>{t('pluginsArea.skills.cancel')}</Button>
          <Button type="button" disabled={busy || !changes} onClick={() => void save()}>
            {busy ? t('skillAttach.adding') : t('pluginsArea.skills.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
