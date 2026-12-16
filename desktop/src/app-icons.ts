/**
 * The icons of a standalone app's launchers, drawn from its logo.
 *
 * The logo (a PNG or an SVG `data:` URL, checked by the daemon) is rasterised
 * by the shell at every size a system asks for (`Rasterize`, a hidden window in
 * `app-install-electron.ts`); this module holds what needs no Electron: the
 * sizes, the PNG, ICO and ICNS containers, and the fallbacks. Each container is
 * simple binary, written here rather than taken from a dependency: the ICO and
 * the ICNS both carry the PNGs as they are.
 *
 * Fallbacks, in order: the logo; a coloured disc with the initial of the name,
 * still rasterised by the shell; and when the shell cannot rasterise at all, the
 * same disc without its letter, drawn pixel by pixel here.
 */
import { crc32, deflateSync } from 'node:zlib';

/** Every size drawn: from the smallest menu icon to the 1024 px of a macOS Retina Dock. */
export const ICON_SIZES = Object.freeze([16, 24, 32, 48, 64, 128, 256, 512, 1024] as const);

/** The `hicolor` sizes a Linux launcher gets (`<size>x<size>/apps`). */
export const LINUX_ICON_SIZES = Object.freeze([16, 24, 32, 48, 64, 128, 256, 512] as const);

/** The images of a Windows `.ico`: Explorer and the taskbar pick from 16 to 256. */
export const ICO_SIZES = Object.freeze([16, 24, 32, 48, 64, 128, 256] as const);

/**
 * The PNG entries of a macOS `.icns` and their edge in pixels: `@1x` types,
 * then the `@2x` ones. The macOS launcher reuses this set as its own.
 */
export const ICNS_ENTRIES: readonly (readonly [type: string, size: number])[] = Object.freeze([
  ['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512],
  ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512], ['ic10', 1024],
] as const);

/** A set of square PNGs by edge. */
export type IconSet = ReadonlyMap<number, Buffer>;

/** Draws `dataUrl` (a PNG or an SVG) as one square PNG per size; rejects when it cannot. */
export type Rasterize = (dataUrl: string, sizes: readonly number[]) => Promise<Map<number, Buffer>>;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Bound on a logo the shell accepts to draw, as the daemon's (`standalone-apps/logo.ts`). */
export const LOGO_MAX_BYTES = 256 * 1024;

/** Width and height of a PNG, or `null` when `bytes` is not one. */
export function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** A PNG of `width` × `height` pixels from straight RGBA bytes, row after row. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error('invalid PNG size');
  if (rgba.length !== width * height * 4) throw new Error('RGBA buffer does not match the PNG size');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    // Filter byte 0 (none) leads each row.
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** The chunks of a PNG, `null` when they do not add up to the file. */
function pngChunks(png: Buffer): { type: string; start: number; data: Buffer }[] | null {
  if (!pngSize(png)) return null;
  const out: { type: string; start: number; data: Buffer }[] = [];
  let at = 8;
  while (at + 12 <= png.length) {
    const length = png.readUInt32BE(at);
    const end = at + 12 + length;
    if (end > png.length) return null;
    const type = png.toString('latin1', at + 4, at + 8);
    out.push({ type, start: at, data: png.subarray(at + 8, at + 8 + length) });
    at = end;
    if (type === 'IEND') return at === png.length ? out : null;
  }
  return null;
}

/** `png` with a `tEXt` chunk `key` = `value` right after its header: how a launcher's icon carries its app id. */
export function withPngText(png: Buffer, key: string, value: string): Buffer {
  if (!/^[\x20-\x7e]{1,79}$/.test(key) || !/^[\x20-\x7e]*$/.test(value)) throw new Error('PNG text must be printable ASCII');
  const chunks = pngChunks(png);
  if (!chunks) throw new Error('not a PNG');
  const afterHeader = 8 + 12 + 13;
  return Buffer.concat([png.subarray(0, afterHeader), chunk('tEXt', Buffer.from(`${key}\0${value}`, 'latin1')), png.subarray(afterHeader)]);
}

/** The value of the `tEXt` chunk `key`, or `null`. */
export function pngTextValue(png: Buffer, key: string): string | null {
  for (const { type, data } of pngChunks(png) ?? []) {
    if (type !== 'tEXt') continue;
    const nul = data.indexOf(0);
    if (nul > 0 && data.toString('latin1', 0, nul) === key) return data.toString('latin1', nul + 1);
  }
  return null;
}

/** Entries of a set, in `sizes` order, each checked to be a square PNG of its size. */
function entriesOf(set: IconSet, sizes: readonly number[]): { size: number; png: Buffer }[] {
  return sizes.map((size) => {
    const png = set.get(size);
    const dims = png ? pngSize(png) : null;
    if (!png || !dims || dims.width !== size || dims.height !== size) throw new Error(`missing ${size} px icon`);
    return { size, png };
  });
}

/** A Windows `.ico` holding the PNGs of `ICO_SIZES` (PNG images inside an ICO: Windows Vista and later). */
export function encodeIco(set: IconSet, sizes: readonly number[] = ICO_SIZES): Buffer {
  const entries = entriesOf(set, sizes);
  const header = Buffer.alloc(6 + 16 * entries.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);
  let offset = header.length;
  entries.forEach(({ size, png }, index) => {
    const at = 6 + index * 16;
    // 0 stands for 256: the field is one byte.
    header[at] = size >= 256 ? 0 : size;
    header[at + 1] = size >= 256 ? 0 : size;
    header.writeUInt16LE(1, at + 4); // planes
    header.writeUInt16LE(32, at + 6); // bits per pixel
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...entries.map((entry) => entry.png)]);
}

