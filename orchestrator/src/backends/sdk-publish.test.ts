/**
 * `@timon-ai/sdk` and `@timon-ai/provider-testing` are published on npm. This
 * file holds what a publication needs and nothing else checks:
 *
 *   - the version reads `0.<API>.<fix>`: its minor is `PLUGIN_API_VERSION`;
 *   - the metadata npm shows and the registry requires (public, with provenance,
 *     pointing at this repository) are there;
 *   - `npm pack` ships `dist/`, the README, the licence and `package.json`, and
 *     nothing else;
 *   - the declarations a plugin author's editor shows on hover carry no internal
 *     note: tsc copies every JSDoc comment into `dist/*.d.ts`;
 *   - the release's version bump leaves both packages alone;
 *   - the examples name both packages as development dependencies of the
 *     current API, the bench never as a dependency of the plugin.
 */
import '../test-home.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const { npmPackLister } = await import('../plugins/preship-check.js');

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const SDK = join(REPO, 'packages', 'sdk');
const BENCH = join(REPO, 'packages', 'provider-testing');
const PACKAGES = [SDK, BENCH];

type Manifest = {
  name: string;
  version: string;
  license?: string;
  private?: boolean;
  homepage?: string;
  repository?: { type?: string; url?: string; directory?: string };
  bugs?: { url?: string };
  keywords?: string[];
  engines?: { node?: string };
  publishConfig?: { access?: string; provenance?: boolean };
  files?: string[];
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
};

const manifestOf = (dir: string): Manifest => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;
const posix = (p: string): string => p.split(sep).join('/');

const { PLUGIN_API_VERSION } = await import(pathToFileURL(join(SDK, 'src', 'contract', 'manifest.ts')).href) as { PLUGIN_API_VERSION: number };

/**
 * What an internal note looks like. The first rules are the ones the repository's
 * commit message hook refuses; the others name what only a maintainer can read.
 */
