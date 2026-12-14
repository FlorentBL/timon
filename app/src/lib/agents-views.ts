'use client';

/**
 * The views of the Agents page, as the page reads them from the `agents.view`
 * slot: which exist, in what order, which one an address names.
 *
 * `/agents` is one route holding several views (`?view=<key>`): the canvas,
 * the project grid, and whatever a plugin registers. Nothing here knows the
 * views by name — the list is the slot's, so a view a plugin adds is picked,
 * addressed and listed like the product's.
 */
import type { ComponentType } from 'react';
import { createContext, useContext } from 'react';
import { hasKey, t } from '@/lib/i18n';
import { AGENTS_VIEW_SLOT, type SlotEntry } from '@/lib/plugin-host/slots';

export { AGENTS_VIEW_SLOT };
export const AGENTS_ROUTE = '/agents';
export const AGENTS_VIEW_PARAM = 'view';

/** A key travels in the address: what `ui_navigate` accepts as a parameter value, lowercase. */
const VIEW_KEY_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
const LABEL_MAX = 40;

/** One view, ready for the selector and for the page that mounts it. */
export type AgentsViewEntry = {
  key: string;
  pluginId: string;
  label: string;
  /** SVG markup or URL of an SVG; `null` when the view gave none. */
  icon: string | null;
  /** The product's own views name a component of the app's icon set instead. */
  Icon: ComponentType<{ className?: string }> | null;
  /** The view the page opens on when the address names none. */
  isDefault: boolean;
  Component: ComponentType;
};

/** What `useAgentsView()` hands a view (and the SDK publishes): no component, no plugin id. */
export type AgentsViewInfo = { key: string; label: string; icon: string | null };

export type AgentsViewPage = {
  /** Key of the view on screen. */
  active: string;
  /** Every view of the page, in the selector's order. */
  views: readonly AgentsViewInfo[];
  /** Shows another view and writes it in the address. An unknown key does nothing. */
  select(key: string): void;
};

/**
 * `grid` was the first name of the Projects view, and the Workspaces view
 * became its sections: links and bookmarks written then must still open it.
 */
const FORMER_KEYS: Readonly<Record<string, string>> = { grid: 'projects', workspaces: 'projects' };

/** The key a `?view=` value names today, or `null` when it names nothing usable. */
export function canonicalAgentsViewKey(value: string | null | undefined): string | null {
  if (!value) return null;
  const key = FORMER_KEYS[value] ?? value;
  return VIEW_KEY_RE.test(key) ? key : null;
}

function viewLabel(entry: SlotEntry, key: string): string {
  const raw = typeof entry.view?.label === 'string' ? entry.view.label.trim() : '';
  if (!raw) return key.charAt(0).toUpperCase() + key.slice(1);
  // The product's views name a key of the locale files, read here and not at
  // registration so that the selector follows a language switch.
  const text = hasKey(raw) ? t(raw) : raw;
  return text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX - 1)}…` : text;
}

function viewOrder(entry: SlotEntry): number {
  const order = entry.view?.order;
  return typeof order === 'number' && Number.isFinite(order) ? order : Number.POSITIVE_INFINITY;
}

/**
 * The views held by the slot, in the selector's order: by declared rank, then
 * by registration. An entry whose key cannot travel in an address is left out
 * (it could be shown, never linked to).
 */
export function agentsViews(entries: readonly SlotEntry[]): AgentsViewEntry[] {
  const usable = entries.filter((entry) => typeof entry.key === 'string' && VIEW_KEY_RE.test(entry.key));
  const sorted = [...usable].sort((a, b) => {
    const [x, y] = [viewOrder(a), viewOrder(b)];
    return x === y ? a.seq - b.seq : x - y;
  });
  // The default is the product's (`fallback`), else the first of the list.
  const fallback = sorted.find((entry) => entry.fallback) ?? sorted[0];
  return sorted.map((entry) => {
    const key = entry.key!;
    return {
      key,
      pluginId: entry.pluginId,
      label: viewLabel(entry, key),
      icon: typeof entry.view?.icon === 'string' && entry.view.icon.trim() ? entry.view.icon : null,
      Icon: entry.view?.Icon ?? null,
      isDefault: entry === fallback,
      Component: entry.Component,
    };
  });
}

/** The view an address asks for, or the default one when it names none that exists. */
export function resolveAgentsView(views: readonly AgentsViewEntry[], requested: string | null): AgentsViewEntry | null {
  return views.find((view) => view.key === requested) ?? views.find((view) => view.isDefault) ?? null;
}

/** Address of a view: the bare route for the default one, so `/agents` stays the page's canonical link. */
export function agentsViewHref(views: readonly AgentsViewEntry[], key: string): string {
  const view = views.find((candidate) => candidate.key === key);
  if (!view || view.isDefault) return AGENTS_ROUTE;
  return `${AGENTS_ROUTE}?${AGENTS_VIEW_PARAM}=${encodeURIComponent(view.key)}`;
}

export const AgentsViewContext = createContext<AgentsViewPage | null>(null);

/**
 * The Agents page a view is painted in: the view on screen, the list of
 * views, and the way to another one. `null` outside the page.
 */
export function useAgentsView(): AgentsViewPage | null {
  return useContext(AgentsViewContext);
}
