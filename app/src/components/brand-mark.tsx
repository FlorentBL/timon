'use client';

/**
 * The logo of an LLM brand: a provider (`backend.brand`) or a model (its
 * slug).
 *
 * Extracted from the old `llm-grid.tsx` grid, since removed in favour of the
 * ModelPicker: the `@timon/ui` kit serves it to PLUGINS (§10.15), and
 * importing a whole picker for a logo would pull its modals into every plugin
 * bundle. The path stays the only shared thing.
 */

import { cn } from '@/lib/utils';
import { useBackendCatalog, type BackendCatalog } from '@/lib/backends';
import {
  AnthropicIcon, ClaudeIcon, DeepSeekIcon, GeminiIcon, GithubIcon, GrokIcon, LlmtrIcon, MetaIcon, MistralIcon,
  MoonshotIcon, NousIcon, OllamaIcon, OpenaiIcon, OpenCodeIcon, PiIcon, QwenIcon, XaiIcon, ZhipuIcon,
} from '@/components/brand-icons';

type BrandIcon = (props: { className?: string }) => React.ReactElement;

/** Brand key → path. The keys come from `backend.brand`, declared by the
 *  profile: the UI never compares `backend.id` to a literal name to pick a
 *  logo. */
const BRAND_ICONS: Record<string, BrandIcon> = {
  anthropic: AnthropicIcon,
  claude: ClaudeIcon,
  openai: OpenaiIcon,
  xai: XaiIcon,
  grok: GrokIcon,
  ollama: OllamaIcon,
  moonshot: MoonshotIcon,
  deepseek: DeepSeekIcon,
  mistral: MistralIcon,
  qwen: QwenIcon,
  gemini: GeminiIcon,
  zhipu: ZhipuIcon,
  meta: MetaIcon,
  github: GithubIcon,
  opencode: OpenCodeIcon,
  nous: NousIcon,
  pi: PiIcon,
  llmtr: LlmtrIcon,
};

/** The brands offered when illustrating a hand-added backend: everything we
 *  have a path for, nothing else. Exported so the picker does not keep a
 *  second list, which would drift. */
export const BRAND_KEYS = Object.keys(BRAND_ICONS);

/** Ids name the product where the logo is filed under its maker. */
export const BRAND_ALIASES: Record<string, string> = {
  codex: 'openai', copilot: 'github', zai: 'zhipu', glm: 'zhipu', kimi: 'moonshot',
};

/** Hues of the providers' logos, where a brand has a colour of its own. */
export const BRAND_HUES: Record<string, number> = {
  anthropic: 45, claude: 45, openai: 170, xai: 270, grok: 270, github: 285, moonshot: 255,
  zhipu: 250, qwen: 295, ollama: 80, opencode: 60, pi: 150, llmtr: 20,
};

/** The brands' own colours, for the banner of a provider's page. A logo in black stays black. */
export const BRAND_COLORS: Record<string, readonly string[]> = {
  anthropic: ['#D97757', '#191919'],
  claude: ['#D97757', '#C15F3C'],
  openai: ['#000000'],
  xai: ['#000000'],
  grok: ['#000000'],
  ollama: ['#000000'],
  moonshot: ['#16191E', '#1783FF'],
  deepseek: ['#4D6BFE'],
  mistral: ['#FA500F', '#FFAF00', '#E10500'],
  qwen: ['#615CED'],
  gemini: ['#4285F4', '#9B72CB', '#D96570'],
  zhipu: ['#3859FF'],
  meta: ['#0866FF', '#0082FB'],
  github: ['#24292F', '#5E6369'],
  opencode: ['#131010', '#656363'],
  nous: ['#000000'],
  pi: ['#000000'],
  llmtr: ['#0F172A', '#DC2626'],
};

/** An image served by OUR upload route, or the SVG logo a provider declared
 *  (C9): a `data:` URL rendered by `<img>`, where no script runs (the daemon
 *  already refused it if it carried one). Anything else (emoji) is drawn as
 *  is. No other scheme: a menu that fetched a third-party address on every
 *  opening would leak the install. */
export function isPicture(icon: string): boolean {
  return icon.startsWith('/api/uploads/') || icon.startsWith('data:image/svg+xml;base64,');
}

