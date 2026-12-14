import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import {
  ICNS_ENTRIES, ICO_SIZES, ICON_SIZES, badgeColour, badgeSvg, buildIconSet, discPng, drawableLogo, encodeIcns, encodeIco,
  encodePng, initialOf, pngSize, pngTextValue, svgDataUrl, withPngText, type Rasterize,
} from './app-icons.js';

const ID = 'app_0123456789abcdef';

function solid(size: number): Buffer {
  return encodePng(size, size, new Uint8Array(size * size * 4).fill(200));
}

function fullSet(sizes: readonly number[] = ICON_SIZES): Map<number, Buffer> {
  return new Map(sizes.map((size) => [size, solid(size)]));
}

test('encodePng writes a PNG whose header and pixels read back', () => {
  const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 1, 2, 3, 4]);
  const png = encodePng(2, 2, rgba);
  assert.deepEqual(pngSize(png), { width: 2, height: 2 });
  // IDAT starts after the signature (8) and the IHDR chunk (25).
  const idatLength = png.readUInt32BE(33);
  assert.equal(png.toString('latin1', 37, 41), 'IDAT');
  const raw = inflateSync(png.subarray(41, 41 + idatLength));
  assert.deepEqual([...raw], [0, ...rgba.subarray(0, 8), 0, ...rgba.subarray(8)]);
  assert.equal(png.toString('latin1', png.length - 8, png.length - 4), 'IEND');
  assert.throws(() => encodePng(2, 2, new Uint8Array(3)), /does not match/);
  assert.throws(() => encodePng(0, 2, new Uint8Array(0)), /invalid PNG size/);
});

test('a PNG carries its app id in a text chunk, and nothing else answers for it', () => {
  const tagged = withPngText(solid(16), 'Timon-App', ID);
  assert.deepEqual(pngSize(tagged), { width: 16, height: 16 });
  assert.equal(pngTextValue(tagged, 'Timon-App'), ID);
  assert.equal(pngTextValue(tagged, 'Other'), null);
  assert.equal(pngTextValue(solid(16), 'Timon-App'), null);
  assert.equal(pngTextValue(Buffer.from('not a png'), 'Timon-App'), null);
  // A truncated file is not read past its end.
  assert.equal(pngTextValue(tagged.subarray(0, tagged.length - 5), 'Timon-App'), null);
  assert.throws(() => withPngText(solid(16), 'Timon-App', 'line\nbreak'), /printable ASCII/);
});

test('the ICO holds one PNG per Windows size, 256 written as 0', () => {
  const ico = encodeIco(fullSet());
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), ICO_SIZES.length);
  ICO_SIZES.forEach((size, index) => {
    const at = 6 + index * 16;
    assert.equal(ico[at], size === 256 ? 0 : size);
    assert.equal(ico.readUInt16LE(at + 6), 32);
    const length = ico.readUInt32LE(at + 8);
    const offset = ico.readUInt32LE(at + 12);
    assert.deepEqual(pngSize(ico.subarray(offset, offset + length)), { width: size, height: size });
  });
  assert.throws(() => encodeIco(new Map([[16, solid(16)]])), /missing 24 px icon/);
  // A PNG of the wrong size never stands for another.
  assert.throws(() => encodeIco(new Map([...fullSet(), [48, solid(32)]])), /missing 48 px icon/);
});

test('the ICNS holds the PNG entries macOS reads, each length counting its header', () => {
  const icns = encodeIcns(fullSet());
  assert.equal(icns.toString('latin1', 0, 4), 'icns');
  assert.equal(icns.readUInt32BE(4), icns.length);
  let at = 8;
  for (const [type, size] of ICNS_ENTRIES) {
    assert.equal(icns.toString('latin1', at, at + 4), type);
    const length = icns.readUInt32BE(at + 4);
    assert.deepEqual(pngSize(icns.subarray(at + 8, at + length)), { width: size, height: size });
    at += length;
  }
  assert.equal(at, icns.length);
});

