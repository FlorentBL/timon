'use client';

/** Creating a skill from a screen of the space; `?new=1` (the sidebar's "Create a skill") opens the form. */
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { useSearchParams } from 'next/navigation';
import { NewSkillDialog } from '@/components/skills/new-skill-dialog';
import { notifySkillsChanged, openSkillIsland } from '@/lib/skill-island-content';
import { useAreaSources } from '../sources';

export function useNewSkill(): { create: () => void; dialog: ReactElement } {
  const asked = useSearchParams().get('new') === '1';
  const { items } = useAreaSources().skills;
  const [open, setOpen] = useState(false);
  const create = useCallback(() => setOpen(true), []);

  useEffect(() => {
    if (!asked) return;
    setOpen(true);
    // Asked once: a reload must not open the form again.
    const url = new URL(window.location.href);
    url.searchParams.delete('new');
    window.history.replaceState(null, '', url.toString());
  }, [asked]);

  const dialog = (
    <NewSkillDialog
      open={open}
      onOpenChange={setOpen}
      taken={(id) => items.some((entry) => entry.skill.source === 'timon' && entry.skill.id === id)}
      onCreated={(id) => {
        setOpen(false);
        notifySkillsChanged();
        openSkillIsland(id, 'edit');
      }}
    />
  );
  return { create, dialog };
}
