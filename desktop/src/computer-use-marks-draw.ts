/**
 * Numbers drawn on a capture, the same on the three systems: the capture comes back from Cua Driver as a PNG,
 * and this reads it, draws each mark's rectangle and number, and writes it again. Only `node:zlib` is used (no
 * image library): the PNG subset Cua produces (8-bit, not interlaced) is all that is read, and anything else
 * answers null so the caller sends the capture without marks rather than a wrong one.
 */
import { crc32, deflateSync, inflateSync } from 'node:zlib';

/** A mark in the pixels of the capture. */
export interface DrawnMark { n: number; x: number; y: number; w: number; h: number }

interface Raster { width: number; height: number; rgba: Uint8Array }

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Samples per pixel by PNG colour type; the palette type (3) is not read. */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
/** Largest capture drawn on: a decoded raster is 4 bytes a pixel. */
const MAX_PIXELS = 40_000_000;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(png: Buffer): Raster | null {
  if (png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) return null;
  let width = 0;
  let height = 0;
  let colour = -1;
  const parts: Buffer[] = [];
  for (let at = 8; at + 8 <= png.length;) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (body.length < length) return null;
    if (type === 'IHDR') {
      if (length < 13 || body[8] !== 8 || body[12] !== 0) return null;
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      colour = body[9]!;
    } else if (type === 'IDAT') parts.push(body);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  const channels = CHANNELS[colour];
  if (!channels || width < 1 || height < 1 || width * height > MAX_PIXELS || parts.length === 0) return null;
  let raw: Buffer;
  try { raw = inflateSync(Buffer.concat(parts)); } catch { return null; }
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return null;
  const rows = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const src = y * (stride + 1) + 1;
    const out = y * stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? rows[out + i - channels]! : 0;
      const up = y > 0 ? rows[out - stride + i]! : 0;
      const upLeft = y > 0 && i >= channels ? rows[out - stride + i - channels]! : 0;
      const v = raw[src + i]!;
      rows[out + i] = (v + (filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, upLeft) : 0)) & 0xff;
    }
    if (filter > 4) return null;
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    const s = p * channels;
    const d = p * 4;
    if (channels <= 2) { rgba[d] = rgba[d + 1] = rgba[d + 2] = rows[s]!; rgba[d + 3] = channels === 2 ? rows[s + 1]! : 255; }
    else { rgba[d] = rows[s]!; rgba[d + 1] = rows[s + 1]!; rgba[d + 2] = rows[s + 2]!; rgba[d + 3] = channels === 4 ? rows[s + 3]! : 255; }
  }
  return { width, height, rgba };
}

function chunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
  return Buffer.concat([head, body, crc]);
}

export function encodePng(image: Raster): Buffer {
  const { width, height, rgba } = image;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Digits on a 3×5 grid, one row per number, the high bit of the three on the left. */
const DIGITS: readonly (readonly number[])[] = [
  [7, 5, 5, 5, 7], [2, 6, 2, 2, 7], [7, 1, 7, 4, 7], [7, 1, 7, 1, 7], [5, 5, 7, 1, 1],
  [7, 4, 7, 1, 7], [7, 4, 7, 5, 7], [7, 1, 1, 1, 1], [7, 5, 7, 5, 7], [7, 5, 7, 1, 7],
];

const BORDER: readonly [number, number, number] = [230, 40, 40];
const INK: readonly [number, number, number] = [255, 255, 255];

function fill(image: Raster, x0: number, y0: number, x1: number, y1: number, [r, g, b]: readonly [number, number, number]): void {
  const left = Math.max(0, Math.floor(x0));
  const top = Math.max(0, Math.floor(y0));
  const right = Math.min(image.width, Math.ceil(x1));
  const bottom = Math.min(image.height, Math.ceil(y1));
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const d = (y * image.width + x) * 4;
      image.rgba[d] = r; image.rgba[d + 1] = g; image.rgba[d + 2] = b; image.rgba[d + 3] = 255;
    }
  }
}

/** The PNG with each mark's rectangle and number drawn on it, or null when the picture cannot be read. */
export function drawMarks(png: Buffer, marks: readonly DrawnMark[]): Buffer | null {
  const image = decodePng(png);
  if (!image) return null;
  // The numbers stay legible on a small capture and do not cover a large one.
  const cell = Math.max(2, Math.round(Math.max(image.width, image.height) / 400));
  const line = Math.max(1, Math.round(cell / 2));
  for (const mark of marks) {
    const { x, y, w, h } = mark;
    fill(image, x, y, x + w, y + line, BORDER);
    fill(image, x, y + h - line, x + w, y + h, BORDER);
    fill(image, x, y, x + line, y + h, BORDER);
    fill(image, x + w - line, y, x + w, y + h, BORDER);
    const digits = String(mark.n).split('').map(Number);
    const width = digits.length * 4 * cell + cell;
    const top = y < 0 ? 0 : y;
    fill(image, x, top, x + width, top + 7 * cell, BORDER);
    digits.forEach((digit, i) => {
      DIGITS[digit]!.forEach((bits, row) => {
        for (let col = 0; col < 3; col++) {
          if (bits & (4 >> col)) fill(image, x + cell + (i * 4 + col) * cell, top + cell + row * cell, x + cell + (i * 4 + col + 1) * cell, top + cell + (row + 1) * cell, INK);
        }
      });
    });
  }
  return encodePng(image);
}
