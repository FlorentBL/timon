/**
 * Square PNG icons drawn from a PNG logo, on the server, with nothing but
 * `node:zlib`: the home-screen icons of a standalone app installed from a
 * phone (`lib/standalone-pwa.ts`). Android asks the manifest for a 192 and a
 * 512 px icon, iOS for a 180 px `apple-touch-icon`, and a logo may measure
 * anything from 16 to 2048 px a side, square or not.
 *
 * The decoder reads every PNG the daemon accepts as a logo (`logo.ts`): each
 * colour type, each bit depth, a palette with its transparency, interlaced or
 * not. The image is scaled in premultiplied alpha (an area average going down,
 * bilinear going up) so a transparent edge never bleeds a dark fringe.
 */
import { crc32, deflateSync, inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Bound on a decoded logo, as the daemon's (`STANDALONE_LOGO_MAX_BYTES` and 2048 px a side). */
const MAX_INPUT_BYTES = 256 * 1024;
const MAX_SIDE = 2048;

/** Straight (not premultiplied) RGBA pixels, row after row. */
export type RgbaImage = { width: number; height: number; rgba: Uint8Array };

type Header = { width: number; height: number; depth: number; colour: number; interlace: number };

/** Samples per pixel of each colour type. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Record<number, readonly number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

/** Adam7 passes: start column, start row, column step, row step. */
const ADAM7: readonly (readonly [number, number, number, number])[] = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
];

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** Undoes the filters of `rows` scanlines of `stride` bytes starting at `at`; the unfiltered bytes. */
function unfilter(data: Buffer, at: number, rows: number, stride: number, bpp: number): { pixels: Uint8Array; next: number } {
  const out = new Uint8Array(rows * stride);
  for (let y = 0; y < rows; y += 1) {
    if (at >= data.length) throw new Error('truncated PNG data');
    const filter = data[at] ?? 0;
    at += 1;
    const row = y * stride;
    const prev = row - stride;
    for (let x = 0; x < stride; x += 1) {
      const raw = data[at + x] ?? 0;
      const left = x >= bpp ? out[row + x - bpp] ?? 0 : 0;
      const up = y > 0 ? out[prev + x] ?? 0 : 0;
      const corner = y > 0 && x >= bpp ? out[prev + x - bpp] ?? 0 : 0;
      let value: number;
      switch (filter) {
        case 0: value = raw; break;
        case 1: value = raw + left; break;
        case 2: value = raw + up; break;
        case 3: value = raw + ((left + up) >> 1); break;
        case 4: value = raw + paeth(left, up, corner); break;
        default: throw new Error('unknown PNG filter');
      }
      out[row + x] = value & 0xff;
    }
    at += stride;
  }
  return { pixels: out, next: at };
}

/** Sample `index` of a row of `depth` bits per sample, scaled to 0–255 (palette indexes left as they are). */
function sampleAt(row: Uint8Array, offset: number, index: number, depth: number, scale: boolean): number {
  if (depth === 8) return row[offset + index] ?? 0;
  if (depth === 16) return row[offset + index * 2] ?? 0;
  const perByte = 8 / depth;
  const byte = row[offset + Math.floor(index / perByte)] ?? 0;
  const shift = 8 - depth * (1 + (index % perByte));
  const value = (byte >> shift) & ((1 << depth) - 1);
  return scale ? Math.round((value * 255) / ((1 << depth) - 1)) : value;
}

/** The raw sample of 16 bits (for a `tRNS` match), or of `depth` bits. */
function rawSampleAt(row: Uint8Array, offset: number, index: number, depth: number): number {
  if (depth === 16) return ((row[offset + index * 2] ?? 0) << 8) | (row[offset + index * 2 + 1] ?? 0);
  return sampleAt(row, offset, index, depth, false);
}

