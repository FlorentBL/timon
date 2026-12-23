'use client';

/**
 * The banner of a page of the Plugins area: the host that paints the
 * `plugins.cover` occupant, the product's occupant, and what finds the colours.
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { coverPaint, readPalette, svgColors } from '@/lib/cover-art';
import { PLUGINS_COVER_SLOT } from '@/lib/plugin-host/slots';
import { cn } from '@/lib/utils';
import { PluginCoverProvider, usePluginCover, type PluginCoverValue } from './cover-context';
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
  /** The logo's colours, when they are already known. */
  logo?: readonly string[];
  /** Else SVGs to read them from, the first that names a colour. Addresses of the daemon or `data:` URLs. */
  svgs?: readonly (string | null)[];
  /** The category's or the origin's hue, the last resort. */
  hue: number;
  mark: ReactNode;
};

const SVG_MAX = 256 * 1024;
const colorCache = new Map<string, Promise<string[]>>();

async function fetchColors(url: string): Promise<string[]> {
  if (url.startsWith('data:image/svg+xml,')) return svgColors(decodeURIComponent(url.slice(url.indexOf(',') + 1)));
  // Nothing but what the daemon serves is ever asked for.
  if (!url.startsWith('/api/')) return [];
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} → ${response.status}`);
  if (!response.headers.get('content-type')?.includes('svg')) return [];
  return svgColors((await response.text()).slice(0, SVG_MAX));
}

/** Never rejects: an unreadable picture has no colour, and is asked again next time. */
function colorsOfSvg(url: string): Promise<string[]> {
  let colors = colorCache.get(url);
  if (!colors) {
    colors = fetchColors(url).catch(() => { colorCache.delete(url); return []; });
    colorCache.set(url, colors);
  }
  return colors;
}

/** The colours of the first SVG that names one; `null` while reading. */
function useSvgColors(urls: readonly string[]): string[] | null {
  const key = urls.join('\n');
  const [found, setFound] = useState<{ key: string; colors: string[] } | null>(null);
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    void (async () => {
      let colors: string[] = [];
      for (const url of key.split('\n')) {
        colors = await colorsOfSvg(url);
        if (colors.length > 0) break;
      }
      if (live) setFound({ key, colors });
    })();
    return () => { live = false; };
  }, [key]);
  if (!key) return [];
  return found?.key === key ? found.colors : null;
}

/** `null` while the logo is being read: a banner does not change colour under the eyes. */
function useCoverValue(source: CoverSource): PluginCoverValue | null {
  const known = readPalette(source.palette).length > 0 || (source.logo?.length ?? 0) > 0;
  const read = useSvgColors(known ? [] : (source.svgs ?? []).filter((url): url is string => Boolean(url)));
  if (read === null) return null;
  const { background, ink } = coverPaint({ seed: source.id, hue: source.hue, palette: source.palette, logo: source.logo?.length ? source.logo : read });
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
