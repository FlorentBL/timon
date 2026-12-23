/** Deletes a skill, after saying which agents lose it. */
import { toast } from 'sonner';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { t } from '@/lib/i18n';
import { holdersOf } from '@/lib/skill-holders';
import { notifySkillsChanged } from '@/lib/skill-island-content';
import type { Skill } from '@/lib/skill-sources';
import { loadAttachments } from './use-skill-access';

/** What the confirmation says of the agents; only a Timon skill is held through attachments. */
async function losers(skill: Pick<Skill, 'id' | 'source'>): Promise<string | undefined> {
  if (skill.source !== 'timon') return undefined;
  const attachments = await loadAttachments().catch(() => null);
  if (!attachments) return t('skillIsland.deleteHoldersUnknown');
  const holders = holdersOf(attachments.agents, attachments.bySkill.get(skill.id) ?? []);
  if (holders.length === 0) return t('skillIsland.deleteNoHolder');
  return t('skillIsland.deleteHolders', { count: holders.length, agents: holders.map((agent) => agent.label).join(', ') });
}

/** `true` once the skill is gone; a refusal or a cancel leaves it. */
export async function deleteSkill(skill: Pick<Skill, 'id' | 'path' | 'source'>): Promise<boolean> {
  const confirmed = await confirmAction({
    title: t('skillIsland.deleteConfirm', { id: skill.id, path: skill.path }),
    description: await losers(skill),
    confirmLabel: t('confirmDialog.delete'),
    destructive: true,
  });
  if (!confirmed) return false;
  try {
    const response = await fetch(`/api/ui/skills/${encodeURIComponent(skill.id)}?path=${encodeURIComponent(skill.path)}`, { method: 'DELETE' });
    if (!response.ok) {
      toast.error(t(response.status === 403 ? 'skillForm.forbidden' : 'skillIsland.deleteFailed'));
      return false;
    }
  } catch {
    toast.error(t('skillForm.network'));
    return false;
  }
  toast.success(t('skillIsland.deleted', { id: skill.id }));
  notifySkillsChanged();
  return true;
}
