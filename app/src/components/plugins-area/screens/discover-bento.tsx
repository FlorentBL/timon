'use client';

/**
 * Which cards the bento holds: the plugins put forward, then what Timon can do
 * here (connectors, AI subscriptions, skills, voice), then categories. A card
 * whose function is not this viewer's, or holds nothing, is left out.
 */
import type { ReactElement } from 'react';
import { t } from '@/lib/i18n';
import {
  bentoSpans, categoryCards, featuredPlugins, screenshotOf, subscriptionViews,
  type BentoGroup, type Feature,
} from '@/lib/plugin-discover';
import { CATEGORY_HUES } from '@/lib/plugin-categories';
import { directoryViews } from '@/lib/plugin-view';
import { CONNECTORS_HOME, listHref, pluginHref, SKILLS_HOME } from '@/lib/plugins-routes';
import { usePluginsArea } from '../area-data';
import { PluginBento } from '../bento';
import { CategoryMark, FeatureShot, LogoMosaic, MailPreview, ProviderTiles, SkillSheets, VoiceWave } from '../bento-art';
import type { PluginBentoCard } from '../bento-context';
import { useAreaSources } from '../sources';
import { InstallAction, standing } from '../view-row';
import { useCatalogRead } from './plugin-results';

type Draft = Omit<PluginBentoCard, 'columns' | 'mediumColumns' | 'rows'> & { group: BentoGroup };

const PLAIN = { href: null, linkLabel: null, status: null, note: null, action: null, art: null, text: null } as const;

/** The page of an installed plugin's own screen, when it has one and runs. */
function openHref(feature: Feature): string {
  const { view, id } = feature;
  return view?.state === 'active' && view.installed?.route ? view.installed.route : pluginHref(id);
}

/** `unanswered`: the catalog is on and could not be read, so nothing is claimed about what it lists. */
function featureCard(feature: Feature, index: number, unanswered: boolean): Draft {
  const { view, shipped, status, id } = feature;
  const title = shipped?.name ?? view?.name ?? id;
  const shot = shipped?.image ?? null;
  const screenshot = !shot && !shipped?.preview && view ? screenshotOf(view) : null;
  const stands = view && status !== 'soon' && !view.update ? standing(view) : null;
  return {
    ...PLAIN,
    group: 'featured',
    id,
    kind: 'featured',
    title,
    text: shipped ? t(shipped.textKey) : view?.description ?? null,
    tone: index === 0 ? 'accent' : 'tint',
    hue: index === 0 ? 42 : 285,
    status,
    href: status === 'installed' ? openHref(feature) : status === 'available' ? pluginHref(id) : null,
    linkLabel: status === 'installed'
      ? t('pluginsDiscover.open', { name: title })
      : status === 'available' ? t('pluginsDiscover.learnMore') : null,
    note: stands ? t(stands.key) : status === null && unanswered ? t('pluginsDiscover.catalogUnavailable') : null,
    action: status === 'available' && view ? <InstallAction view={view} /> : null,
    art: shipped?.preview === 'mailbox'
      ? <MailPreview />
      : shot
        ? <FeatureShot light={shot.light} dark={shot.dark} />
        : screenshot ? <FeatureShot light={screenshot} /> : null,
  };
}

export function DiscoverBento(): ReactElement {
  const { views, catalogOn } = usePluginsArea();
  const { offered, connectors } = useAreaSources();
  const { pending, known } = useCatalogRead();
  const directory = directoryViews(views);
  const providers = subscriptionViews(views);
  const voices = directory.filter((view) => view.category === 'voice');

  const unanswered = catalogOn && !pending && !known;
  const drafts: Draft[] = featuredPlugins(views, known).map((feature, index) => featureCard(feature, index, unanswered));
  if (offered.includes('connectors')) {
    drafts.push({
      ...PLAIN, group: 'connectors', id: 'connectors', kind: 'connectors', tone: 'white', hue: 60,
      title: t('pluginsDiscover.cards.connectors.title'), text: t('pluginsDiscover.cards.connectors.text'),
      href: CONNECTORS_HOME, art: <LogoMosaic connectors={connectors.items} />,
    });
  }
  if (providers.length > 0) {
    drafts.push({
      ...PLAIN, group: 'trio', id: 'subscriptions', kind: 'subscriptions', tone: 'white', hue: 300,
      title: t('pluginsDiscover.cards.subscriptions.title'), text: t('pluginsDiscover.cards.subscriptions.text'),
      href: listHref('ai'), art: <ProviderTiles views={providers} />,
    });
  }
  if (offered.includes('skills')) {
    drafts.push({
      ...PLAIN, group: 'trio', id: 'skills', kind: 'skills', tone: 'tint', hue: 72,
      title: t('pluginsDiscover.cards.skills.title'), text: t('pluginsDiscover.cards.skills.text'),
      href: SKILLS_HOME, art: <SkillSheets />,
    });
  }
  if (voices.length > 0) {
    drafts.push({
      ...PLAIN, group: 'trio', id: 'voice', kind: 'voice', tone: 'tint', hue: 195,
      title: t('pluginsDiscover.cards.voice.title'), text: t('pluginsDiscover.cards.voice.text'),
      href: listHref('voice'), art: <VoiceWave />,
    });
  }
  for (const { category, count } of categoryCards(views)) {
    drafts.push({
      ...PLAIN, group: 'category', id: `category:${category}`, kind: 'category', tone: 'tint', hue: CATEGORY_HUES[category],
      title: t(`pluginsArea.categories.${category}.name`), text: t('pluginsDiscover.count', { count }),
      href: listHref(category), art: <CategoryMark category={category} />,
    });
  }

  const spans = bentoSpans(drafts.map((draft) => draft.group));
  const cards = drafts.map(({ group: _group, ...card }, index) => ({ ...card, ...spans[index]! }));
  return <PluginBento value={{ cards }} />;
}