/** Clean base64 only: the URL ends up in a CSS `url("…")`, which a quote could close. */
const SVG_DATA_URL = /^data:image\/svg\+xml;base64,([A-Za-z0-9+/]+={0,2})$/;
/** Every paint value of an SVG, as an attribute or a style: `fill`, `stroke`, `stop-color`, `color`. */
const PAINT = /(?:fill|stroke|color)\s*(?:=\s*["']|:)\s*([^"';>}]+)/gi;
const NEUTRAL_PAINT = new Set(['currentcolor', 'none', 'transparent', 'inherit']);

/**
 * True for a provider logo drawn in one colour, `currentColor`, as the ACP
 * registry icons and some C9 logos are. Through `<img>`, `currentColor`
 * resolves to black, invisible on the dark theme; such a logo is painted as a
 * mask instead, so it takes the surrounding text colour. A logo that names a
 * colour of its own (or a gradient) is multi-colour and keeps its colours. The
 * markup is only read here, never put in the DOM.
 */
export function isSingleColourSvg(icon: string): boolean {
  const base64 = SVG_DATA_URL.exec(icon)?.[1];
  if (!base64) return false;
  let svg: string;
  try { svg = atob(base64); } catch { return false; }
  let tinted = false;
  for (const [, raw] of svg.matchAll(PAINT)) {
    const value = (raw ?? '').trim().toLowerCase();
    if (!NEUTRAL_PAINT.has(value)) return false;
    if (value === 'currentcolor') tinted = true;
  }
  return tinted;
}

/**
 * Brand guessed from the model SLUG.
 *
 * Only for aggregators: Ollama Cloud serves kimi, gpt-oss and deepseek under
 * one banner, so the backend's brand says nothing about the model. It also
 * tells the product from its maker: a `grok-4.6` model carries the Grok logo,
 * while its provider carries xAI's. For everything else, `backend.brand` is
 * authoritative.
 */
export function brandOfSlug(slug: string, catalog: BackendCatalog): string | null {
  const value = slug.toLowerCase();
  // The fragments the providers declared (`modelBrands`), served with the catalogue. They name the
  // product, not the house: Anthropic signs the provider on the left, Claude its models on the right.
  return catalog.modelBrands?.find(({ match }) => value.includes(match))?.brand ?? null;
}

/**
 * The logo of a model or a provider, in order of precedence:
 *
 *   1. `icon`: a human's EXPLICIT choice for THIS object (emoji or uploaded
 *      image). Nothing overrides it: it is the only level where someone decided.
 *   2. `brand`: the brand the profile declares for this exact object.
 *   3. `slug`: the guess, which only exists for aggregators; the fragments
 *      come from the catalogue (`modelBrands`), never from here.
 *   4. `fallbackIcon` / `fallbackBrand`: the banner, when the model said
 *      nothing about itself: the models of a hand-added backend thus inherit
 *      the logo it was given.
 *
 * An unknown brand falls back to a badge with the initial, so a model that
 * just appeared at an aggregator can still be shown.
 */
type BrandMarkProps = { brand?: string; slug?: string; icon?: string; fallbackIcon?: string; fallbackBrand?: string; className?: string };

export function BrandMark(props: BrandMarkProps): React.ReactElement {
  // Only a model slug with no brand of its own needs the catalogue to be guessed.
  return props.brand === undefined && props.slug ? <SlugBrandMark {...props} /> : <Logo {...props} guessed={props.brand ?? null} />;
}

function SlugBrandMark(props: BrandMarkProps): React.ReactElement {
  const catalog = useBackendCatalog();
  return <Logo {...props} guessed={props.slug ? brandOfSlug(props.slug, catalog) : null} />;
}

function Logo(
  { guessed, slug, brand, icon, fallbackIcon, fallbackBrand, className }: BrandMarkProps & { guessed: string | null },
): React.ReactElement {
  const picture = icon ?? (guessed ? null : fallbackIcon) ?? null;
  if (picture && isSingleColourSvg(picture)) {
    const mask = `url("${picture}")`;
    return (
      <span
        aria-hidden
        className={cn('inline-block shrink-0 bg-current', className)}
        style={{
          maskImage: mask, WebkitMaskImage: mask,
          maskSize: 'contain', WebkitMaskSize: 'contain',
          maskRepeat: 'no-repeat', WebkitMaskRepeat: 'no-repeat',
          maskPosition: 'center', WebkitMaskPosition: 'center',
        }}
      />
    );
  }
  if (picture && isPicture(picture)) {
    // eslint-disable-next-line @next/next/no-img-element -- a file served by
    // the daemon, of unknown size: `next/image` would require a loader for a
    // thumbnail already shrunk client-side.
    return <img src={picture} alt="" className={cn('shrink-0 rounded-md object-cover', className)} />;
  }
  if (picture) {
    return (
      <span className={cn('grid place-items-center leading-none', className)} aria-hidden>{picture}</span>
    );
  }
  const Icon = BRAND_ICONS[guessed ?? fallbackBrand ?? ''];
  if (!Icon) {
    const initial = (slug ?? brand ?? fallbackBrand ?? '?').trim()[0]?.toUpperCase() ?? '?';
    return (
      <span className={cn('grid place-items-center rounded-md bg-muted font-semibold', className)}>
        {initial}
      </span>
    );
  }
  return <Icon className={cn('shrink-0', className)} />;
}