/** Decodes a PNG logo into straight RGBA. Throws on anything that is not a PNG the daemon would accept. */
export function decodePng(bytes: Uint8Array): RgbaImage {
  const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (png.length > MAX_INPUT_BYTES) throw new Error('PNG too large');
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG');
  let header: Header | null = null;
  let palette: Uint8Array | null = null;
  let transparency: Uint8Array | null = null;
  const idat: Buffer[] = [];
  let at = 8;
  while (at + 12 <= png.length) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    if (data.length !== length) throw new Error('truncated PNG chunk');
    if (type === 'IHDR') {
      header = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8] ?? 0, colour: data[9] ?? 0, interlace: data[12] ?? 0 };
    } else if (type === 'PLTE') {
      palette = new Uint8Array(data);
    } else if (type === 'tRNS') {
      transparency = new Uint8Array(data);
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    at += 12 + length;
  }
  if (!header) throw new Error('PNG without header');
  const { width, height, depth, colour, interlace } = header;
  const channels = CHANNELS[colour];
  if (!channels || !DEPTHS[colour]?.includes(depth)) throw new Error('unsupported PNG format');
  if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE) throw new Error('PNG size out of bounds');
  if (colour === 3 && !palette) throw new Error('PNG palette missing');
  if (interlace > 1) throw new Error('unknown PNG interlace');

  const data = inflateSync(Buffer.concat(idat), { maxOutputLength: (width * 8 + 1) * height * 2 + 1024 });
  const bitsPerPixel = channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const rgba = new Uint8Array(width * height * 4);

  const writeRow = (row: Uint8Array, offset: number, count: number, px: (i: number) => number): void => {
    for (let i = 0; i < count; i += 1) {
      const target = px(i) * 4;
      let r: number;
      let g: number;
      let b: number;
      let a = 255;
      if (colour === 3) {
        const index = sampleAt(row, offset, i, depth, false);
        r = palette?.[index * 3] ?? 0;
        g = palette?.[index * 3 + 1] ?? 0;
        b = palette?.[index * 3 + 2] ?? 0;
        a = transparency && index < transparency.length ? transparency[index] ?? 255 : 255;
      } else if (colour === 0 || colour === 4) {
        const step = colour === 4 ? 2 : 1;
        r = g = b = sampleAt(row, offset, i * step, depth, true);
        if (colour === 4) a = sampleAt(row, offset, i * 2 + 1, depth, true);
        else if (transparency && transparency.length >= 2) {
          const key = (transparency[0]! << 8) | transparency[1]!;
          if (rawSampleAt(row, offset, i, depth) === key) a = 0;
        }
      } else {
        const step = colour === 6 ? 4 : 3;
        r = sampleAt(row, offset, i * step, depth, true);
        g = sampleAt(row, offset, i * step + 1, depth, true);
        b = sampleAt(row, offset, i * step + 2, depth, true);
        if (colour === 6) a = sampleAt(row, offset, i * 4 + 3, depth, true);
        else if (transparency && transparency.length >= 6) {
          const key = [0, 1, 2].map((c) => (transparency![c * 2]! << 8) | transparency![c * 2 + 1]!);
          if ([0, 1, 2].every((c) => rawSampleAt(row, offset, i * 3 + c, depth) === key[c])) a = 0;
        }
      }
      rgba[target] = r;
      rgba[target + 1] = g;
      rgba[target + 2] = b;
      rgba[target + 3] = a;
    }
  };

  if (interlace === 0) {
    const stride = Math.ceil((width * bitsPerPixel) / 8);
    const { pixels } = unfilter(data, 0, height, stride, bpp);
    for (let y = 0; y < height; y += 1) writeRow(pixels, y * stride, width, (i) => y * width + i);
  } else {
    let cursor = 0;
    for (const [x0, y0, dx, dy] of ADAM7) {
      const passWidth = Math.ceil((width - x0) / dx);
      const passHeight = Math.ceil((height - y0) / dy);
      if (passWidth <= 0 || passHeight <= 0) continue;
      const stride = Math.ceil((passWidth * bitsPerPixel) / 8);
      const { pixels, next } = unfilter(data, cursor, passHeight, stride, bpp);
      cursor = next;
      for (let py = 0; py < passHeight; py += 1) {
        const y = y0 + py * dy;
        writeRow(pixels, py * stride, passWidth, (i) => y * width + x0 + i * dx);
      }
    }
  }
  return { width, height, rgba };
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** A PNG of straight RGBA pixels. */
export function encodePng(image: RgbaImage): Buffer {
  const { width, height, rgba } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error('invalid PNG size');
  if (rgba.length !== width * height * 4) throw new Error('RGBA buffer does not match the PNG size');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  return Buffer.concat([PNG_SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Premultiplied float RGBA, so averaging never mixes the colour of a transparent pixel in. */
function premultiplied(image: RgbaImage): Float32Array {
  const out = new Float32Array(image.rgba.length);
  for (let i = 0; i < image.rgba.length; i += 4) {
    const a = (image.rgba[i + 3] ?? 0) / 255;
    out[i] = (image.rgba[i] ?? 0) * a;
    out[i + 1] = (image.rgba[i + 1] ?? 0) * a;
    out[i + 2] = (image.rgba[i + 2] ?? 0) * a;
    out[i + 3] = a * 255;
  }
  return out;
}

/** One axis of a resample: for each target index, the source indexes and their weights. */
function axisWeights(from: number, to: number): { index: number; weight: number }[][] {
  const scale = from / to;
  const out: { index: number; weight: number }[][] = [];
  for (let t = 0; t < to; t += 1) {
    if (scale >= 1) {
      // Area average: each target pixel covers `scale` source pixels.
      const start = t * scale;
      const end = start + scale;
      const taps: { index: number; weight: number }[] = [];
      for (let s = Math.floor(start); s < Math.ceil(end); s += 1) {
        const weight = Math.min(end, s + 1) - Math.max(start, s);
        if (weight > 0) taps.push({ index: Math.min(from - 1, s), weight: weight / scale });
      }
      out.push(taps);
    } else {
      // Bilinear: the two nearest source pixels.
      const centre = Math.max(0, Math.min(from - 1, (t + 0.5) * scale - 0.5));
      const left = Math.floor(centre);
      const right = Math.min(from - 1, left + 1);
      const frac = centre - left;
      out.push(right === left ? [{ index: left, weight: 1 }] : [{ index: left, weight: 1 - frac }, { index: right, weight: frac }]);
    }
  }
  return out;
}

/** `image` scaled to `width` × `height`, in premultiplied float RGBA. */
function resample(image: RgbaImage, width: number, height: number): Float32Array {
  const source = premultiplied(image);
  const columns = axisWeights(image.width, width);
  const rows = axisWeights(image.height, height);
  // Horizontal pass, then vertical: separable, so the cost stays linear in each side.
  const across = new Float32Array(width * image.height * 4);
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const target = (y * width + x) * 4;
      for (const { index, weight } of columns[x] ?? []) {
        const from = (y * image.width + index) * 4;
        for (let c = 0; c < 4; c += 1) across[target + c] = (across[target + c] ?? 0) + (source[from + c] ?? 0) * weight;
      }
    }
  }
  const out = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (const { index, weight } of rows[y] ?? []) {
      for (let x = 0; x < width; x += 1) {
        const target = (y * width + x) * 4;
        const from = (index * width + x) * 4;
        for (let c = 0; c < 4; c += 1) out[target + c] = (out[target + c] ?? 0) + (across[from + c] ?? 0) * weight;
      }
    }
  }
  return out;
}

