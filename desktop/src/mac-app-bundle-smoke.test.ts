/**
 * The macOS bundle of a standalone app assembled by a real Electron process,
 * as Timon's shell does it. Inside Electron, `node:fs` reads an `.asar` file
 * as a folder: a bundle cloned through it got an `app.asar` FOLDER of
 * extracted files, which Electron cannot start from ("Failed to read header
 * size"). Plain node tests never see it. The fake Timon.app carries Electron's
 * own `default_app.asar` as its code; no macOS tool runs (they are faked), so
 * the smoke runs on any system. Opt-in, like every Electron smoke.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';
import { smokeArgs, smokeElectron, smokeEnv } from './electron-binary.fixture.js';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const MODULES = ['app-icons.ts', 'app-install-format.ts', 'app-install.ts', 'mac-app-bundle.ts'];
const ID = 'app_0123456789abcdef';

const SMOKE = `
import { app } from 'electron';
import { readFileSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { encodePng } from './app-icons.js';
import { MacAppBundleInstaller, macLauncherDirs } from './mac-app-bundle.js';
const fail = (e) => { writeSync(2, (e && e.stack || String(e)) + '\\n'); app.exit(1); };
process.on('uncaughtException', fail); process.on('unhandledRejection', fail);
// What the test reads back, never through the asar-aware fs.
const raw = createRequire(import.meta.url)('original-fs');
const home = process.env.TIMON_HOME;
const ops = {
  readPlist: async (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } },
  sign: async () => {}, verify: async () => {}, clearQuarantine: async () => {},
  register: async () => {}, unregister: async () => {}, quit: async () => {},
};
const rasterize = async (_url, sizes) => new Map(sizes.map((size) => [size, encodePng(size, size, new Uint8Array(size * size * 4).fill(90))]));
const kind = (path) => { try { const st = raw.lstatSync(path); return st.isFile() ? 'file:' + st.size : st.isDirectory() ? 'folder' : 'other'; } catch { return 'absent'; } };
app.whenReady().then(async () => {
  const dirs = macLauncherDirs({ home: join(home, 'home'), userData: join(home, 'profile') });
  const installer = new MacAppBundleInstaller({ dirs, source: join(home, 'Timon.app'), home, rasterize, ops });
  const out = {};
  const first = await installer.install({ id: '${ID}', name: 'Smoke Mail', logo: null });
  const bundle = first.files[0];
  out.asar = kind(join(bundle, 'Contents', 'Resources', 'app.asar'));
  out.unpacked = kind(join(bundle, 'Contents', 'Resources', 'app.asar.unpacked', 'native.node'));
  // Replaced in place (the bundle there is set aside, then deleted), then removed: both go through the asar.
  await installer.install({ id: '${ID}', name: 'Smoke Mail', logo: null });
  out.again = kind(join(bundle, 'Contents', 'Resources', 'app.asar'));
  out.removed = (await installer.uninstall({ id: '${ID}' })).removed.length;
  out.left = raw.existsSync(dirs.bundles) ? raw.readdirSync(dirs.bundles) : [];
  console.log('MAC_BUNDLE_SMOKE ' + JSON.stringify(out));
  app.exit(0);
}).catch(fail);
`;

/** A Timon.app with the shape the installer reads; property lists stored as JSON, read back by the fake `plutil`. */
function fakeTimon(app: string, asar: string): void {
  const contents = join(app, 'Contents');
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  writeFileSync(join(contents, 'Info.plist'), JSON.stringify({
    CFBundleExecutable: 'Timon', CFBundleIdentifier: 'com.timon.desktop', CFBundleName: 'Timon', CFBundleVersion: '0.1.16',
  }));
  writeFileSync(join(contents, 'MacOS', 'Timon'), 'main-executable');
  const framework = join(contents, 'Frameworks', 'Electron Framework.framework');
  mkdirSync(join(framework, 'Versions', 'A'), { recursive: true });
  writeFileSync(join(framework, 'Versions', 'A', 'Electron Framework'), 'framework-binary');
  symlinkSync('A', join(framework, 'Versions', 'Current'));
  const helper = join(contents, 'Frameworks', 'Timon Helper.app', 'Contents');
  mkdirSync(join(helper, 'MacOS'), { recursive: true });
  writeFileSync(join(helper, 'MacOS', 'Timon Helper'), 'helper');
  writeFileSync(join(helper, 'Info.plist'), JSON.stringify({ CFBundleExecutable: 'Timon Helper', CFBundleVersion: '0.1.16' }));
  mkdirSync(join(contents, 'Resources', 'app.asar.unpacked'), { recursive: true });
  copyFileSync(asar, join(contents, 'Resources', 'app.asar'));
  writeFileSync(join(contents, 'Resources', 'app.asar.unpacked', 'native.node'), 'native');
  mkdirSync(join(contents, 'Resources', 'locales', 'en'), { recursive: true });
  writeFileSync(join(contents, 'Resources', 'locales', 'en', 'desktop.json'), '{}');
}

test("a bundle assembled inside Electron keeps app.asar a file, and is replaced and removed whole", {
  skip: process.env.TIMON_ELECTRON_SMOKE !== '1', timeout: 60_000,
}, async () => {
  const home = await mkdtemp(join(tmpdir(), 'timon-mac-bundle-smoke-'));
  try {
    const electron = smokeElectron();
    // Electron's own default app: a real asar archive, which Electron's fs opens as a folder.
    const asar = join(dirname(electron), 'resources', 'default_app.asar');
    const size = statSync(asar).size;
    fakeTimon(join(home, 'Timon.app'), asar);
    for (const name of MODULES) {
      const output = ts.transpileModule(readFileSync(join(SRC, name), 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText;
      await writeFile(join(home, name.replace(/\.ts$/, '.js')), output);
    }
    await writeFile(join(home, 'package.json'), '{"type":"module"}');
    await writeFile(join(home, 'smoke.js'), SMOKE);
    const result = await promisify(execFile)(electron, smokeArgs(join(home, 'smoke.js')), {
      env: smokeEnv({ ...process.env, ELECTRON_RUN_AS_NODE: '', TIMON_HOME: home }),
      timeout: 55_000, maxBuffer: 2 * 1024 * 1024,
    }).catch((error) => { throw new Error(`mac bundle smoke failed (${error.code ?? error.signal}): ${error.stdout}\n${error.stderr}`); });
    const line = /MAC_BUNDLE_SMOKE (.*)/.exec(result.stdout)?.[1];
    assert.ok(line, result.stdout + result.stderr);
    const out = JSON.parse(line) as { asar: string; unpacked: string; again: string; removed: number; left: string[] };
    assert.equal(out.asar, `file:${size}`, "the bundle's app.asar is Timon's file, byte for byte in size, not a folder of extracted files");
    assert.equal(out.unpacked, 'file:6');
    assert.equal(out.again, `file:${size}`);
    assert.equal(out.removed, 1);
    assert.deepEqual(out.left, []);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
