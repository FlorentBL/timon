'use client';

/**
 * The navigation of the area, the same everywhere: views, what a plugin or a
 * connector is for (where a skill comes from, on skills), then the modules, the
 * install of a file, a server to add and a skill to write or import.
 */
import type { ReactElement } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  Activity, AudioLines, Blocks, Briefcase, CodeXml, Compass, CreditCard, Database, Download, FolderGit2, Globe,
  MessageCircle, Package, PackageCheck, Palette, PenLine, Plug, Plus, ScrollText, Users, type LucideIcon,
} from 'lucide-react';
import { t } from '@/lib/i18n';
import { domainCounts, type BrowseDomain } from '@/lib/plugin-browse';
import {
  browseHref, browseState, CONNECTORS_CONNECTED, CONNECTORS_HOME, connectorsLocation, listHref, PLUGINS_HOME,
  PLUGINS_INSTALLED, pluginsLocation, SKILL_ORIGINS, SKILLS_HOME, SKILLS_IMPORT, skillsLocation, skillsOriginHref,
  spaceOfPath, type SkillOrigin,
} from '@/lib/plugins-routes';
import { usePluginsArea } from './area-data';
import { useBrowseEntries, useSpaceRights } from './browse';
import { useMayManageConnectors } from './connectors/access';
import { useInstallFile } from './install-entry';
import { useModulesGesture } from './modules-entry';
import { proEntry } from './pro-entry';
import { originLabel } from './skills/source';
import { useAreaSources } from './sources';
import { SpaceNav, type SpaceEntry, type SpaceGesture, type SpaceModel } from './space-nav';

const ORIGIN_ICONS: Record<SkillOrigin, LucideIcon> = {
  timon: Package,
  global: Globe,
  project: FolderGit2,
  plugin: Blocks,
};

const DOMAIN_ICONS: Record<BrowseDomain, LucideIcon> = {
  communication: MessageCircle,
  development: CodeXml,
  publishing: PenLine,
  agents: Users,
  voice: AudioLines,
  monitoring: Activity,
  productivity: Briefcase,
  data: Database,
  design: Palette,
  payments: CreditCard,
  other: Blocks,
};

/** The column's navigation. */
export function PluginsNav(): ReactElement {
  const install = useInstallFile();
  return (
    <>
      <SpaceNav model={usePluginsNav(install.gesture)} />
      {install.dialog}
    </>
  );
}

