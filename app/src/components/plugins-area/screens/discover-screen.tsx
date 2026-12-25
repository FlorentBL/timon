'use client';

/**
 * Discover, the area's home while `@timon/marketplace` is on: the bento, what
 * the catalog ranks, then a few skills. The bento never depends on the catalog
 * answering; the sections under it show only with data. The search is the
 * sidebar's one.
 */
import type { ReactElement } from 'react';
import { t } from '@/lib/i18n';
import { communityViews, featuredPlugins, popularViews } from '@/lib/plugin-discover';
import { listHref, SKILLS_HOME } from '@/lib/plugins-routes';
import { usePluginsArea } from '../area-data';
import { useSpaceRights } from '../browse';
import { CatalogNotice } from '../catalog-notice';
import { proActions, ProBanner } from '../pro-banner';
import { AreaNotices, Screen } from '../screen-parts';
import { SkillRows } from '../skills/lists';
import { useAreaSources } from '../sources';
import { DiscoverBento } from './discover-bento';
import { Section, Shelf } from './discover-parts';

/** How many skills the section shows before "See all". */
const SKILLS_SHOWN = 6;

export function DiscoverScreen(): ReactElement {
  const { views, catalog } = usePluginsArea();
  const rights = useSpaceRights();
  const sources = useAreaSources();
  // The last written first: what the reader is the likeliest to be after.
  const skills = rights.skills
    ? [...sources.skills.items].sort((a, b) => b.skill.updated_at - a.skill.updated_at).slice(0, SKILLS_SHOWN)
    : [];

  // With no plugin in the catalog's copy, its sections would only repeat what is installed.
  const listed = catalog.items.length > 0;
  const above = new Set(featuredPlugins(views).map((feature) => feature.id));
  const popular = listed ? popularViews(views, above) : [];
  const community = listed ? communityViews(views, above) : [];

  return (
    <Screen testId="plugins-discover">
      <h1 className="m-0 text-balance text-[30px] font-semibold leading-tight -tracking-[0.018em] max-[680px]:text-[24px]">
        {t('pluginsDiscover.title')}
      </h1>
      <CatalogNotice />
      <AreaNotices />
      <DiscoverBento />
      <div className="mt-3.5">
        <ProBanner
          value={{
            variant: 'band',
            title: t('pluginsPro.name'),
            text: t('pluginsPro.band'),
            status: null,
            actions: proActions(['offer'], { canActivate: false }).map((action) => ({ ...action, label: t('pluginsPro.discoverOffer') })),
          }}
        />
      </div>
      {popular.length > 0 && (
        <Section title={t('pluginsDiscover.popular')} all={listHref(null, { sort: 'installs' })}>
          <Shelf views={popular} />
        </Section>
      )}
      {community.length > 0 && (
        <Section title={t('pluginsDiscover.community')}>
          <Shelf views={community} />
        </Section>
      )}
      {skills.length > 0 && (
        <Section title={t('pluginsArea.types.skill')} all={SKILLS_HOME}>
          <SkillRows entries={skills} columns={2} />
        </Section>
      )}
    </Screen>
  );
}