export type IconLayout = {
  /** Edge of the square icon, in pixels. */
  size: number;
  /** Share of the edge left empty on each side: `0.1` keeps a maskable icon's logo inside its safe circle. */
  inset?: number;
  /** A `#rrggbb` the logo is laid on; transparent when absent. */
  background?: string;
};

function rgbOf(hex: string): [number, number, number] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!match) throw new Error('invalid colour');
  return [Number.parseInt(match[1]!, 16), Number.parseInt(match[2]!, 16), Number.parseInt(match[3]!, 16)];
}

/** A square icon of `layout.size` px: the logo contained and centred, on its background. */
export function squareIcon(logo: RgbaImage, layout: IconLayout): RgbaImage {
  const { size } = layout;
  if (!Number.isInteger(size) || size < 1 || size > MAX_SIDE) throw new Error('invalid icon size');
  const box = Math.max(1, Math.round(size * (1 - 2 * (layout.inset ?? 0))));
  const ratio = Math.min(box / logo.width, box / logo.height);
  const width = Math.max(1, Math.round(logo.width * ratio));
  const height = Math.max(1, Math.round(logo.height * ratio));
  const left = Math.floor((size - width) / 2);
  const top = Math.floor((size - height) / 2);
  const scaled = resample(logo, width, height);
  const back = layout.background ? rgbOf(layout.background) : null;
  const rgba = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    if (!back) continue;
    rgba[i * 4] = back[0];
    rgba[i * 4 + 1] = back[1];
    rgba[i * 4 + 2] = back[2];
    rgba[i * 4 + 3] = 255;
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = (y * width + x) * 4;
      const to = ((top + y) * size + left + x) * 4;
      const alpha = Math.min(255, Math.max(0, scaled[from + 3] ?? 0)) / 255;
      // Source over destination, in premultiplied terms.
      const destAlpha = (rgba[to + 3] ?? 0) / 255;
      const outAlpha = alpha + destAlpha * (1 - alpha);
      for (let c = 0; c < 3; c += 1) {
        const premul = (scaled[from + c] ?? 0) + (rgba[to + c] ?? 0) * destAlpha * (1 - alpha);
        rgba[to + c] = outAlpha > 0 ? Math.min(255, Math.max(0, Math.round(premul / outAlpha))) : 0;
      }
      rgba[to + 3] = Math.round(outAlpha * 255);
    }
  }
  return { width: size, height: size, rgba };
}