/** A macOS `.icns` holding the PNGs of `ICNS_ENTRIES`. */
export function encodeIcns(set: IconSet): Buffer {
  const parts = ICNS_ENTRIES.map(([type, size]) => {
    const [{ png }] = entriesOf(set, [size]) as [{ size: number; png: Buffer }];
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([head, png]);
  });
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'latin1');
  head.writeUInt32BE(8 + parts.reduce((sum, part) => sum + part.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

/** Colours of the fallback disc: saturated enough to tell apps apart, dark enough for a white letter. */
export const BADGE_COLOURS = Object.freeze(['#2563eb', '#7c3aed', '#c026d3', '#db2777', '#dc2626', '#ea580c', '#16a34a', '#0d9488', '#0891b2', '#4f46e5']);

/** The disc's colour: drawn from the app's id, so an app keeps it across renames. */
export function badgeColour(id: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i += 1) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return BADGE_COLOURS[hash % BADGE_COLOURS.length] ?? '#2563eb';
}

/** The first character of a name as a person reads it (a whole emoji, a letter and its accent), upper-cased. */
export function initialOf(name: string): string {
  const trimmed = name.trim();
  const first = new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(trimmed)[Symbol.iterator]().next();
  return first.done ? '?' : first.value.segment.toLocaleUpperCase();
}

const XML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

/** The fallback icon: a coloured disc with the initial of the name, as an SVG. */
export function badgeSvg(name: string, id: string): string {
  const letter = initialOf(name).replace(/[&<>"']/g, (c) => XML_ESCAPES[c] ?? c);
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">'
    + `<circle cx="512" cy="512" r="448" fill="${badgeColour(id)}"/>`
    + '<text x="512" y="512" text-anchor="middle" dominant-baseline="central" fill="#ffffff" font-size="520" font-weight="600"'
    + ` font-family="system-ui, -apple-system, 'Segoe UI', Ubuntu, Cantarell, 'Noto Sans', sans-serif">${letter}</text></svg>`;
}

export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

/** The disc alone, `size` pixels a side, drawn here: what is left when the shell cannot rasterise. */
export function discPng(size: number, colour: string): Buffer {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour);
  if (!match) throw new Error('invalid colour');
  const [r, g, b] = [match[1], match[2], match[3]].map((hex) => Number.parseInt(hex ?? '0', 16)) as [number, number, number];
  const rgba = new Uint8Array(size * size * 4);
  const centre = size / 2;
  const radius = size * (448 / 1024);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot(x + 0.5 - centre, y + 0.5 - centre);
      // One pixel of antialiasing on the edge.
      const coverage = Math.min(1, Math.max(0, radius - distance + 0.5));
      const at = (y * size + x) * 4;
      rgba[at] = r;
      rgba[at + 1] = g;
      rgba[at + 2] = b;
      rgba[at + 3] = Math.round(coverage * 255);
    }
  }
  return encodePng(size, size, rgba);
}

const LOGO_RE = /^data:image\/(png|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * Whether the shell draws `logo`: a PNG or SVG `data:` URL within the
 * daemon's bound. The daemon checked it in full; the shell, which does not
 * take the daemon's word for what it writes on the system, checks its shape.
 * The window that draws it loads it in an `<img>`, where an SVG runs no
 * script and fetches nothing.
 */
export function drawableLogo(logo: string | null): boolean {
  if (!logo || logo.length > Math.ceil(LOGO_MAX_BYTES / 3) * 4 + 64) return false;
  const match = LOGO_RE.exec(logo);
  if (!match?.[1] || !match[2]) return false;
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length === 0 || bytes.length > LOGO_MAX_BYTES) return false;
  if (match[1] === 'png') return pngSize(bytes) !== null;
  return /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(bytes.toString('utf8'));
}

/** What an app's icons were drawn from. */
export type IconSource = 'logo' | 'badge' | 'disc';

async function drawn(rasterize: Rasterize, dataUrl: string, sizes: readonly number[]): Promise<Map<number, Buffer> | null> {
  try {
    const set = await rasterize(dataUrl, sizes);
    entriesOf(set, sizes);
    return set;
  } catch {
    return null;
  }
}

/** Every size of an app's icon: from its logo, else the disc with its initial, else the bare disc. */
export async function buildIconSet(
  app: { id: string; name: string; logo: string | null },
  rasterize: Rasterize,
  sizes: readonly number[] = ICON_SIZES,
): Promise<{ set: IconSet; source: IconSource }> {
  if (app.logo && drawableLogo(app.logo)) {
    const set = await drawn(rasterize, app.logo, sizes);
    if (set) return { set, source: 'logo' };
  }
  const badge = await drawn(rasterize, svgDataUrl(badgeSvg(app.name, app.id)), sizes);
  if (badge) return { set: badge, source: 'badge' };
  const colour = badgeColour(app.id);
  return { set: new Map(sizes.map((size) => [size, discPng(size, colour)])), source: 'disc' };
}