test('the fallback disc keeps its colour across renames and shows the first character as read', () => {
  assert.equal(badgeColour(ID), badgeColour(ID));
  assert.match(badgeColour(ID), /^#[0-9a-f]{6}$/);
  assert.equal(initialOf('mail'), 'M');
  assert.equal(initialOf(`${String.fromCodePoint(0x65, 0x301)}cole`), String.fromCodePoint(0x45, 0x301));
  assert.equal(initialOf(String.fromCodePoint(0x1f469, 0x200d, 0x1f4bb) + ' dev'), String.fromCodePoint(0x1f469, 0x200d, 0x1f4bb));
  const svg = badgeSvg('<b>&', ID);
  assert.match(svg, />&lt;<\/text><\/svg>$/);
  assert.ok(!svg.includes('<b>'));
  assert.ok(svg.includes(badgeColour(ID)));
});

test('the bare disc is a square PNG, transparent in its corners and opaque in its centre', () => {
  const png = discPng(32, '#2563eb');
  assert.deepEqual(pngSize(png), { width: 32, height: 32 });
  const raw = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  const alpha = (x: number, y: number) => raw[y * (32 * 4 + 1) + 1 + x * 4 + 3];
  assert.equal(alpha(0, 0), 0);
  assert.equal(alpha(16, 16), 255);
  assert.throws(() => discPng(16, 'blue'), /invalid colour/);
});

test('only a PNG or SVG data URL within the bound is handed to the window that draws it', () => {
  const png = `data:image/png;base64,${solid(16).toString('base64')}`;
  assert.equal(drawableLogo(png), true);
  assert.equal(drawableLogo(svgDataUrl('<svg xmlns="http://www.w3.org/2000/svg"/>')), true);
  assert.equal(drawableLogo(null), false);
  assert.equal(drawableLogo('https://example.com/logo.png'), false);
  assert.equal(drawableLogo('data:image/gif;base64,R0lGODlh'), false);
  assert.equal(drawableLogo(`data:image/png;base64,${Buffer.from('not a png at all, really not').toString('base64')}`), false);
  assert.equal(drawableLogo(svgDataUrl('<html><svg/></html>')), false);
  assert.equal(drawableLogo(svgDataUrl(`<svg>${'x'.repeat(256 * 1024)}</svg>`)), false);
});

test('the icon set comes from the logo, else the disc with its letter, else the bare disc', async () => {
  const logo = svgDataUrl('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const asked: string[] = [];
  const good: Rasterize = async (url, sizes) => { asked.push(url); return fullSet(sizes); };
  assert.equal((await buildIconSet({ id: ID, name: 'Mail', logo }, good)).source, 'logo');
  assert.deepEqual(asked, [logo]);

  asked.length = 0;
  const logoFails: Rasterize = async (url, sizes) => {
    asked.push(url);
    if (url === logo) throw new Error('broken svg');
    return fullSet(sizes);
  };
  const badge = await buildIconSet({ id: ID, name: 'Mail', logo }, logoFails);
  assert.equal(badge.source, 'badge');
  assert.equal(asked[1], svgDataUrl(badgeSvg('Mail', ID)));

  // A rasteriser that answers with the wrong sizes is a failure too.
  const wrong: Rasterize = async (_url, sizes) => new Map(sizes.map((size) => [size, solid(8)]));
  const disc = await buildIconSet({ id: ID, name: 'Mail', logo: null }, wrong);
  assert.equal(disc.source, 'disc');
  for (const size of ICON_SIZES) assert.deepEqual(pngSize(disc.set.get(size) as Buffer), { width: size, height: size });

  // A logo the shell will not draw is never handed to the rasteriser.
  asked.length = 0;
  await buildIconSet({ id: ID, name: 'Mail', logo: 'data:text/html;base64,PGh0bWw+' }, good);
  assert.deepEqual(asked, [svgDataUrl(badgeSvg('Mail', ID))]);
});
