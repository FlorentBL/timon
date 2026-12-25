'use client';

/**
 * The banner of a page of the Plugins area: the host that paints the
 * `plugins.cover` occupant, the product's occupant, and what finds the colours.
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { coverPaint, readPalette } from '@/lib/cover-art';
import { imageColors } from '@/lib/image-colors';
import { CATEGORY_HUES } from '@/lib/plugin-categories';
import { PLUGINS_COVER_SLOT } from '@/lib/plugin-host/slots';
import { cn } from '@/lib/utils';
import { PluginCoverProvider, usePluginCover, type PluginCoverValue } from './cover-context';
import type { IconLook } from './icon-look';
import { Piece } from './pieces';

const BOX = 'h-[232px] w-full overflow-hidden rounded-[26px] max-[760px]:h-[168px] max-[760px]:rounded-[20px] max-[480px]:h-[128px]';

/** Decorative: the page's title and tile say everything it shows. */
export function ProductPluginCover(): ReactElement | null {
  const cover = usePluginCover();
  // Keyed by address: the banner of one page is not the next one's.
  const [broken, setBroken] = useState<string | null>(null);
  if (!cover) return null;
  const image = cover.imageUrl !== broken ? cover.imageUrl : null;
  return (
    <div aria-hidden data-plugin-cover={cover.id} data-kind={cover.kind} className={cn('relative isolate', BOX)} style={{ background: cover.background }}>
      {image
        // A file of the daemon (`/api/ui/…`), which next/image would only proxy again.
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={image} alt="" className="absolute inset-0 size-full object-cover" onError={() => setBroken(image)} />
        : (
          <span
            data-cover-mark
            className="absolute right-[5%] top-1/2 grid size-[250px] -translate-y-1/2 -rotate-[9deg] place-items-center opacity-[0.18] max-[760px]:size-[180px] max-[480px]:size-[130px]"
            style={{ color: cover.ink }}
          >
            {cover.mark}
          </span>
        )}
    </div>
  );
}

export type CoverSource = {
  kind: PluginCoverValue['kind'];
  id: string;
  name: string;
  imageUrl: string | null;
  /** As declared: validated here. */
  palette?: unknown;
  /** How the tile draws the icon: what the banner is painted from without a palette. */
  look: IconLook;
  mark: ReactNode;
};

/** The colours of a picture; `null` while reading, none without one. */
function useImageColors(url: string | null): string[] | null {
  const [found, setFound] = useState<{ url: string; colors: string[] } | null>(null);
  useEffect(() => {
    if (!url) return undefined;
    let live = true;
    void imageColors(url).then((colors) => { if (live) setFound({ url, colors }); });
    return () => { live = false; };
  }, [url]);
  if (!url) return [];
  return found?.url === url ? found.colors : null;
}

/** `null` while the icon is being read: a banner does not change colour under the eyes. */
function useCoverValue(source: CoverSource): PluginCoverValue | null {
  const { look } = source;
  const declared = readPalette(source.palette).length > 0;
  const read = useImageColors(!declared && look.drawn === 'image' ? look.url : null);
  if (read === null) return null;
  const shown = look.drawn !== 'image' ? look : read.length > 0 ? { drawn: 'logo' as const, colors: read } : look.otherwise;
  const { background, ink } = coverPaint({
    seed: source.id,
    palette: source.palette,
    logo: shown.drawn === 'logo' ? shown.colors : [],
    // A logo without a single usable colour takes the hue of no category.
    hue: shown.drawn === 'tinted' ? shown.hue : CATEGORY_HUES.other,
  });
  return { kind: source.kind, id: source.id, name: source.name, imageUrl: source.imageUrl, background, ink, mark: source.mark };
}

export function PluginCover({ source }: { source: CoverSource }): ReactElement {
  const value = useCoverValue(source);
  if (!value) return <div aria-hidden data-plugin-cover-pending className={cn('bg-card', BOX)} />;
  return (
    <PluginCoverProvider value={value}>
      <Piece slot={PLUGINS_COVER_SLOT} Product={ProductPluginCover} />
    </PluginCoverProvider>
  );
}
