/**
 * The facts of a plugin's page read from an install preview alone: what the
 * package holds, and the version this machine already has. Nothing is asked of
 * the catalog, and no picture has an address: they are the daemon's `data:` URLs.
 */
import { categoryOf } from '@/lib/plugin-categories';
import { withoutCover } from '@/lib/plugin-gallery';
import { previewImage, type PluginPreview } from '@/lib/plugin-install';
import { brandOf } from '@/lib/plugin-view';
import type { PageModel } from './model';

const EMAIL = /^[^\s@/:]+@[^\s@/:]+$/;

/** An address a click may open: the web, or a mail to write. */
function outside(address: string | null | undefined): string | null {
  if (!address) return null;
  if (/^https?:\/\//i.test(address)) return address;
  return EMAIL.test(address) ? `mailto:${address}` : null;
}

export function previewModel(preview: PluginPreview): PageModel {
  const id = preview.id ?? preview.pkg;
  const coverUrl = previewImage(preview.cover);
  const stills = (preview.screenshots ?? []).map(previewImage).filter((url): url is string => url !== null);
  return {
    id,
    name: preview.label ?? preview.pkg,
    description: preview.description,
    category: categoryOf(preview.categories, preview.kind),
    pro: false,
    brand: brandOf(id, preview.kind),
    iconUrl: previewImage(preview.icon),
    imageUrl: null,
    coverUrl,
    palette: preview.palette ?? null,
    // The author is a word of the package, not a publisher the catalog knows.
    publisher: null,
    publisherHref: null,
    trust: preview.catalog?.trust ?? preview.standing?.trust ?? null,
    installs: null,
    installed: null,
    present: preview.installed !== null,
    installedVersion: preview.installed?.version ?? null,
    offeredVersion: preview.version,
    update: null,
    kinds: preview.kind,
    slots: preview.slots,
    route: preview.route,
    contains: preview.contains,
    modifies: preview.modifies,
    declares: preview.declares,
    permissions: preview.permissions,
    sensitive: preview.sensitive ?? preview.standing?.sensitive ?? [],
    hosts: preview.vault?.hosts.map((line) => line.host) ?? [],
    addedPermissions: [],
    slides: withoutCover([...new Set(stills)], coverUrl),
    license: preview.packageLicense ?? null,
    homepage: outside(preview.homepage),
    repository: outside(preview.repository),
    support: outside(preview.support),
  };
}
