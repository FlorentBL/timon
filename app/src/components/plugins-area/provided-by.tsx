'use client';

/**
 * "Provided by <plugin>" on a connector or a skill, with the way to that
 * plugin's page. The sources only know the plugin's id; its name and page come
 * from what the area holds, so a plugin that is gone is named and not linked.
 */
import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { t } from '@/lib/i18n';
import type { PluginView } from '@/lib/plugin-view';
import { cn } from '@/lib/utils';
import { pluginHref } from '@/lib/plugins-routes';
import type { AreaItem } from './items/context';

/** What a source says of an item a plugin brought, before the plugin is looked up. */
export function providedBy(id: string): Pick<AreaItem, 'author' | 'providedBy'> {
  return { author: t('pluginsArea.items.providedBy', { plugin: id }), providedBy: { id, name: id, href: null } };
}

export function withProviders<T extends { item: AreaItem }>(entries: readonly T[], views: readonly PluginView[]): T[] {
  return entries.map((entry) => {
    const id = entry.item.providedBy?.id;
    const view = id ? views.find((candidate) => candidate.id === id) : undefined;
    if (!id || !view) return entry;
    return {
      ...entry,
      item: {
        ...entry.item,
        author: t('pluginsArea.items.providedBy', { plugin: view.name }),
        providedBy: { id, name: view.name, href: pluginHref(id) },
      },
    };
  });
}

/**
 * A line of an item's words: the link to the plugin when it is the one saying
 * who provides it. Raised above the card or row, which is itself a link.
 * `shown` marks it as a link at rest, for a place where nothing around it is one.
 */
export function ProviderWords({ item, line, shown, children }: { item: AreaItem; line: string; shown?: boolean; children?: ReactNode }): ReactElement {
  const href = line === item.author ? item.providedBy?.href : null;
  if (!href) return <>{children ?? line}</>;
  return (
    <Link
      href={href}
      data-provided-by={item.providedBy!.id}
      className={cn('relative z-[1] rounded underline-offset-4 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', shown && 'font-medium text-primary')}
    >
      {children ?? line}
    </Link>
  );
}
