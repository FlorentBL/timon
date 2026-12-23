'use client';

/** The navigation of the Skills space: Discover, where skills come from, then creating or importing one. */
import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { Blocks, Compass, Download, Package, Plus, UserRound, type LucideIcon } from 'lucide-react';
import { t } from '@/lib/i18n';
import {
  SKILL_ORIGINS, SKILLS_HOME, SKILLS_IMPORT, skillsLocation, skillsOriginHref, type SkillOrigin,
} from '@/lib/plugins-routes';
import { SidebarLink } from '../sidebar-link';
import { useAreaSources } from '../sources';
import { SpaceNav } from '../space-nav';
import { originLabel } from './source';

const ORIGIN_ICONS: Record<SkillOrigin, LucideIcon> = {
  you: UserRound,
  shipped: Package,
  plugin: Blocks,
  imported: Download,
};

export function SkillsNav(): ReactElement {
  const location = skillsLocation(usePathname());
  const { items, status } = useAreaSources().skills;
  // A skill's page lights the origin it is filed under.
  const origin = location.view === 'origin' ? location.origin
    : location.view === 'item' ? items.find((entry) => entry.item.id === location.id)?.origin ?? null
    : null;

  return (
    <SpaceNav
      views={(
        <SidebarLink href={SKILLS_HOME} current={location.view === 'home'} icon={<Compass className="h-4 w-4" aria-hidden />}>
          {t('pluginsArea.sidebar.discover')}
        </SidebarLink>
      )}
      sectionLabel={t('pluginsArea.skills.originLabel')}
      sections={SKILL_ORIGINS.map((id) => {
        const Icon = ORIGIN_ICONS[id];
        const count = items.filter((entry) => entry.origin === id).length;
        return (
          <SidebarLink
            key={id}
            href={skillsOriginHref(id)}
            current={origin === id}
            icon={<Icon className="h-4 w-4" aria-hidden />}
            count={status === 'ready' && count > 0 ? count : null}
          >
            {originLabel(id)}
          </SidebarLink>
        );
      })}
      footer={(
        <>
          <SidebarLink href={`${SKILLS_HOME}?new=1`} current={false} icon={<Plus className="h-4 w-4" aria-hidden />}>
            {t('pluginsArea.skills.create')}
          </SidebarLink>
          <SidebarLink href={SKILLS_IMPORT} current={location.view === 'import'} icon={<Download className="h-4 w-4" aria-hidden />}>
            {t('pluginsArea.skills.import')}
          </SidebarLink>
        </>
      )}
    />
  );
}
