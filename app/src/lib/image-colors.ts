/**
 * The colours of a picture as the browser draws it, read from its pixels: an
 * SVG's markup does not say what it shows (`currentColor`, no fill at all, a
 * named colour), and a PNG has no markup.
 */
import { isWhite } from './cover-art';

const SIDE = 64;
const MAX_COLORS = 4;
/** A colour covering less than this share of what is drawn is an edge, not a colour. */
const MIN_SHARE = 0.05;
/** Two shades closer than this are one colour. */
const SAME = 64;

type Bucket = { count: number; sum: [number, number, number] };

const hex = (rgb: readonly number[]): string => `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;

/** RGBA pixels to `#rrggbb`, the most covering first; white only when nothing else is drawn. */
export function pixelColors(rgba: ArrayLike<number>): string[] {
  const buckets = new Map<number, Bucket>();
  let painted = 0;
  let white = false;
  for (let at = 0; at + 3 < rgba.length; at += 4) {
    if (rgba[at + 3]! < 128) continue;
    const rgb = [rgba[at]!, rgba[at + 1]!, rgba[at + 2]!] as const;
    if (isWhite(hex(rgb))) { white = true; continue; }
    painted += 1;
    const key = (rgb[0] >> 6) * 16 + (rgb[1] >> 6) * 4 + (rgb[2] >> 6);
    const bucket = buckets.get(key) ?? { count: 0, sum: [0, 0, 0] };
    bucket.count += 1;
    rgb.forEach((c, channel) => { bucket.sum[channel]! += c; });
    buckets.set(key, bucket);
  }
  const picked: number[][] = [];
  for (const bucket of [...buckets.values()].sort((a, b) => b.count - a.count)) {
    if (picked.length === MAX_COLORS || (picked.length > 0 && bucket.count < painted * MIN_SHARE)) break;
    const rgb = bucket.sum.map((sum) => Math.round(sum / bucket.count));
    if (!picked.some((other) => Math.hypot(...rgb.map((c, channel) => c - other[channel]!)) < SAME)) picked.push(rgb);
  }
  if (picked.length === 0) return white ? ['#ffffff'] : [];
  return picked.map(hex);
}

const cache = new Map<string, Promise<string[]>>();

async function read(url: string): Promise<string[]> {
  // Nothing but what the daemon serves is ever asked for.
  if (!url.startsWith('/api/') && !url.startsWith('data:image/')) return [];
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = SIDE;
  canvas.height = SIDE;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return [];
  context.drawImage(image, 0, 0, SIDE, SIDE);
  return pixelColors(context.getImageData(0, 0, SIDE, SIDE).data);
}

/** Never rejects: an unreadable picture has no colour, and is asked again next time. */
export function imageColors(url: string): Promise<string[]> {
  let colors = cache.get(url);
  if (!colors) {
    colors = read(url).catch(() => { cache.delete(url); return []; });
    cache.set(url, colors);
  }
  return colors;
}
