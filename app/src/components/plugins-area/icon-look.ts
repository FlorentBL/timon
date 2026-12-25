/**
 * How an icon of the Plugins area is drawn. Decided here once, and read by the
 * tile and by the banner behind it, so the two cannot part: a banner takes the
 * colours of the icon as it is drawn, not those of the file it comes from.
 */
import { monogramInk } from '@/components/app-card/app-card';
import { BRAND_COLORS } from '@/components/brand-mark';
import { isWhite } from '@/lib/cover-art';
import { CATEGORY_HUES, type PluginCategory } from '@/lib/plugin-categories';

/** A logo in its own colours, black and grey included: `fill` is its tile, `ink` what is drawn on it. */
export type LogoLook = { drawn: 'logo'; fill: string; ink: string; colors: string[] };
/** A one-ink drawing, which the tile repaints in a hue whatever its file says. */
export type TintedLook = { drawn: 'tinted'; hue: number };
/** A picture shown as it is; `otherwise` stands in when it does not load. */
export type ImageLook = { drawn: 'image'; url: string; otherwise: LogoLook | TintedLook };
export type IconLook = LogoLook | TintedLook | ImageLook;

function logoLook(fill: string, others: readonly string[]): LogoLook {
  const ink = monogramInk(fill);
  const colors = [fill, ...others];
  // A white tile says nothing alone: what is drawn on it does.
  if (colors.every(isWhite)) colors.push(ink);
  return { drawn: 'logo', fill, ink, colors };
}

/** A plugin: the catalog's picture, else its provider's logo, else a drawing in its category's hue. */
export function pluginLook(face: { category: PluginCategory; brand: string | null; imageUrl?: string | null }): IconLook {
  const [fill, ...others] = (face.brand && BRAND_COLORS[face.brand]) || [];
  const own: LogoLook | TintedLook = fill ? logoLook(fill, others) : { drawn: 'tinted', hue: CATEGORY_HUES[face.category] };
  return face.imageUrl ? { drawn: 'image', url: face.imageUrl, otherwise: own } : own;
}

/** A connector or a skill: the publisher's logo, else a drawing in the hue given. */
export function itemLook(
  logo: { color: string; mark: { paths: readonly { fill?: string }[] } | null } | null,
  hue: number,
): LogoLook | TintedLook {
  if (!logo) return { drawn: 'tinted', hue };
  return logoLook(logo.color, (logo.mark?.paths ?? []).flatMap((path) => (path.fill ? [path.fill] : [])));
}
