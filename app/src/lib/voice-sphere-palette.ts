export type VoiceSphereState = 'listening' | 'speaking' | 'thinking';

/** One scale of heat: the deep colour, the full one, the light one, and the
 *  near-white of what burns. */
export type VoiceSpherePalette = { a: string; b: string; glow: string; hot: string };

export type VoiceSpherePalettes = Record<VoiceSphereState, VoiceSpherePalette>;

/** Only used when no theme has painted `--primary` yet (or it is unreadable). */
export const FALLBACK_PALETTES: VoiceSpherePalettes = {
  listening: { a: '#b93b0c', b: '#ea580c', glow: '#fdba74', hot: '#fff7ed' },
  speaking: { a: '#d9550b', b: '#f97316', glow: '#fcd34d', hot: '#fffcf0' },
  thinking: { a: '#7c2d12', b: '#c2410c', glow: '#fb923c', hot: '#fff0e0' },
};

type Hsl = { h: number; s: number; l: number };

/** Parses the `--primary` token: `13 67% 63%` (shadcn form), also tolerating
 *  commas and an `hsl(...)` wrapper a third-party theme may write. */
export function parsePrimaryHsl(raw: string | null | undefined): Hsl | null {
  if (!raw) return null;
  const inner = raw.trim().replace(/^hsla?\(/i, '').replace(/\)$/, '');
  const parts = inner.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const [h, s, l] = parts.slice(0, 3).map((p) => Number.parseFloat(p.replace(/deg$|%$/i, '')));
  if (h === undefined || s === undefined || l === undefined) return null;
  if (!Number.isFinite(h) || !Number.isFinite(s) || !Number.isFinite(l)) return null;
  return { h, s, l };
}

/** Whether the page behind the orb is light, from the `--background` token.
 *  Unreadable means dark, the default theme. */
export function isLightSurface(rawBackground: string | null | undefined): boolean {
  return (parsePrimaryHsl(rawBackground)?.l ?? 0) > 50;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** `THREE.Color.setStyle` splits `hsl()` on commas, so the output keeps them. */
function hsl(h: number, s: number, l: number): string {
  const hue = ((Math.round(h) % 360) + 360) % 360;
  return `hsl(${hue}, ${Math.round(clamp(s, 0, 100))}%, ${Math.round(clamp(l, 0, 100))}%)`;
}

/**
 * Degrees that make a hue more luminous. Fire is not a rule of nature here but
 * of the colour wheel: orange lights up toward yellow, blue toward cyan. A
 * theme of any colour gets a star that burns in its own way.
 */
function towardLight(h: number): 1 | -1 {
  const hue = ((h % 360) + 360) % 360;
  return hue < 60 || (hue >= 120 && hue < 180) || (hue >= 240 && hue < 300) || hue >= 330 ? 1 : -1;
}

/**
 * The three states of the star, all derived from the theme's primary colour.
 *
 * The orb is the loudest element on screen: it must speak the theme's colour,
 * whatever that colour is. States stay apart through lightness, saturation and
 * a few degrees of hue only, so the orb never reads as a second accent.
 * Speaking is the brightest, thinking the darkest. The base lightness is
 * clamped so a very pale or very dark primary still leaves room for the three
 * states to differ, and a colourless theme keeps a colourless star.
 */
export function derivePalettes(rawPrimary: string | null | undefined): VoiceSpherePalettes {
  const base = parsePrimaryHsl(rawPrimary);
  if (!base) return FALLBACK_PALETTES;
  const { h } = base;
  const s = base.s;
  const l = clamp(base.l, 44, 60);
  const up = towardLight(h);
  // A light burns purer than a painted surface of the same colour.
  const vivid = (more: number) => s * (1 + more);
  return {
    listening: {
      a: hsl(h - up * 5, vivid(0.15), l - 14),
      b: hsl(h, vivid(0.2), l),
      glow: hsl(h + up * 14, vivid(0.45), l + 9),
      hot: hsl(h + up * 20, vivid(0.4), 97),
    },
    speaking: {
      a: hsl(h + up * 2, vivid(0.25), l - 8),
      b: hsl(h + up * 8, vivid(0.35), l + 2),
      glow: hsl(h + up * 18, vivid(0.6), l + 9),
      hot: hsl(h + up * 28, vivid(0.5), 97),
    },
    thinking: {
      a: hsl(h - up * 10, vivid(0), l - 24),
      b: hsl(h - up * 6, vivid(0.15), l - 7),
      glow: hsl(h + up * 7, vivid(0.4), l + 3),
      hot: hsl(h + up * 12, vivid(0.3), 94),
    },
  };
}
