#!/usr/bin/env node
/**
 * Proves the provider bench works for a plugin author OUTSIDE this repository,
 * without installing anything:
 *
 *   1. builds `@timon-ai/provider-testing` and `@timon-ai/sdk` into a temporary
 *      directory;
 *   2. stages both packages as a consumer finds them — `package.json`, `LICENSE`,
 *      `README.md` and `dist/` — under `node_modules/@timon-ai/` of a temporary
 *      project that has no other link to the repository: the plugin depends on the
 *      SDK, its tests on the bench;
 *   3. installs the type dependencies the way npm would (the SDK's, `@types/node`),
 *      copied from the repository's own `node_modules`: nothing is downloaded;
 *   4. copies the provider and dictation examples there and type-checks their code
 *      AND their tests with `moduleResolution: NodeNext`, the mode that reads
 *      `exports`, plus a provider written in TypeScript whose test drives it with
 *      the bench;
 *   5. runs the examples' conformance tests from that project;
 *   6. checks that the bench refuses a product backend's sign-in folder, as the
 *      daemon does;
 *   7. checks that the built package reaches nothing but its own files and `node:`
 *      builtins, and holds no daemon module outside the closure
 *      `orchestrator/src/backends/sdk-closure.test.ts` pins.
 *
 *   node scripts/verify-consumer.mjs [--keep]
 *
 * Exit code 0 = every step passed. `--keep` leaves the temporary project in
 * place and prints its path. The SDK's own check is `packages/sdk/scripts/
 * verify-consumer.mjs`.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build, compiler } from './build.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE = resolve(HERE, '..');
const REPO = resolve(PACKAGE, '..', '..');
const SDK = join(REPO, 'packages', 'sdk');
const keep = process.argv.includes('--keep');

const EXAMPLES = ['plugin-provider', 'plugin-provider-cursor', 'plugin-remote-backend', 'plugin-dictation'];
/** What a package needs besides `dist/`, as `files` lists it. */
const PUBLISHED = ['dist', 'LICENSE', 'README.md'];
/** Daemon modules that must never ship, whatever imports them (same list as `contract-imports.test.ts`). */
const FORBIDDEN_IN_DIST = [/orchestrator\/src\/db(\.|\/)/, /\/license\//, /\/secrets\/(?!redact\.)/, /\/host\//, /\/kernel\//, /cordis/i, /better-sqlite3/, /\/zod\//];

const failures = [];
const step = (label) => console.log(`\n── ${label}`);
const fail = (message) => { failures.push(message); console.error(`✗ ${message}`); };

function run(label, command, args, cwd, timeoutMs) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) {
    fail(`${label} failed (exit ${result.status ?? result.signal})`);
    process.stderr.write(`${result.stdout ?? ''}${result.stderr ?? ''}`);
    return false;
  }
  console.log(`✓ ${label}`);
  return true;
}

/** Every file under `dir` whose name ends with `suffix`. */
function filesEnding(dir, suffix) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && e.name.endsWith(suffix))
    .map((e) => join(e.parentPath ?? e.path, e.name));
}

/**
 * Copies `name` and, recursively, its `dependencies` from the repository's
 * `orchestrator/node_modules` into `nodeModules`, flat, as npm lays them out.
 */
function installFromRepository(name, nodeModules, seen = new Set()) {
  if (seen.has(name)) return;
  seen.add(name);
  const source = join(REPO, 'orchestrator', 'node_modules', ...name.split('/'));
  if (!existsSync(join(source, 'package.json'))) throw new Error(`${name} is not in orchestrator/node_modules: cannot stage it`);
  cpSync(source, join(nodeModules, ...name.split('/')), { recursive: true, dereference: true });
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
  for (const dependency of Object.keys(manifest.dependencies ?? {})) installFromRepository(dependency, nodeModules, seen);
}

/** Stages a package as `npm install` leaves it: what `files` lists, and its manifest. */
function stage(root, dist, nodeModules) {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const target = join(nodeModules, ...manifest.name.split('/'));
  mkdirSync(target, { recursive: true });
  cpSync(join(root, 'package.json'), join(target, 'package.json'));
  for (const entry of manifest.files ?? []) {
    if (entry === 'dist') cpSync(dist, join(target, 'dist'), { recursive: true });
    else if (existsSync(join(root, entry))) cpSync(join(root, entry), join(target, entry), { recursive: true });
  }
  return { manifest, target };
}

