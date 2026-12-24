'use client';

/** The navigation of the Skills space: Discover, where skills come from, then creating or importing one. */
import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { Blocks, Compass, Download, Package, Plus, UserRound, type LucideIcon } from 'lucide-react';
import { t } from '@/lib/i18n';
import {
  SKILL_ORIGINS, SKILLS_HOME, SKILLS_IMPORT, skillsLocation, skillsOriginHref, type SkillOrigin,
} from '@/lib/plugins-routes';
import { useAreaSources } from '../sources';
import { SpaceNav, type SpaceModel } from '../space-nav';
import { originLabel } from './source';

const ORIGIN_ICONS: Record<SkillOrigin, LucideIcon> = {
  you: UserRound,
  shipped: Package,
  plugin: Blocks,
};

/** The column's navigation of this world. */
export function SkillsNav(): ReactElement {
  return <SpaceNav model={useSkillsNav()} />;
}

export function useSkillsNav(): SpaceModel {
  const location = skillsLocation(usePathname());
  const { items, status } = useAreaSources().skills;
  // A skill's page lights the origin it is filed under.
  const origin = location.view === 'origin' ? location.origin
    : location.view === 'item' ? items.find((entry) => entry.item.id === location.id)?.origin ?? null
    : null;

  return {
    views: [
      { id: 'discover', href: SKILLS_HOME, current: location.view === 'home', icon: Compass, label: t('pluginsArea.sidebar.discover') },
    ],
    sectionLabel: t('pluginsArea.skills.originLabel'),
    sections: SKILL_ORIGINS.map((id) => ({
      id,
      href: skillsOriginHref(id),
      current: origin === id,
      icon: ORIGIN_ICONS[id],
      label: originLabel(id),
      count: status === 'ready' ? items.filter((entry) => entry.origin === id).length : null,
    })),
    gestures: [
      {
        id: 'create-skill',
        href: `${SKILLS_HOME}?new=1`,
        current: false,
        icon: Plus,
        label: t('pluginsArea.skills.create'),
        sheet: { icon: Plus, title: t('pluginsArea.mobile.skill.title'), text: t('pluginsArea.mobile.skill.text'), rank: 1 },
      },
      {
        id: 'import-skills',
        href: SKILLS_IMPORT,
        current: location.view === 'import',
        icon: Download,
        label: t('pluginsArea.skills.import'),
        sheet: { icon: Download, title: t('pluginsArea.mobile.import.title'), text: t('pluginsArea.mobile.import.text'), rank: 2 },
      },
    ],
  };
}
