import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { build, type Plugin } from 'esbuild';
import postcss from 'postcss';
import tailwind from 'tailwindcss';
import { smokeArgs, smokeElectron, smokeEnv } from '../../../desktop/src/electron-binary.fixture';

const app = process.cwd();

async function fixtureHtml(): Promise<string> {
  const platform: Plugin = {
    name: 'quota-platform',
    setup(builder) {
      builder.onResolve({ filter: /^@timon\/ui$/ }, () => ({ path: resolve(app, 'src/lib/quota-monitor-browser-ui.fixture.js') }));
      builder.onResolve({ filter: /^react$/ }, () => ({ path: resolve(app, 'node_modules/react/index.js') }));
    },
  };
  const result = await build({
    entryPoints: [resolve(app, 'src/lib/quota-monitor-browser.fixture.js')],
    bundle: true, write: false, platform: 'browser', format: 'iife', plugins: [platform],
    tsconfig: resolve(app, 'tsconfig.json'),
  });
  const css = await postcss([tailwind({ config: resolve(app, 'tailwind.config.ts') })])
    .process('@tailwind base; @tailwind components; @tailwind utilities;', { from: undefined });
  return `<!doctype html><meta charset="utf-8"><style>${css.css}</style><div id="root"></div><script>${result.outputFiles[0]!.text}</script>`;
}

const electronFixture = `
const { app, BrowserWindow, dialog } = require('electron');
const path = require('node:path');
const fail = error => { console.error(error?.stack ?? error); app.exit(1); };
dialog.showErrorBox = (title, message) => fail(title + ': ' + message);
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
app.setPath('userData', path.join(process.env.TIMON_HOME, 'electron'));
(async () => {
  await app.whenReady();
  // Offscreen keeps Chromium's frame loop alive while hidden so CSS animations settle and CDP viewport overrides fire resize events.
  const win = new BrowserWindow({ show: false, width: 900, height: 700, useContentSize: true,
    webPreferences: { backgroundThrottling: false, offscreen: true } });
  await win.loadFile(path.join(process.env.TIMON_HOME, 'fixture.html'));
  const run = script => win.webContents.executeJavaScript(script);
  win.webContents.debugger.attach('1.3');
  const resize = height => win.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride',
    { width: 900, height, deviceScaleFactor: 1, mobile: false });
  await resize(1000);
  await run('window.quotaTest.open()');
  await run('window.quotaTest.check(1000)');
  await resize(600);
  await run('window.quotaTest.check(600)');
  await resize(1000);
  await run('window.quotaTest.check(1000)');
  await run('window.quotaTest.outside()');
  app.exit(0);
})().catch(fail);
`;

test('compact quota popover pins its header and trend while providers scroll and the viewport resizes', {
  skip: process.env.TIMON_ELECTRON_SMOKE !== '1',
  timeout: 90_000,
}, async () => {
  const html = await fixtureHtml();
  const root = await mkdtemp(join(tmpdir(), 'quota-browser-'));
  try {
    await writeFile(join(root, 'fixture.html'), html);
    await writeFile(join(root, 'smoke.cjs'), electronFixture);
    const env: NodeJS.ProcessEnv = { ...process.env, TIMON_HOME: root };
    delete env.ELECTRON_RUN_AS_NODE;
    await promisify(execFile)(smokeElectron(), smokeArgs(join(root, 'smoke.cjs')), {
      env: smokeEnv(env), timeout: 60_000, killSignal: 'SIGKILL',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
