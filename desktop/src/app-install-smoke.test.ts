/**
 * The launchers' icons drawn by a real Electron, headless: an SVG with only a
 * viewBox fills its square, a wide PNG is contained and centred, the fallback
 * disc carries its colour, and on Linux a whole install lands in a temporary
 * XDG data folder with the logo's icons. Opt-in, like every Electron smoke.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';
import { smokeArgs, smokeElectron, smokeEnv } from './electron-binary.fixture.js';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const MODULES = ['app-icons.ts', 'app-install-format.ts', 'app-install.ts', 'app-install-electron.ts'];

const SMOKE = `
import { app, nativeImage } from 'electron';
import { readFileSync, existsSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { rasterizeInHiddenWindow, createAppInstaller } from './app-install-electron.js';
import { badgeColour, badgeSvg, encodePng, svgDataUrl, pngTextValue } from './app-icons.js';
const fail = (e) => { writeSync(2, (e && e.stack || String(e)) + '\\n'); app.exit(1); };
process.on('uncaughtException', fail); process.on('unhandledRejection', fail);
app.on('window-all-closed', () => {});
app.setPath('userData', join(process.env.TIMON_HOME, 'shell'));
const ID = 'app_0123456789abcdef';
// RGBA of pixel (x, y): toBitmap is BGRA.
const pixel = (png, x, y) => {
  const image = nativeImage.createFromBuffer(png);
  const { width } = image.getSize();
  const bitmap = image.toBitmap();
  const at = (y * width + x) * 4;
  return [bitmap[at + 2], bitmap[at + 1], bitmap[at], bitmap[at + 3]];
};
app.whenReady().then(async () => {
  const out = {};
  const square = svgDataUrl('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#ff0000"/></svg>');
  const drawn = await rasterizeInHiddenWindow(square, [16, 1024]);
  out.square = [16, 1024].map((size) => ({ size: nativeImage.createFromBuffer(drawn.get(size)).getSize(), corner: pixel(drawn.get(size), 0, 0), centre: pixel(drawn.get(size), size / 2, size / 2) }));
  // A wide PNG, 64 x 32, opaque blue: contained in its square, transparent above and below.
  const wide = encodePng(64, 32, new Uint8Array(64 * 32 * 4).map((_, i) => [0, 0, 255, 255][i % 4]));
  const wideDrawn = await rasterizeInHiddenWindow('data:image/png;base64,' + wide.toString('base64'), [32]);
  out.wide = { top: pixel(wideDrawn.get(32), 16, 2), middle: pixel(wideDrawn.get(32), 16, 16) };
  const badge = await rasterizeInHiddenWindow(svgDataUrl(badgeSvg('mail', ID)), [64]);
  out.badge = { colour: badgeColour(ID), centreLeft: pixel(badge.get(64), 12, 32), corner: pixel(badge.get(64), 0, 0) };
  out.refused = await rasterizeInHiddenWindow('data:text/html;base64,PGgxPg==', [16]).then(() => 'drawn', (e) => e.message);
  if (process.platform === 'linux') {
    const installer = createAppInstaller({ refreshCaches: async () => {} });
    const result = await installer.install({ id: ID, name: 'Smoke Mail', logo: square });
    const data = process.env.XDG_DATA_HOME;
    const entry = join(data, 'applications', 'timon-app-' + ID + '.desktop');
    const icon = readFileSync(join(data, 'icons', 'hicolor', '256x256', 'apps', 'timon-app-' + ID + '.png'));
    out.install = { source: result.iconSource, files: result.files.length, entry: readFileSync(entry, 'utf8'), iconId: pngTextValue(icon, 'Timon-App'), iconCentre: pixel(icon, 128, 128) };
    out.uninstall = (await installer.uninstall({ id: ID })).removed.length;
    out.entryGone = !existsSync(entry);
  }
  console.log('APP_INSTALL_SMOKE ' + JSON.stringify(out));
  app.exit(0);
}).catch(fail);
`;

test('the launchers\' icons are drawn by a hidden Electron window, and a Linux install lands whole', {
  skip: process.env.TIMON_ELECTRON_SMOKE !== '1', timeout: 60_000,
}, async () => {
  const home = await mkdtemp(join(tmpdir(), 'timon-app-install-smoke-'));
  try {
    for (const name of MODULES) {
      const output = ts.transpileModule(readFileSync(join(SRC, name), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText;
      await writeFile(join(home, name.replace(/\.ts$/, '.js')), output);
    }
    await writeFile(join(home, 'package.json'), '{"type":"module"}');
    await writeFile(join(home, 'smoke.js'), SMOKE);
    const result = await promisify(execFile)(smokeElectron(), smokeArgs(join(home, 'smoke.js')), {
      env: smokeEnv({ ...process.env, ELECTRON_RUN_AS_NODE: '', TIMON_HOME: home, XDG_DATA_HOME: join(home, 'data') }),
      timeout: 55_000, maxBuffer: 2 * 1024 * 1024,
    }).catch((error) => { throw new Error(`app install smoke failed (${error.code ?? error.signal}): ${error.stdout}\n${error.stderr}`); });
    const line = /APP_INSTALL_SMOKE (.*)/.exec(result.stdout)?.[1];
    assert.ok(line, result.stdout + result.stderr);
    const out = JSON.parse(line) as {
      square: { size: { width: number; height: number }; corner: number[]; centre: number[] }[];
      wide: { top: number[]; middle: number[] };
      badge: { colour: string; centreLeft: number[]; corner: number[] };
      refused: string;
      install?: { source: string; files: number; entry: string; iconId: string; iconCentre: number[] };
      uninstall?: number;
      entryGone?: boolean;
    };
    for (const drawn of out.square) {
      assert.equal(drawn.size.width, drawn.size.height);
      assert.deepEqual(drawn.corner, [255, 0, 0, 255], 'a viewBox-only SVG fills its square to the corner');
      assert.deepEqual(drawn.centre, [255, 0, 0, 255]);
    }
    assert.equal(out.wide.top[3], 0, 'a wide logo leaves the top of its square transparent');
    assert.deepEqual(out.wide.middle, [0, 0, 255, 255]);
    const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(out.badge.colour.slice(at, at + 2), 16));
    assert.deepEqual(out.badge.centreLeft, [r, g, b, 255], 'the disc carries its colour');
    assert.equal(out.badge.corner[3], 0);
    assert.match(out.refused, /only a PNG or SVG data URL/);
    if (process.platform === 'linux') {
      assert.equal(out.install?.source, 'logo');
      assert.equal(out.install?.files, 9);
      assert.match(out.install?.entry ?? '', /^Exec=\S+ .*"timon:\/\/app\/app_0123456789abcdef\?window=1"$/m);
      assert.equal(out.install?.iconId, 'app_0123456789abcdef');
      assert.deepEqual(out.install?.iconCentre, [255, 0, 0, 255]);
      assert.equal(out.uninstall, 9);
      assert.equal(out.entryGone, true);
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
