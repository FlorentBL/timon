/**
 * The logo of a standalone app: a PNG or an SVG carried as a `data:` URL,
 * bounded, and checked before it is stored. The desktop draws the app's icon
 * from it on every system and the web client shows it in an `<img>`; the
 * daemon keeps nothing it has not read.
 *
 * An SVG is text that can carry script, external references and entity
 * expansion: only a drawing passes (no `<script>`, no event attribute, no
 * `<foreignObject>`, no DOCTYPE or entity, no reference outside the document).
 * A PNG must carry its signature and a header whose size is a plausible icon.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';

/** Bound on the decoded logo: an icon, not a picture. */
export const STANDALONE_LOGO_MAX_BYTES = 256 * 1024;

/** Bound on the `data:` URL as received, its base64 included. */
export const STANDALONE_LOGO_MAX_CHARS = Math.ceil(STANDALONE_LOGO_MAX_BYTES / 3) * 4 + 64;

/** Sides of a PNG logo, in pixels. */
const PNG_SIDE = Object.freeze({ min: 16, max: 2048 });

const DATA_URL_RE = /^data:image\/(png|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** What an SVG logo may not hold: script, events, foreign content, entities, references out of the document. */
const SVG_REFUSED: readonly { re: RegExp; why: string }[] = [
  { re: /<!DOCTYPE|<!ENTITY/i, why: 'a DOCTYPE or an entity' },
  { re: /<\s*(script|foreignObject|iframe|embed|object|audio|video|handler|listener)\b/i, why: 'an element that runs or embeds content' },
  { re: /\son[a-z]+\s*=/i, why: 'an event attribute' },
  { re: /javascript:/i, why: 'a script address' },
  { re: /(?:xlink:)?href\s*=\s*["']\s*(?!#)/i, why: 'a reference outside the document' },
  { re: /url\(\s*['"]?\s*(?!#)/i, why: 'a reference outside the document' },
  // An animation (`<set>`, `<animate>`) rewrites a reference after the checks: its target and value never show as `href="…"`.
  { re: /attributeName\s*=\s*["']\s*(?:[\w-]+:)?href\b/i, why: 'a reference outside the document' },
  // `image-set("https://…")` loads an address without `url(`.
  { re: /image-set\s*\(/i, why: 'a reference outside the document' },
  { re: /@import/i, why: 'a stylesheet import' },
];

/** Why `bytes` cannot be a logo of `type`, or `null`. */
export function logoBytesProblem(type: 'png' | 'svg', bytes: Buffer): string | null {
  if (bytes.length === 0) return 'the logo is empty';
  if (bytes.length > STANDALONE_LOGO_MAX_BYTES) return `the logo is larger than ${STANDALONE_LOGO_MAX_BYTES / 1024} KiB`;
  if (type === 'png') {
    if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('latin1', 12, 16) !== 'IHDR') {
      return 'the logo is not a PNG';
    }
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width < PNG_SIDE.min || height < PNG_SIDE.min || width > PNG_SIDE.max || height > PNG_SIDE.max) {
      return `the PNG logo must measure between ${PNG_SIDE.min} and ${PNG_SIDE.max} pixels a side`;
    }
    return null;
  }
  let text: string;
  try {
    // `fatal`: a lenient decode would swap bad bytes for U+FFFD and hide what the file holds.
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return 'the SVG logo is not UTF-8 text';
  }
  if (!/^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) return 'the logo is not an SVG';
  const refused = SVG_REFUSED.find(({ re }) => re.test(text));
  return refused ? `the SVG logo holds ${refused.why}` : null;
}

/** Why `value` cannot be a logo, or `null`: a `data:image/png` or `data:image/svg+xml` URL in base64, checked. */
export function logoDataUrlProblem(value: string): string | null {
  if (value.length > STANDALONE_LOGO_MAX_CHARS) return `the logo is larger than ${STANDALONE_LOGO_MAX_BYTES / 1024} KiB`;
  const match = DATA_URL_RE.exec(value);
  if (!match?.[1] || !match[2]) return 'the logo must be a data:image/png or data:image/svg+xml URL in base64';
  return logoBytesProblem(match[1] === 'png' ? 'png' : 'svg', Buffer.from(match[2], 'base64'));
}

/**
 * The `standalone.icon` of a plugin as a logo, or `null` when it cannot be one
 * (missing, out of the package once links are resolved, too large, or refused
 * by the checks above). What an app wears until a person picks another.
 */
export function pluginIconLogo(dir: string, icon: string): string | null {
  const type = icon.toLowerCase().endsWith('.png') ? 'png' : 'svg';
  try {
    const root = realpathSync(dir);
    const real = realpathSync(resolve(dir, icon));
    const st = statSync(real);
    if (!real.startsWith(root + sep) || !st.isFile() || st.size > STANDALONE_LOGO_MAX_BYTES) return null;
    const bytes = readFileSync(real);
    if (logoBytesProblem(type, bytes)) return null;
    return `data:image/${type === 'png' ? 'png' : 'svg+xml'};base64,${bytes.toString('base64')}`;
  } catch {
    return null;
  }
}
