/**
 * The colours of the banner at the head of a plugin's, connector's or skill's
 * page: the declared palette, else the colours of its icon as it is drawn. A
 * logo keeps its own, black and grey included; a one-ink drawing gives the hue
 * its tile paints it in. The name only places the halos and turns the angle, so
 * one page always has the same banner.
 *
 * Pure. What it returns goes into a `style`: every colour in it is a validated
 * `#rrggbb` or built from numbers, never a string of a manifest.
 */

export type CoverInk = '#000000' | '#ffffff';

export type CoverPaint = {
  /** A CSS `background`. */
  background: string;
  /** The colour that reads on it. */
  ink: CoverInk;
  source: 'palette' | 'logo' | 'hue';
  /** The colours it is made of; empty for a hue. */
  colors: string[];
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const MAX_COLORS = 4;

/** A declared palette: two to four `#rrggbb` colours. One bad value and there is none. */
export function readPalette(input: unknown): string[] {
  if (!Array.isArray(input) || input.length < 2 || input.length > MAX_COLORS) return [];
  return input.every((value) => typeof value === 'string' && HEX.test(value)) ? input.map((value: string) => value.toLowerCase()) : [];
}

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as [number, number, number];
}

export const isWhite = (hex: string): boolean => channels(hex).every((c) => c >= 235);

/** No hue to speak of: black, grey, white, and near-greys such as `#24292f`. */
export function isNeutral(hex: string): boolean {
  const all = channels(hex);
  return Math.max(...all) - Math.min(...all) <= 18;
}

/** A logo's colours: the valid ones, once each, white left out when something else remains. */
export function logoColors(input: readonly string[]): string[] {
  const valid = [...new Set(input.filter((value) => HEX.test(value)).map((value) => value.toLowerCase()))];
  const painted = valid.filter((value) => !isWhite(value));
  return (painted.length > 0 ? painted : valid).slice(0, MAX_COLORS);
}

function mix(a: string, b: string, share: number): string {
  const from = channels(a);
  const to = channels(b);
  return `#${from.map((c, at) => Math.round(c + (to[at]! - c) * share).toString(16).padStart(2, '0')).join('')}`;
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const share = c / 255;
    return share <= 0.03928 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** FNV-1a: the same name always lands on the same figures. */
function hash(seed: string): number {
  let value = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) value = Math.imul(value ^ seed.charCodeAt(i), 0x01000193);
  return value >>> 0;
}

/** Two halos over a slanted ground: only their place and angle come from the name. */
function compose(seed: string, ground: [string, string, string], first: string, second: string): string {
  const h = hash(seed);
  const angle = 100 + (h % 60);
  const x1 = 6 + ((h >>> 6) % 40);
  const y1 = (h >>> 12) % 80;
  const x2 = 66 + ((h >>> 18) % 30);
  const y2 = 55 + ((h >>> 24) % 55);
  return [
    `radial-gradient(60% 140% at ${x1}% ${y1}%, ${first}, transparent 68%)`,
    `radial-gradient(55% 130% at ${x2}% ${y2}%, ${second}, transparent 70%)`,
    `linear-gradient(${angle}deg, ${ground[0]}, ${ground[1]} 55%, ${ground[2]})`,
  ].join(', ');
}

function fromColors(seed: string, colors: string[], source: 'palette' | 'logo'): CoverPaint {
  // A logo of greys alone gives black and grey, a white one included; a declared palette is kept as written.
  const grey = source === 'logo' && colors.every(isNeutral);
  const ground = grey && luminance(colors[0]!) > 0.03 ? mix(colors[0]!, '#000000', 0.75) : colors[0]!;
  const first = grey ? mix(ground, '#ffffff', 0.26) : colors[1] ?? mix(ground, '#ffffff', 0.32);
  const second = grey ? mix(ground, '#ffffff', 0.12) : colors[2] ?? mix(ground, '#000000', 0.38);
  const end = colors[3] ?? mix(ground, first, 0.4);
  return {
    background: compose(seed, [mix(ground, '#000000', 0.18), ground, end], first, second),
    ink: luminance(ground) > 0.36 ? '#000000' : '#ffffff',
    source,
    colors,
  };
}

/** `palette`, else the logo, else the tile's own hue. */
export function coverPaint(input: { seed: string; hue: number; palette?: unknown; logo?: readonly string[] }): CoverPaint {
  const declared = readPalette(input.palette);
  if (declared.length > 0) return fromColors(input.seed, declared, 'palette');
  const logo = logoColors(input.logo ?? []);
  if (logo.length > 0) return fromColors(input.seed, logo, 'logo');
  const hue = ((Math.round(input.hue) % 360) + 360) % 360;
  // One hue, light and shade: the banner is the colour of its tile.
  const at = (lightness: number, chroma: number): string => `oklch(${lightness} ${chroma} ${hue})`;
  return {
    background: compose(input.seed, [at(0.38, 0.09), at(0.46, 0.11), at(0.5, 0.12)], at(0.68, 0.13), at(0.34, 0.09)),
    ink: '#ffffff',
    source: 'hue',
    colors: [],
  };
}