export function usePluginsNav(installFile: SpaceGesture | null): SpaceModel {
  const pathname = usePathname();
  const params = useSearchParams();
  const rights = useSpaceRights();
  const mayManage = useMayManageConnectors();
  const { installed, views, catalogOn } = usePluginsArea();
  const sources = useAreaSources();
  const connectors = sources.connectors.items;
  const skills = sources.skills;
  const entries = useBrowseEntries();

  const space = spaceOfPath(pathname);
  const plugins = pluginsLocation(pathname);
  const mcp = connectorsLocation(pathname);
  const skill = skillsLocation(pathname);
  const modules = useModulesGesture(space === 'plugins' && plugins.view === 'modules');
  const updates = rights.plugins ? views.filter((view) => view.update).length : 0;
  const waiting = rights.connectors ? connectors.filter((entry) => entry.item.state === 'attention').length : 0;
  const onDiscover = space === 'skills' ? skill.view === 'home'
    : space === 'connectors' ? mcp.view === 'home' : plugins.view === 'home';
  // With the module off, the area's home is the installed list.
  const onInstalled = space === 'connectors'
    ? mcp.view === 'connected'
    : space === 'plugins' && (plugins.view === 'installed' || (plugins.view === 'home' && installed !== null && !catalogOn));
  // An item's page lights the domain it sits in.
  const domain = space === 'connectors' && mcp.view === 'item'
    ? entries.find((entry) => entry.key === `connector:${mcp.id}`)?.domain ?? null
    : space === 'plugins' && plugins.view === 'plugin'
      ? entries.find((entry) => entry.key === `plugin:${plugins.id}`)?.domain ?? null
      : browseState(pathname, params).domain;
  const hrefOf = (id: BrowseDomain): string => (rights.plugins ? listHref(id) : browseHref({ type: 'mcp', domain: id, q: '' }));
  const home = rights.plugins ? PLUGINS_HOME : rights.connectors ? CONNECTORS_HOME : SKILLS_HOME;

  const spaceViews: SpaceEntry[] = [];
  if (!rights.plugins || catalogOn) {
    spaceViews.push({
      id: 'discover',
      href: home,
      current: onDiscover && !onInstalled,
      icon: Compass,
      label: t('pluginsArea.sidebar.discover'),
    });
  }
  if (rights.plugins || rights.connectors) {
    spaceViews.push({
      id: 'installed',
      href: rights.plugins ? PLUGINS_INSTALLED : CONNECTORS_CONNECTED,
      current: onInstalled,
      icon: PackageCheck,
      label: t(rights.plugins ? 'pluginsArea.sidebar.installed' : 'pluginsArea.connectors.connected'),
      count: updates + waiting || null,
      hot: true,
    });
  }
  if (rights.plugins) spaceViews.push(proEntry(space === 'plugins' && plugins.view === 'pro'));

  const gestures: SpaceGesture[] = [];
  if (rights.plugins) {
    gestures.push(modules);
    if (installFile) gestures.push(installFile);
  }
  if (rights.connectors && mayManage) {
    gestures.push({
      id: 'add-server',
      href: `${CONNECTORS_HOME}?new=1`,
      current: false,
      icon: Plus,
      label: t('pluginsArea.connectors.add'),
      sheet: { icon: Plug, title: t('pluginsArea.mobile.server.title'), text: t('pluginsArea.mobile.server.text'), rank: 1 },
    });
  }
  if (rights.skills) {
    gestures.push({
      id: 'create-skill',
      href: `${SKILLS_HOME}?new=1`,
      current: false,
      icon: ScrollText,
      label: t('pluginsArea.skills.create'),
      sheet: { icon: ScrollText, title: t('pluginsArea.mobile.skill.title'), text: t('pluginsArea.mobile.skill.text'), rank: 2 },
    }, {
      id: 'import-skills',
      href: SKILLS_IMPORT,
      current: space === 'skills' && skill.view === 'import',
      icon: Download,
      label: t('pluginsArea.skills.import'),
      sheet: { icon: Download, title: t('pluginsArea.mobile.import.title'), text: t('pluginsArea.mobile.import.text'), rank: 3 },
    });
  }

  // On skills the categories would have no effect: where they come from instead.
  if (space === 'skills') {
    // A skill's page lights the origin it is filed under.
    const origin = skill.view === 'origin' ? skill.origin
      : skill.view === 'item' ? skills.items.find((entry) => entry.item.id === skill.id)?.origin ?? null
        : null;
    return {
      views: spaceViews,
      sectionLabel: t('pluginsArea.skills.originLabel'),
      sections: SKILL_ORIGINS.map((id) => ({
        id,
        href: skillsOriginHref(id),
        current: origin === id,
        icon: ORIGIN_ICONS[id],
        label: originLabel(id),
        count: skills.status === 'ready' ? skills.items.filter((entry) => entry.origin === id).length : null,
      })),
      gestures,
    };
  }

  return {
    views: spaceViews,
    sectionLabel: t('pluginsArea.sidebar.categories'),
    sections: domainCounts(entries).map((entry) => ({
      id: entry.domain,
      href: hrefOf(entry.domain),
      current: domain === entry.domain,
      icon: DOMAIN_ICONS[entry.domain],
      label: t(`pluginsArea.categories.${entry.domain}.name`),
      count: entry.count,
    })),
    gestures,
  };
}
