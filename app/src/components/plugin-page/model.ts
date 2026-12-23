/**
 * One plugin's page, whether the catalog lists it, this machine has it, or
 * both: the facts every part of the page reads. What is installed wins over
 * what is offered, except for what only an update brings.
 */
import type { MarketplacePageValue } from '@/components/marketplace/marketplace-context';
import type { CatalogMediaPaths, CatalogTrust } from '@/lib/marketplace';
import { catalogMediaProxyUrl } from '@/lib/marketplace';
import { categoryOf, type PluginCategory } from '@/lib/plugin-categories';
import { mediaSlides, type PluginPublic } from '@/lib/plugin-gallery';
import { brandOf, type PluginView } from '@/lib/plugin-view';

export type PageModel = {
  id: string;
  name: string;
  description: string | null;
  category: PluginCategory;
  brand: string | null;
  iconUrl: string | null;
  /** The picture the catalog gives the plugin, drawn on its tile. */
  imageUrl: string | null;
  publisher: string | null;
  publisherHref: string | null;
  trust: CatalogTrust | null;
  installs: number | null;
  /** The record of this machine; `null` when it is not installed. */
  installed: PluginPublic | null;
  /** Installed here, as far as either the catalog page or the area knows. */
  present: boolean;
  installedVersion: string | null;
  offeredVersion: string | null;
  update: { version: string; asksMore: boolean } | null;
  kinds: string[];
  slots: string[];
  route: string | null;
  contains: string[];
  modifies: string[];
  declares: Record<string, 'single' | 'list' | 'keyed'>;
  permissions: string[];
  sensitive: string[];
  hosts: string[];
  /** What the waiting update asks for that is not granted to the installed version. */
  addedPermissions: string[];
  slides: string[];
};

function added(next: readonly string[], now: readonly string[]): string[] {
  const held = new Set(now);
  return next.filter((permission) => !held.has(permission));
}

export function pageModel(
  page: MarketplacePageValue | null,
  view: PluginView | null,
  media: CatalogMediaPaths | null,
): PageModel {
  const plugin = page?.plugin ?? null;
  const entry = page?.entry ?? view?.entry ?? null;
  const installed = view?.installed ?? null;
  const present = installed !== null || (page?.installedVersion ?? null) !== null;
  const id = view?.id ?? page?.id ?? '';
  const card = view?.card ?? null;

  const version = page?.update?.version ?? view?.update ?? null;
  // The offered entry can be another version than the update's: its own list is the true one.
  const next = version === null ? null
    : page?.versions.find((candidate) => candidate.version === version)?.permissions
      ?? (entry?.version === version ? entry.permissions : null);
  const addedPermissions = next && installed ? added(next, installed.permissions ?? []) : [];
  const update = version === null ? null
    : { version, asksMore: page?.update?.consent === 'required' || installed?.update?.consent === 'required' || addedPermissions.length > 0 };

  const installedStills = card ? mediaSlides(card) : [];
  const catalogStills = (media?.screenshots ?? []).map(catalogMediaProxyUrl).filter((url): url is string => url !== null);

  return {
    id,
    name: view?.name ?? plugin?.label ?? id,
    description: view?.description ?? plugin?.description ?? null,
    category: view?.category ?? categoryOf(entry?.categories),
    brand: view?.brand ?? brandOf(id, []),
    iconUrl: view?.iconUrl ?? null,
    imageUrl: catalogMediaProxyUrl(entry?.icon ?? view?.entry?.icon ?? null),
    // A package that names no author is at least named.
    publisher: plugin?.publisher.displayName ?? view?.publisher ?? (installed?.source === 'third-party' ? installed.pkg : null),
    publisherHref: page?.publisherHref ?? (view?.publisherHandle ? `/plugins/publishers/${encodeURIComponent(view.publisherHandle)}` : null),
    trust: plugin?.trust ?? view?.trust ?? null,
    installs: plugin?.installs ?? view?.installs ?? null,
    installed,
    present,
    installedVersion: installed ? installed.version || null : page?.installedVersion ?? null,
    offeredVersion: entry?.version ?? null,
    update,
    kinds: installed?.kind ?? [],
    slots: installed?.slots ?? [],
    route: installed?.route ?? null,
    contains: installed?.contains ?? [],
    modifies: installed?.modifies ?? [],
    declares: installed?.declares ?? {},
    permissions: installed ? installed.permissions ?? [] : entry?.permissions ?? plugin?.permissions ?? [],
    sensitive: installed ? installed.sensitivePermissions ?? [] : entry?.sensitive ?? [],
    hosts: installed?.httpHosts ?? [],
    addedPermissions,
    slides: installedStills.length > 0 ? installedStills : catalogStills,
  };
}

export type PrimaryKind = 'install' | 'update' | 'open';

/** The page's one main action, from where the plugin stands here; `null` when there is none. */
export function primaryAction(model: PageModel, page: MarketplacePageValue | null, canManage: boolean): PrimaryKind | null {
  if (model.update) return canManage ? 'update' : null;
  if (!model.present) return canManage && page?.state === 'available' ? 'install' : null;
  const running = model.installed?.state === 'active';
  return running && model.route?.startsWith('/') ? 'open' : null;
}