const INTERNAL: ReadonlyArray<{ re: RegExp; why: string }> = [
  { re: /\bTODO\s*#\s*\d+/i, why: 'an internal TODO number' },
  { re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, why: 'a task or mission id' },
  { re: /\/home\/[A-Za-z]|\/Users\/[A-Za-z]|[A-Z]:\\Users\\/, why: 'a path on a machine' },
  // No personal names here: dist/ is built from the SDK sources, which check-public-tree already scans before a push.
  { re: /\btask [0-9a-f]{8}\b/i, why: 'a task id' },
  { re: /orchestrator\//, why: 'a path of the daemon' },
  { re: /\bplugins-bundled\//, why: 'a path of the daemon' },
  { re: /\bvolets?\b/i, why: 'a step of an internal work plan' },
  { re: /\bchantier\b/i, why: 'an internal work plan' },
  { re: /\b(?:TIM|SUG)-\d{4}\b/, why: 'a tester report id' },
  { re: /\bdocs\/[A-Z][\w-]*\.md\b/, why: 'an internal design document' },
];

/** The JSDoc comments of a declaration file: the only comments tsc emits, and what an editor shows. */
const jsdocOf = (text: string): string[] => text.match(/\/\*\*[\s\S]*?\*\//g) ?? [];

/** `file: why — line` for each internal note in `texts`. */
function internalNotes(file: string, texts: readonly string[]): string[] {
  const found: string[] = [];
  for (const text of texts) {
    for (const line of text.split('\n')) {
      for (const rule of INTERNAL) {
        if (rule.re.test(line)) found.push(`${file}: ${rule.why} — ${line.trim()}`);
      }
    }
  }
  return found;
}

/** A copy of the SDK's folder with `dist/` built in it, as `npm pack` would see it before a publish. */
let sdkStage = '';
before(async () => {
  sdkStage = mkdtempSync(join(tmpdir(), 'timon-sdk-publish-'));
  cpSync(SDK, sdkStage, { recursive: true, filter: (src) => !src.split(sep).includes('node_modules') && !src.endsWith(`${sep}dist`) });
  const { build } = await import(pathToFileURL(join(SDK, 'scripts', 'build.mjs')).href) as { build(outDir?: string): string };
  build(join(sdkStage, 'dist'));
});
after(() => { if (sdkStage) rmSync(sdkStage, { recursive: true, force: true }); });

test('the minor of each package version is the plugin API version', () => {
  for (const dir of PACKAGES) {
    const { name, version } = manifestOf(dir);
    const parts = /^0\.(\d+)\.(\d+)$/.exec(version);
    assert.ok(parts, `${name} is ${version}: its version must read 0.<plugin API version>.<fix>`);
    assert.equal(Number(parts[1]), PLUGIN_API_VERSION,
      `${name} is ${version} while PLUGIN_API_VERSION is ${PLUGIN_API_VERSION}. When the plugin API rises, set the version of `
      + `both packages/sdk and packages/provider-testing to 0.${PLUGIN_API_VERSION}.0, and the examples' development dependencies `
      + `on them to ^0.${PLUGIN_API_VERSION}.0: the minor is the API, and the fix number `
      + 'starts again at 0. A fix that changes no contract only raises the last number.');
  }
});

test('both packages carry the metadata a public npm publication needs', () => {
  const licences: Record<string, string> = { '@timon-ai/sdk': 'MIT', '@timon-ai/provider-testing': 'AGPL-3.0-only' };
  for (const dir of PACKAGES) {
    const m = manifestOf(dir);
    assert.equal(m.private, undefined, `${m.name} is private: npm refuses to publish it`);
    assert.equal(m.license, licences[m.name], `${m.name}: licence`);
    assert.deepEqual(m.publishConfig, { access: 'public', provenance: true }, `${m.name}: a scoped package is private unless published public`);
    assert.equal(m.repository?.url, 'git+https://github.com/ai-timon/timon.git', `${m.name}: repository`);
    assert.equal(m.repository?.directory, posix(relative(REPO, dir)), `${m.name}: repository.directory`);
    assert.match(m.homepage ?? '', /^https:\/\/docs\.timon-ai\.com\/plugins\//, `${m.name}: homepage`);
    assert.equal(m.bugs?.url, 'https://github.com/ai-timon/timon/issues', `${m.name}: bugs`);
    assert.ok((m.keywords ?? []).includes('timon'), `${m.name}: keywords`);
    assert.match(m.engines?.node ?? '', /^>=\d+/, `${m.name}: engines.node`);
    assert.ok((m.files ?? []).includes('dist'), `${m.name}: files`);
    // The declarations name Node's types (`/// <reference types="node" />`): without them a consumer's tsc fails.
    assert.ok(m.peerDependencies?.['@types/node'], `${m.name}: @types/node is a peer dependency`);
    assert.notEqual(m.peerDependenciesMeta?.['@types/node']?.optional, true, `${m.name}: its declarations need @types/node, so the peer is not optional`);
  }
});

/** What `npm pack --dry-run` ships from `stage`; `null` when npm cannot run on this machine. */
async function packed(stage: string): Promise<string[] | null> {
  const listed = await npmPackLister(stage);
  if (listed === null) return null;
  if ('error' in listed) assert.fail(`npm pack refused ${stage}: ${listed.error}`);
  return listed.files.map(posix).sort();
}

function assertShipsOnly(name: string, files: readonly string[]): void {
  const extra = files.filter((f) => !f.startsWith('dist/') && !['package.json', 'README.md', 'LICENSE'].includes(f));
  assert.deepEqual(extra, [], `${name} would publish files outside dist/, README.md, LICENSE and package.json`);
  for (const required of ['package.json', 'README.md', 'LICENSE']) {
    assert.ok(files.includes(required), `${name} would publish no ${required}`);
  }
  assert.ok(files.some((f) => f.startsWith('dist/')), `${name} would publish no dist/`);
}

test('npm pack ships dist/, the README, the licence and package.json of the SDK, nothing else', { timeout: 150_000 }, async (t) => {
  const files = await packed(sdkStage);
  if (!files) { t.skip('npm cannot run on this machine'); return; }
  assertShipsOnly('@timon-ai/sdk', files);
});

test('npm pack ships dist/, the README, the licence and package.json of the bench, nothing else', { timeout: 150_000 }, async (t) => {
  // The bench's own build compiles a part of the daemon and is run by provider-testing-package.test.ts;
  // which files npm ships depends on `files`, not on what dist/ holds, so one placeholder stands for it.
  const stage = mkdtempSync(join(tmpdir(), 'timon-bench-publish-'));
  try {
    cpSync(BENCH, stage, { recursive: true, filter: (src) => !src.split(sep).includes('node_modules') && !src.endsWith(`${sep}dist`) });
    mkdirSync(join(stage, 'dist'), { recursive: true });
    writeFileSync(join(stage, 'dist', 'index.js'), 'export {};\n');
    const files = await packed(stage);
    if (!files) { t.skip('npm cannot run on this machine'); return; }
    assertShipsOnly('@timon-ai/provider-testing', files);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
});

test('the published declarations and the READMEs carry no internal note', () => {
  const dist = join(sdkStage, 'dist');
  const declarations = readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.d.ts'))
    .map((e) => join(e.parentPath ?? e.path, e.name));
  assert.ok(declarations.length > 50, `only ${declarations.length} declaration files: the build no longer emits the package`);
  const found = declarations.flatMap((file) => internalNotes(`dist/${posix(relative(dist, file))}`, jsdocOf(readFileSync(file, 'utf8'))));
  for (const dir of PACKAGES) {
    found.push(...internalNotes(`${posix(relative(REPO, dir))}/README.md`, [readFileSync(join(dir, 'README.md'), 'utf8')]));
  }
  assert.deepEqual(found, [],
    'a plugin author would read these: say what the type or the field does, and move a maintainer\'s note to a `//` comment, '
    + 'which tsc does not copy into the declarations');
});

test('the release\'s version bump leaves the npm packages alone', () => {
  const script = readFileSync(join(REPO, 'scripts', 'bump-version.mjs'), 'utf8');
  const list = /const PACKAGES = \[([^\]]*)\]/.exec(script);
  assert.ok(list, 'scripts/bump-version.mjs no longer lists its packages in `const PACKAGES = [...]`');
  const bumped = [...(list[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '');
  assert.ok(bumped.length > 0);
  assert.deepEqual(bumped.filter((p) => p.startsWith('packages/')), [],
    'the npm packages follow the plugin API, not the product: their version is 0.<API>.<fix>');
});

/** Every file of `dir` that holds code, outside `node_modules`. */
function codeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.(?:m?js|ts)$/.test(e.name))
    .map((e) => join(e.parentPath, e.name))
    .filter((file) => !relative(dir, file).split(sep).includes('node_modules'));
}

test('the examples take the SDK and the bench as development dependencies of the current API', () => {
  const EXAMPLES = join(REPO, 'examples');
  const range = `^0.${PLUGIN_API_VERSION}.0`;
  const problems: string[] = [];
  let checked = 0;
  for (const name of readdirSync(EXAMPLES)) {
    const dir = join(EXAMPLES, name);
    let manifest: Manifest;
    try { manifest = manifestOf(dir); } catch { continue; }
    const code = codeFiles(dir).map((file) => readFileSync(file, 'utf8'));
    for (const pkg of ['@timon-ai/sdk', '@timon-ai/provider-testing']) {
      if (manifest.dependencies?.[pkg] && pkg === '@timon-ai/provider-testing') {
        problems.push(`${name}: ${pkg} is in dependencies — it is AGPL test tooling and must never ship with a plugin`);
      }
      if (!code.some((text) => text.includes(pkg))) continue;
      checked += 1;
      const declared = manifest.devDependencies?.[pkg] ?? manifest.dependencies?.[pkg];
      if (declared !== range) problems.push(`${name}: its code names ${pkg}, declared ${declared ?? 'nowhere'}, expected "${range}" in devDependencies`);
    }
  }
  assert.ok(checked >= 30, `only ${checked} example dependencies checked: the scan no longer finds the examples`);
  assert.deepEqual(problems, []);
});
