'use client';

/**
 * What the banner of a plugin is painted from, said once: its page and the
 * Timon Pro offer must show the same one.
 */
import type { ReactElement } from 'react';
import { Users } from 'lucide-react';
import { BRAND_COLORS, BrandMark } from '@/components/brand-mark';
import { Picto } from '@/components/picto';
import { CATEGORY_HUES, type PluginCategory } from '@/lib/plugin-categories';
import { SHIPPED_PRO_PLUGINS } from '@/lib/plugin-pro';
import type { CoverSource } from './cover';
import { CATEGORY_ICONS } from './pieces';

export type PluginFace = {
  id: string;
  name: string;
  category: PluginCategory;
  brand: string | null;
  iconUrl: string | null;
  /** The picture the catalog gives the plugin. */
  imageUrl: string | null;
  coverUrl: string | null;
  palette: string[] | null;
  /** A module of the product. */
  bundled: boolean;
};

/** The mark of the banner's watermark: what the tile shows, on its own. */
function coverMark(face: PluginFace): ReactElement {
  if (face.brand) return <BrandMark brand={face.brand} className="size-full" />;
  // A file of the daemon (`/api/ui/…`), which next/image would only proxy again.
  // eslint-disable-next-line @next/next/no-img-element
  if (face.imageUrl) return <img src={face.imageUrl} alt="" className="size-full rounded-[26%] object-cover" />;
  if (face.iconUrl) return <Picto icon={face.iconUrl} className="size-full" />;
  const Icon = SHIPPED_PRO_PLUGINS.includes(face.id) ? Users : CATEGORY_ICONS[face.category];
  return <Icon className="size-full" strokeWidth={1.1} />;
}

export function pluginCoverSource(face: PluginFace): CoverSource {
  return {
    kind: 'plugin',
    id: face.id,
    name: face.name,
    imageUrl: face.coverUrl,
    palette: face.palette,
    logo: face.brand ? BRAND_COLORS[face.brand] : undefined,
    // A module of the product wears a one-ink glyph, not a logo: its category speaks.
    svgs: face.bundled ? [] : [face.imageUrl, face.iconUrl],
    hue: CATEGORY_HUES[face.category],
    mark: coverMark(face),
  };
}
