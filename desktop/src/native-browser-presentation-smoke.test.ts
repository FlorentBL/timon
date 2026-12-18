import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { Script } from 'node:vm';
import { smokeArgs, smokeElectron, smokeEnv } from './electron-binary.fixture.js';
import { writeEngine } from './native-browser-smoke.fixture.js';

/**
 * The panel flashed black: every renewal of the same panel parked the view in its hidden host and
 * added it back, and a resize set the presented view to the host's corner while its DevTools
 * commands ran. Each change of parent is counted here, on the real views.
 */
const fixture = String.raw`
const { app, BrowserWindow, View, dialog, nativeImage } = require('electron');
const assert = require('node:assert/strict');
const { writeSync } = require('node:fs');
const { createServer } = require('node:http');
const { join } = require('node:path');
const home = process.env.TIMON_HOME;
const fail = (...errors) => {
  writeSync(2, errors.map(error => error?.stack ?? String(error)).join('\n') + '\n');
  app.exit(1);
};
dialog.showErrorBox = fail;
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
app.setPath('userData', join(home, 'shell'));
app.on('window-all-closed', () => {});
const VIEW = { width: 800, height: 600 };
const PANEL = { x: 100, y: 50, ...VIEW };

(async () => {
  await app.whenReady();
  app.dock?.hide();
  const { NativeBrowserEngine } = await import('./native-browser.js');
  const engine = new NativeBrowserEngine(home);
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><title>Presentation fixture</title><body style="margin:0;background:#d02020"></body>');
  });
  const ui = new BrowserWindow({ show: true, width: 1000, height: 700, useContentSize: true });
  const moves = [];
  for (const name of ['addChildView', 'removeChildView']) {
    const original = View.prototype[name];
    View.prototype[name] = function (view, ...rest) {
      // Only a real change of parent counts: adding a child already there reorders it.
      if (!this.children.includes(view) === (name === 'addChildView')) moves.push(name + (this === ui.contentView ? ' ui' : ' host'));
      return original.call(this, view, ...rest);
    };
  }
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const command = (action, params = {}) => engine.command({ profileId: 'p', action, ...params });
    await command('start');
    await command('resize', { ...VIEW, mobile: false });
    await command('navigate', { url: 'http://127.0.0.1:' + server.address().port + '/' });
    const attach = async (bounds = PANEL) => engine.attach(ui, { profileId: 'p', viewToken: (await command('presentation')).viewToken, bounds });
    const presented = () => ui.contentView.children.at(-1);
    moves.length = 0;
    await attach();
    assert.deepEqual(moves.splice(0), ['removeChildView host', 'addChildView ui']);
    await attach();
    assert.deepEqual(moves.splice(0), [], 'renewing the same panel keeps its view in the window');
    await attach({ ...PANEL, x: 120 });
    assert.deepEqual(moves.splice(0), [], 'a moved panel keeps its view in the window');
    assert.deepEqual(presented().getBounds(), { ...PANEL, x: 120 });
    const resizing = command('resize', { ...VIEW, mobile: false });
    const corners = [];
    const watch = setInterval(() => corners.push(presented().getBounds().x), 1);
    await resizing;
    clearInterval(watch);
    assert.deepEqual(moves.splice(0), [], 'a resize to the same size keeps the view in the window');
    assert.ok(corners.every(x => x === 120), 'the presented view never went to the host corner: ' + corners.join(','));
    const frame = await engine.presentedFrame(ui);
    assert.equal(frame.mimeType, 'image/jpeg');
    assert.deepEqual([frame.width, frame.height], [VIEW.width, VIEW.height]);
    const image = nativeImage.createFromBuffer(Buffer.from(frame.data, 'base64'));
    const offset = (Math.floor(VIEW.height / 2) * VIEW.width + Math.floor(VIEW.width / 2)) * 4;
    const [blue, green, red] = image.toBitmap().subarray(offset, offset + 3);
    assert.ok(red > 170 && green < 70 && blue < 70, 'the frame shows the page, not black: ' + [red, green, blue]);
    engine.detachWindow(ui);
    assert.deepEqual(moves.splice(0), ['removeChildView ui', 'addChildView host']);
    assert.equal(await engine.presentedFrame(ui), null, 'a window presenting nothing has no frame');
    console.log('NATIVE_BROWSER_PRESENTATION_SMOKE_OK');
  } finally {
    await engine.close();
    server.close();
  }
  app.exit(0);
})().catch(fail);
`;

test('real headless Electron keeps a renewed or moved panel in its window and hands its last frame over', {
  skip: process.env.TIMON_ELECTRON_SMOKE !== '1' || process.platform !== 'linux', timeout: 35_000,
}, async () => {
  const electron = smokeElectron();
  const root = await mkdtemp(join(tmpdir(), 'timon-native-browser-presentation-smoke-'));
  try {
    await writeEngine(root);
    const script = join(root, 'presentation.cjs');
    new Script(fixture, { filename: 'presentation.cjs' });
    await writeFile(script, fixture);
    const env = smokeEnv({ ...process.env, TIMON_HOME: root }, true);
    delete env.ELECTRON_RUN_AS_NODE;
    const { stdout } = await promisify(execFile)(electron, smokeArgs(script, true), { env, timeout: 25_000, killSignal: 'SIGKILL' })
      .catch((error) => { throw new Error(`Electron presentation smoke failed (${error.code ?? error.signal}): ${error.stdout}\n${error.stderr}`); });
    assert.match(stdout, /NATIVE_BROWSER_PRESENTATION_SMOKE_OK/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
