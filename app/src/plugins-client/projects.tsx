'use client';

import { ProjectsOverview } from './starter-widgets';
import { registerWidget } from './widget';
import { t } from '@/lib/i18n';
import type { BundledClientPlugin } from './types';
import { widgetPicto } from './widget-pictos';

/**
 * The module's card, and nothing else on screen: the project grid is the
 * Projects view of the Agents page (`/agents?view=projects`, registered by
 * `@timon/agents-projects`), reached from the single Agents entry of the menu.
 * `/projects` survives as a Next redirect to that view.
 */
export const projectsClient: BundledClientPlugin = {
  module: '@timon/projects',
  apply(ctx) {
    registerWidget(ctx, { key: 'overview', widget: { title: t('widgetCatalog.projects.title'), icon: widgetPicto('projects'), description: t('widgetCatalog.projects.description'), zone: 'gauche', height: 300, minHeight: 150 }, Component: ProjectsOverview });
  },
};