const work = mkdtempSync(join(tmpdir(), 'timon-provider-testing-consumer-'));
try {
  step('build');
  const dist = build(join(work, 'dist'));
  const { build: buildSdk } = await import(pathToFileURL(join(SDK, 'scripts', 'build.mjs')).href);
  const sdkDist = buildSdk(join(work, 'sdk-dist'));

  step('stage both packages as a consumer finds them');
  const consumer = join(work, 'consumer');
  const nodeModules = join(consumer, 'node_modules');
  const { manifest, target: staged } = stage(PACKAGE, dist, nodeModules);
  const { manifest: sdkManifest } = stage(SDK, sdkDist, nodeModules);
  if (JSON.stringify(manifest.files) !== JSON.stringify(PUBLISHED)) fail(`package.json "files" is ${JSON.stringify(manifest.files)}, expected ${JSON.stringify(PUBLISHED)}`);
  if (manifest.license !== 'AGPL-3.0-only') fail(`package.json "license" is ${manifest.license}, expected AGPL-3.0-only`);
  if (!/GNU AFFERO GENERAL PUBLIC LICENSE/.test(readFileSync(join(staged, 'LICENSE'), 'utf8'))) fail('the staged LICENSE is not the AGPL');
  if (!/plugin exception|Additional permission/i.test(readFileSync(join(staged, 'LICENSE'), 'utf8'))) fail('the staged LICENSE does not carry the plugin exception');
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({
    name: 'consumer', private: true, type: 'module',
    dependencies: { '@timon-ai/sdk': sdkManifest.version },
    devDependencies: { [manifest.name]: manifest.version },
  }));
  console.log(`✓ ${manifest.name} and ${sdkManifest.name} staged`);

  step('install the type dependencies as npm would');
  for (const dependency of Object.keys({ ...sdkManifest.dependencies, ...manifest.dependencies })) installFromRepository(dependency, nodeModules);
  // An optional peer the author is expected to have: the examples run on node.
  installFromRepository('@types/node', nodeModules);
  console.log(`✓ ${readdirSync(join(nodeModules, '@types')).length} @types packages staged`);
  for (const example of EXAMPLES) cpSync(join(REPO, 'examples', example), join(consumer, example), { recursive: true });
  // A provider written in TypeScript against the SDK's types, and its test against the bench.
  mkdirSync(join(consumer, 'provider-ts'), { recursive: true });
  writeFileSync(join(consumer, 'provider-ts', 'provider.ts'), [
    "import type { Dialect, NormalizedEvent, ProviderPluginContext, ProviderRuntime } from '@timon-ai/sdk/provider';",
    '',
    'export function createDialect(runtime: ProviderRuntime) {',
    '  const { events, jsonLines } = runtime;',
    '  return {',
    "    id: 'ts-consumer', defaultCmd: 'ts-cli', persistentProcess: false, finishMissionOnExit: false,",
    "    sessionResumable: true, sessionStore: 'global', permissionModel: 'none', rateLimitReporting: 'none',",
    '    hostedConnectors: false,',
    '    async buildSpawn(opts, profile) { return { cmd: profile.cmd, args: [opts.message], cwd: opts.cfg.cwd, initialStdin: null }; },',
    '    writeUserInput() {},',
    '    parseLine(line): NormalizedEvent[] {',
    '      const row = jsonLines.parseJsonObjectLine(line);',
    '      if (!row) return [];',
    "      return row.type === 'init' ? [events.systemInitEvent({ sessionId: String(row.id) })] : [events.resultSuccessEvent()];",
    '    },',
    '    extractSessionId: events.extractInitSessionId,',
    '  } satisfies Dialect;',
    '}',
    '',
    'export function apply(ctx: ProviderPluginContext): void {',
    "  ctx.backends.registerDialect('ts-consumer', createDialect(ctx.provider.runtime));",
    '}',
    '',
  ].join('\n'));
  writeFileSync(join(consumer, 'provider-ts', 'provider.test.ts'), [
    "import { bindDialect, createProviderContext, lineProviderChecks } from '@timon-ai/provider-testing';",
    "import { apply } from './provider.js';",
    '',
    'const ctx = createProviderContext();',
    'apply(ctx);',
    "export const problems: string[] = ctx.provider.runtime.check.dialectProblems(ctx.registered.dialect('ts-consumer'));",
    'export const framed: string = ctx.provider.runtime.jsonLines.encodeJsonLine({ ok: true });',
    "export const provider = bindDialect(ctx.registered.dialect('ts-consumer'), { id: 'ts-consumer' });",
    'export const checks = lineProviderChecks(provider, { transcript: [], sessionId: "x", cmd: "ts-cli", model: "m" }, { cwd: "." });',
    '',
  ].join('\n'));

  step('type-check the examples and their tests as a plugin author outside the repository (NodeNext)');
  writeFileSync(join(consumer, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
      target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, allowJs: true, checkJs: false,
      noEmit: true, skipLibCheck: false, types: ['node'],
    },
    include: [...EXAMPLES.flatMap((e) => [`${e}/lib/*.js`, `${e}/test/*.mjs`]), 'provider-ts/*.ts'],
  }, null, 2));
  run('tsc', process.execPath, [compiler(), '-p', 'tsconfig.json'], consumer, 180_000);

  step('run the examples\' conformance tests from the consumer project');
  for (const example of EXAMPLES) {
    run(`${example} conformance`, process.execPath, ['--test', '--test-timeout=60000', `${example}/test/conformance.test.mjs`], consumer, 120_000);
  }

  step('the built bench refuses the sign-in folder of a product backend');
  writeFileSync(join(consumer, 'reserved-dirs.mjs'), [
    `import { providerRuntime } from '${manifest.name}';`,
    'const check = providerRuntime.check.declarationProblems;',
    "const refused = check({ credentialDirs: ['.claude'] }, 'acme');",
    "if (refused.length !== 1 || !/`claude` backend/.test(refused[0])) throw new Error(`.claude accepted: ${JSON.stringify(refused)}`);",
    "const own = check({ credentialDirs: ['.acme'] }, 'acme');",
    "if (own.length !== 0) throw new Error(`.acme refused: ${JSON.stringify(own)}`);",
  ].join('\n'));
  run('`.claude` refused to a third party, `.acme` allowed', process.execPath, ['reserved-dirs.mjs'], consumer, 60_000);

  step('the built bench reaches nothing but itself and node:');
  const distRoot = join(staged, 'dist');
  const importRe = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^import\s*['"]([^'"]+)['"]/gm;
  for (const file of filesEnding(distRoot, '')) {
    const path = relative(distRoot, file).split(sep).join('/');
    const forbidden = FORBIDDEN_IN_DIST.find((re) => re.test(path));
    if (forbidden) fail(`dist/${path} is a daemon module outside the pinned closure (${forbidden})`);
  }
  let checked = 0;
  for (const file of [...filesEnding(distRoot, '.js'), ...filesEnding(distRoot, '.d.ts')]) {
    const declaration = file.endsWith('.d.ts');
    // Comments are kept by the compiler and may quote an import statement as documentation.
    const source = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const match of source.matchAll(importRe)) {
      const specifier = match[1] ?? match[2] ?? match[3];
      if (specifier.startsWith('node:')) continue;
      if (!specifier.startsWith('.')) { fail(`${relative(distRoot, file)} imports the bare module \`${specifier}\``); continue; }
      const target = resolve(dirname(file), specifier);
      const onDisk = declaration ? target.replace(/\.js$/, '.d.ts') : target;
      if (!target.startsWith(distRoot + sep) || !existsSync(onDisk)) fail(`${relative(distRoot, file)} imports \`${specifier}\`, which is not in the package`);
      checked += 1;
    }
  }
  console.log(`✓ ${checked} imports checked`);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
} finally {
  if (keep) console.log(`\nkept: ${work}`);
  else rmSync(work, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n${failures.length} problem(s).`);
  process.exit(1);
}
console.log('\nThe provider bench works for a plugin author outside the repository.');
