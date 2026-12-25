'use client';

/**
 * The one gesture of a skill, from its card, its row or its page: give it to
 * agents, or import it when missions cannot load it where it stands.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { GiveSkillDialog } from '@/components/skills/give-skill-dialog';
import { ImportSkillDialog } from '@/components/skills/skill-import';
import { Button } from '@/components/ui/button';
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { skillHref } from '@/lib/plugins-routes';
import { isImportableSource } from '@/lib/skill-import';
import { notifySkillsChanged } from '@/lib/skill-island-content';
import { skillTile } from '../items/entry-rows';
import { ItemTile } from '../items/pieces';
import { useAreaSources } from '../sources';
import type { SkillEntry } from './source';

/** Only a Timon skill that nothing masks can be given. */
export function attachable(entry: SkillEntry): boolean {
  return entry.skill.source === 'timon' && !entry.skill.shadowed;
}

export type SkillGestures = {
  /** The entry's button; `null` when there is nothing to do with it. */
  action: (entry: SkillEntry, size?: 'sm' | 'default') => ReactNode;
  /** To paint once beside the list. */
  dialogs: ReactElement;
};

export function useSkillGestures(): SkillGestures {
  const router = useRouter();
  const { items } = useAreaSources().skills;
  const [giving, setGiving] = useState<SkillEntry | null>(null);
  const [importing, setImporting] = useState<SkillEntry | null>(null);

  const action: SkillGestures['action'] = (entry, size = 'sm') => {
    const { name } = entry.item;
    if (attachable(entry)) {
      const held = entry.item.usedBy.length > 0;
      return (
        <Button
          type="button"
          size={size}
          variant={size === 'sm' ? 'secondary' : 'default'}
          onClick={() => setGiving(entry)}
          aria-label={t(held && size === 'sm' ? 'pluginsArea.skills.agentsNamed' : 'pluginsArea.skills.giveNamed', { name })}
          data-skill-give
        >
          {t(held && size === 'sm' ? 'pluginsArea.skills.agents' : 'pluginsArea.skills.give')}
        </Button>
      );
    }
    if (!isImportableSource(entry.skill.source)) return null;
    return (
      <Button
        type="button"
        size={size}
        variant={size === 'sm' ? 'secondary' : 'default'}
        onClick={() => setImporting(entry)}
        aria-label={t('pluginsArea.skills.importNamed', { name, brand: BRAND.displayName })}
        data-skill-import
      >
        <Download aria-hidden />
        {size === 'sm' ? t('pluginsArea.skills.import') : t('skillMission.import', { brand: BRAND.displayName })}
      </Button>
    );
  };

  const toolsOfSkill = new Map(items.filter(attachable).map((entry) => [entry.skill.id, entry.skill.allowed_tools ?? []] as const));
  const source = importing && isImportableSource(importing.skill.source) ? importing.skill.source : null;

  const dialogs = (
    <>
      {giving && (
        <GiveSkillDialog
          skill={{ id: giving.skill.id, tools: giving.skill.allowed_tools ?? [] }}
          name={giving.item.name}
          author={giving.item.author}
          tile={<ItemTile value={skillTile(giving, 'md')} />}
          toolsOfSkill={toolsOfSkill}
          onClose={() => setGiving(null)}
        />
      )}
      {importing && source && (
        <ImportSkillDialog
          open
          onOpenChange={(open) => { if (!open) setImporting(null); }}
          sourceId={importing.skill.id}
          source={source}
          onImported={(id) => {
            setImporting(null);
            toast.success(t('skillMission.imported', { id }));
            notifySkillsChanged();
            router.push(skillHref(id));
          }}
        />
      )}
    </>
  );

  return { action, dialogs };
}
