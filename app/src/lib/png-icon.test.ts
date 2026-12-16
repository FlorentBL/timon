/**
 * The PNG icons of a standalone app on a phone: every PNG the daemon accepts
 * as a logo decodes, and the square icons come out at their size, centred,
 * on their plate.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { decodePng, encodePng, squareIcon, type RgbaImage } from './png-icon';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** A PNG from already packed scanlines (filter bytes included). */
function rawPng(width: number, height: number, depth: number, colour: number, scanlines: Buffer, extra: Buffer[] = [], interlace = 0): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = depth;
  ihdr[9] = colour;
  ihdr[12] = interlace;
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), ...extra, chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0))]);
}

function pixel(image: RgbaImage, x: number, y: number): number[] {
  const at = (y * image.width + x) * 4;
  return [...image.rgba.subarray(at, at + 4)];
}

function solid(width: number, height: number, rgba: [number, number, number, number]): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set(rgba, i * 4);
  return { width, height, rgba: data };
}

test('an encoded image decodes back to the same pixels', () => {
  const image: RgbaImage = { width: 3, height: 2, rgba: new Uint8Array([
    255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0,
    10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120,
  ]) };
  const back = decodePng(encodePng(image));
  assert.equal(back.width, 3);
  assert.equal(back.height, 2);
  assert.deepEqual([...back.rgba], [...image.rgba]);
});

test('every filter type is undone', () => {
  // 2×5 RGB, one row per filter (0 none, 1 sub, 2 up, 3 average, 4 Paeth), all encoding the same grey ramp.
  const rows: number[][] = [];
  const target = [[10, 10, 10, 20, 20, 20]];
  rows.push([0, 10, 10, 10, 20, 20, 20]);
  rows.push([1, 10, 10, 10, 10, 10, 10]);
  rows.push([2, 0, 0, 0, 0, 0, 0]);
  rows.push([3, 5, 5, 5, 5, 5, 5]); // left 0 → (0+10)>>1 = 5, +5 = 10; then (10+20)>>1 = 15, +5 = 20
  rows.push([4, 0, 0, 0, 0, 0, 0]); // Paeth(0, 10, 0) = 10; Paeth(10, 20, 10) = 20
  const image = decodePng(rawPng(2, 5, 8, 2, Buffer.from(rows.flat())));
  for (let y = 0; y < 5; y += 1) {
    assert.deepEqual([...pixel(image, 0, y).slice(0, 3), ...pixel(image, 1, y).slice(0, 3)], target[0], `row ${y}`);
  }
});

test('a palette with transparency and a low bit depth decodes', () => {
  const plte = chunk('PLTE', Buffer.from([255, 0, 0, 0, 0, 255]));
  const trns = chunk('tRNS', Buffer.from([0]));
  // 4 pixels at 1 bit: 0 1 1 0 → 0b0110_0000.
  const image = decodePng(rawPng(4, 1, 1, 3, Buffer.from([0, 0b0110_0000]), [plte, trns]));
  assert.deepEqual(pixel(image, 0, 0), [255, 0, 0, 0]);
  assert.deepEqual(pixel(image, 1, 0), [0, 0, 255, 255]);
});

test('grey with alpha and 16-bit RGB decode', () => {
  const grey = decodePng(rawPng(1, 1, 8, 4, Buffer.from([0, 200, 100])));
  assert.deepEqual(pixel(grey, 0, 0), [200, 200, 200, 100]);
  const deep = decodePng(rawPng(1, 1, 16, 2, Buffer.from([0, 0xff, 0xff, 0x80, 0x00, 0x00, 0x10])));
  assert.deepEqual(pixel(deep, 0, 0), [255, 128, 0, 255]);
});

test('an interlaced (Adam7) PNG decodes', () => {
  const width = 5;
  const height = 5;
  const colour = (x: number, y: number): number[] => [x * 40, y * 40, 100, 255];
  const passes: [number, number, number, number][] = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
  const bytes: number[] = [];
  for (const [x0, y0, dx, dy] of passes) {
    for (let y = y0; y < height; y += dy) {
      const row: number[] = [];
      for (let x = x0; x < width; x += dx) row.push(...colour(x, y));
      if (row.length) bytes.push(0, ...row);
    }
  }
  const image = decodePng(rawPng(width, height, 8, 6, Buffer.from(bytes), [], 1));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) assert.deepEqual(pixel(image, x, y), colour(x, y), `pixel ${x},${y}`);
  }
});

test('what is not a PNG, or too large a side, is refused', () => {
  assert.throws(() => decodePng(Buffer.from('<svg/>')));
  assert.throws(() => decodePng(rawPng(4096, 1, 8, 6, Buffer.alloc(0))));
});

test('a square icon contains the logo, centred, at its size', () => {
  const logo = solid(40, 20, [0, 128, 255, 255]);
  const icon = squareIcon(logo, { size: 192 });
  assert.equal(icon.width, 192);
  assert.equal(icon.height, 192);
  assert.deepEqual(pixel(icon, 96, 96), [0, 128, 255, 255], 'the logo fills the middle');
  assert.equal(pixel(icon, 96, 5)[3], 0, 'a wide logo leaves the top transparent');
});

test('a maskable icon keeps its logo inside the safe area, on the plate', () => {
  const icon = squareIcon(solid(16, 16, [255, 0, 0, 255]), { size: 512, inset: 0.1, background: '#ffffff' });
  assert.deepEqual(pixel(icon, 10, 10), [255, 255, 255, 255], 'the corner is the plate');
  assert.deepEqual(pixel(icon, 256, 256), [255, 0, 0, 255], 'the centre is the logo');
  assert.deepEqual(pixel(icon, 40, 256), [255, 255, 255, 255], 'the inset stays empty');
});

test('a half-transparent logo blends on the plate without a dark fringe', () => {
  const icon = squareIcon(solid(4, 4, [0, 0, 0, 0]), { size: 8, background: '#ffffff' });
  assert.deepEqual(pixel(icon, 4, 4), [255, 255, 255, 255]);
  const half = squareIcon(solid(4, 4, [0, 0, 255, 128]), { size: 64, background: '#ffffff' });
  const [r, g, b, a] = pixel(half, 32, 32);
  assert.equal(a, 255);
  assert.ok(b === 255 && r! > 120 && r! < 135 && g === r, `a 50 % blue on white is light blue, got ${[r, g, b]}`);
});
