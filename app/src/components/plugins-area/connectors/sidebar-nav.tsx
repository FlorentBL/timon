'use client';

/** The navigation of the Connectors space: Discover, Connected, the catalogue's categories, then adding a server. */
import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { Briefcase, CodeXml, Compass, CreditCard, Database, PackageCheck, Palette, Plus, type LucideIcon } from 'lucide-react';
import type { AppCardCategory } from '@/components/app-card/app-card-context';
import { t } from '@/lib/i18n';
import {
  CONNECTOR_CATEGORIES, CONNECTORS_CONNECTED, CONNECTORS_HOME, connectorsCategoryHref, connectorsLocation,
} from '@/lib/plugins-routes';
import { SidebarLink } from '../sidebar-link';
import { useAreaSources } from '../sources';
import { SpaceNav } from '../space-nav';
import { useMayManageConnectors } from './access';

const CATEGORY_ICONS: Record<AppCardCategory, LucideIcon> = {
  code: CodeXml,
  data: Database,
  design: Palette,
  productivity: Briefcase,
  business: CreditCard,
};

export function ConnectorsNav(): ReactElement {
  const location = connectorsLocation(usePathname());
  const mayManage = useMayManageConnectors();
  const { items } = useAreaSources().connectors;
  const waiting = items.filter((entry) => entry.item.state === 'attention').length;
  // A connector's page lights the category it sits in.
  const category = location.view === 'category' ? location.category
    : location.view === 'item' ? items.find((entry) => entry.item.id === location.id)?.category ?? null
    : null;
  const categories = CONNECTOR_CATEGORIES
    .map((id) => ({ id, count: items.filter((entry) => entry.category === id).length }))
    .filter((entry) => entry.count > 0);

  return (
    <SpaceNav
      views={(
        <>
          <SidebarLink href={CONNECTORS_HOME} current={location.view === 'home'} icon={<Compass className="h-4 w-4" aria-hidden />}>
            {t('pluginsArea.sidebar.discover')}
          </SidebarLink>
          <SidebarLink
            href={CONNECTORS_CONNECTED}
            current={location.view === 'connected'}
            icon={<PackageCheck className="h-4 w-4" aria-hidden />}
            count={waiting || null}
            hot
          >
            {t('pluginsArea.connectors.connected')}
          </SidebarLink>
        </>
      )}
      sectionLabel={t('pluginsArea.sidebar.categories')}
      sections={categories.length > 0 && categories.map(({ id, count }) => {
        const Icon = CATEGORY_ICONS[id];
        return (
          <SidebarLink key={id} href={connectorsCategoryHref(id)} current={category === id} icon={<Icon className="h-4 w-4" aria-hidden />} count={count}>
            {t(`apps.category.${id}`)}
          </SidebarLink>
        );
      })}
      footer={mayManage && (
        <SidebarLink href={`${CONNECTORS_HOME}?new=1`} current={false} icon={<Plus className="h-4 w-4" aria-hidden />}>
          {t('pluginsArea.connectors.add')}
        </SidebarLink>
      )}
    />
  );
}
