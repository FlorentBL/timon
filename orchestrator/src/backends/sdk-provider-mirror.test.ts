/**
 * `@timon-ai/sdk/provider` is MIT and ships nothing of the daemon: its provider
 * contract (`packages/sdk/src/provider/`) is a copy of the daemon's provider kit,
 * module for module (`packages/sdk/scripts/provider-mirror.mjs` pairs them), with
 * the types and the contract's constants written out and the functions and
 * classes declared only. The daemon also checks its own plugin context against
 * its originals, not against the copy (`gen-daemon-contract.mjs`). So nothing but
 * this file says that a plugin author compiles against what the daemon really
 * hands and accepts. It holds, for every export of every copy:
 *
 *   - types, functions and constants: identical to the original (`Equals`, the
 *     identity relation: `readonly` and optional members count);
 *   - classes: the same public members and the same constructor, since the copy
 *     leaves out the private ones and the brand (a `unique symbol` key); their
 *     statics, which return the class, fit;
 *   - the few types that carry such a class: the daemon's value fits the copy
 *     (`ONE_WAY`), which is what a plugin relies on when the daemon hands it one;
 *   - a name a module re-exports from another: present on both sides (its
 *     defining module carries the check);
 *   - constants: the same value at run time, frozen alike.
 *
 * The type checks are generated, then compiled by the repository's `tsc` in a
 * project of their own: the daemon's `tsc` excludes tests, and its `rootDir`
 * refuses the SDK's sources.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const ORCHESTRATOR = join(REPO, 'orchestrator');
const TSC = join(ORCHESTRATOR, 'node_modules', 'typescript', 'bin', 'tsc');

type Mirror = {
  MIRROR: string;
  mirrorModules(): string[];
  daemonModuleOf(mirrorPath: string): string;
};
const mirror = await import(pathToFileURL(join(REPO, 'packages', 'sdk', 'scripts', 'provider-mirror.mjs')).href) as Mirror;

/**
 * Types that hold a daemon class (`AcpTransport`, `LineSessionDriver`…, through
 * `ProviderRuntime`): the daemon's class has private members the copy leaves out,
 * so no two declarations of it are identical. What must hold is that the daemon's
 * value fits the copy a plugin is compiled against. Adding a name here is a
 * decision: it weakens the check from "identical" to "the daemon's fits".
 */
const ONE_WAY = new Set([
  'acp/conversation-transport.ts#AcpConversationTransport',
  'acp/conversation-transport.ts#acpTransportOver',
  'engine/driver-brand.ts#isLineSessionDriver',
  'provider-runtime.ts#providerRuntime',
  'provider-runtime.ts#ProviderRuntime',
  'provider-plugin-context.ts#ProviderServices',
  'provider-plugin-context.ts#ProviderPluginContext',
  'acp/provider.ts#AcpProviderServices',
]);

/** Exports whose type cannot be identical by construction, with the check that replaces it. */
const EXEMPT: Record<string, string> = {
  // A `unique symbol` is one type per declaration. Both sides are `Symbol.for('timon.lineSessionDriver')`:
  // the run-time test below compares the symbols themselves.
  'engine/driver-brand.ts#LINE_SESSION_DRIVER': 'unique symbol, compared at run time',
};

type Kind = 'type' | 'value' | 'class';
/** `alias`: re-exported from another module, which carries the check. */
type Export = { module: string; name: string; kind: Kind; typeParams: number; alias: boolean };

/** Every export of every mirror module, classified by the checker. */
function mirrorExports(): Export[] {
  const files = mirror.mirrorModules().map((m) => join(mirror.MIRROR, m));
  const program = ts.createProgram(files, {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, noEmit: true, skipLibCheck: true, types: [],
  });
  const checker = program.getTypeChecker();
  const out: Export[] = [];
  for (const module of mirror.mirrorModules()) {
    const source = program.getSourceFile(join(mirror.MIRROR, module));
    assert.ok(source, `${module} is not in the program`);
    const symbol = checker.getSymbolAtLocation(source);
    if (!symbol) continue; // `export {}` only
    for (const exported of checker.getExportsOfModule(symbol)) {
      const target = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      const kind: Kind = target.flags & ts.SymbolFlags.Class ? 'class'
        : target.flags & (ts.SymbolFlags.Function | ts.SymbolFlags.Variable) ? 'value' : 'type';
      const declaration = target.declarations?.[0];
      const params = declaration && (ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration))
        ? (declaration.typeParameters ?? []).filter((p) => !p.default).length : 0;
      const definedHere = target.declarations?.some((d) => d.getSourceFile() === source) ?? false;
      out.push({ module, name: exported.name, kind, typeParams: params, alias: !definedHere });
    }
  }
  return out;
}

/**
 * An import specifier is a module path, not a URL: `pathToFileURL(...).pathname`
 * gives `/C:/…` on Windows (a leading slash `tsc` cannot resolve) and
 * percent-encodes spaces. Forward slashes alone keep `C:/…` and `/home/…` valid.
 */
const specifier = (absolute: string): string => JSON.stringify(absolute.replace(/\\/g, '/').replace(/\.ts$/, '.js'));

test('an import specifier keeps a Windows drive path absolute', () => {
  assert.equal(specifier('C:\\Users\\me\\timon x\\provider.ts'), '"C:/Users/me/timon x/provider.js"');
  assert.equal(specifier('/home/me/timon/provider.ts'), '"/home/me/timon/provider.js"');
});

test('every module of the SDK provider contract copies a daemon module', () => {
  const modules = mirror.mirrorModules();
  assert.ok(modules.length > 30, `only ${modules.length} mirror modules: the scan no longer reads them`);
  const orphans = modules.filter((m) => !existsSync(mirror.daemonModuleOf(m)));
  assert.deepEqual(orphans, [], 'a module of packages/sdk/src/provider/ has no daemon original: pair it in provider-mirror.mjs');
});

/** The generated check file: one assertion per export, `checked` naming the export each line holds. */
function guardFile(exports: Export[]): { text: string; checked: Map<number, string> } {
  const lines = [
    'type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;',
    'type Assert<T extends true> = T;',
    'type Fits<A, B> = [A] extends [B] ? true : false;',
    // String keys only: a symbol key is a brand, and each declaration of a `unique symbol` is its own type.
    'type Public<T> = { [K in keyof T as K extends string ? K : never]: T[K] };',
    'type Statics<C> = Omit<C, \'prototype\'>;',
  ];
  const modules = [...new Set(exports.map((e) => e.module))];
  modules.forEach((module, i) => {
    lines.push(`import type * as S${i} from ${specifier(join(mirror.MIRROR, module))};`);
    lines.push(`import type * as D${i} from ${specifier(mirror.daemonModuleOf(module))};`);
  });
  const checked = new Map<number, string>();
  for (const e of exports) {
    const key = `${e.module}#${e.name}`;
    if (EXEMPT[key]) continue;
    const i = modules.indexOf(e.module);
    const args = e.typeParams ? `<${Array(e.typeParams).fill('any').join(', ')}>` : '';
    const s = e.kind === 'type' ? `S${i}.${e.name}${args}` : `typeof S${i}.${e.name}`;
    const d = e.kind === 'type' ? `D${i}.${e.name}${args}` : `typeof D${i}.${e.name}`;
    checked.set(lines.length + 1, key);
    if (e.alias) {
      lines.push(`export type _${checked.size} = [${s}, ${d}];`);
      continue;
    }
    const assertion = ONE_WAY.has(key) ? `Fits<${d}, ${s}>`
      : e.kind === 'class'
        ? `Equals<[Public<InstanceType<${s}>>, ConstructorParameters<${s}>], [Public<InstanceType<${d}>>, ConstructorParameters<${d}>]> extends true ? Fits<Public<Statics<${d}>>, Public<Statics<${s}>>> : false`
        : `Equals<${s}, ${d}>`;
    lines.push(`export type _${checked.size} = Assert<${assertion}>;`);
  }
  return { text: `${lines.join('\n')}\n`, checked };
}

const COMPILER_OPTIONS = {
  target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, noUncheckedIndexedAccess: true,
  esModuleInterop: true, resolveJsonModule: true, skipLibCheck: true, noEmit: true,
  types: ['node'], typeRoots: [join(ORCHESTRATOR, 'node_modules', '@types')],
  paths: { express: [join(ORCHESTRATOR, 'node_modules', '@types', 'express', 'index.d.ts')] },
};

test('the SDK provider contract says what the daemon says', { timeout: 170_000 }, () => {
  const exports = mirrorExports();
  assert.ok(exports.length > 300, `only ${exports.length} exports: the scan no longer reads them`);
  const { text, checked } = guardFile(exports);
  for (const key of [...ONE_WAY, ...Object.keys(EXEMPT)]) {
    assert.ok(exports.some((e) => `${e.module}#${e.name}` === key), `${key} is no longer exported: remove it from the list`);
  }

  const work = mkdtempSync(join(tmpdir(), 'timon-sdk-provider-mirror-'));
  try {
    writeFileSync(join(work, 'guards.ts'), text);
    writeFileSync(join(work, 'tsconfig.json'), JSON.stringify({ compilerOptions: COMPILER_OPTIONS, files: ['guards.ts'] }));
    const result = spawnSync(process.execPath, [TSC, '-p', join(work, 'tsconfig.json')], {
      cwd: work, encoding: 'utf8', timeout: 160_000, maxBuffer: 32 * 1024 * 1024,
    });
    const output = `${result.stdout}${result.stderr}`;
    const failing = new Set<string>();
    const elsewhere: string[] = [];
    for (const line of output.split('\n')) {
      const at = /^guards\.ts\((\d+),\d+\): error/.exec(line);
      if (at) failing.add(checked.get(Number(at[1])) ?? `guards.ts line ${at[1]}`);
      else if (/error TS\d+/.test(line)) elsewhere.push(line);
    }
    assert.deepEqual(elsewhere, [], `the copy or the original does not compile:\n${output}`);
    assert.deepEqual([...failing].sort(), [],
      'these exports of packages/sdk/src/provider/ differ from the daemon module they copy: change the copy with the original');
    assert.equal(result.status, 0, output);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

/**
 * The exports of `module`'s check that fail once the daemon's original reads
 * `daemonText`. Compiled in process, the daemon file swapped in memory: the
 * repository is never written.
 */
function failingWithDaemon(module: string, daemonText: string): string[] {
  const exports = mirrorExports().filter((e) => e.module === module);
  assert.ok(exports.length > 0, `${module} has no export`);
  const { text, checked } = guardFile(exports);
  const guards = join(ORCHESTRATOR, 'sdk-provider-mirror-mutation', 'guards.ts');
  const overrides = new Map([[resolve(guards), text], [resolve(mirror.daemonModuleOf(module)), daemonText]]);
  const { options, errors } = ts.convertCompilerOptionsFromJson(COMPILER_OPTIONS, ORCHESTRATOR);
  assert.deepEqual(errors, []);
  const host = ts.createCompilerHost(options, true);
  const readFile = host.readFile.bind(host);
  const fileExists = host.fileExists.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.readFile = (name) => overrides.get(resolve(name)) ?? readFile(name);
  host.fileExists = (name) => overrides.has(resolve(name)) || fileExists(name);
  host.getSourceFile = (name, version, onError) => {
    const override = overrides.get(resolve(name));
    return override === undefined ? getSourceFile(name, version, onError) : ts.createSourceFile(name, override, version, true);
  };
  const program = ts.createProgram({ rootNames: [guards], options, host });
  const source = program.getSourceFile(guards);
  assert.ok(source, 'the generated check is not in the program');
  const failing = new Set<string>();
  for (const diagnostic of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]) {
    const line = diagnostic.start === undefined ? -1 : source.getLineAndCharacterOfPosition(diagnostic.start).line + 1;
    failing.add(checked.get(line) ?? `guards.ts line ${line}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
  }
  return [...failing].sort();
}

// The app reads the backend capabilities from the SDK's copy (`app/sdk-guards/
// sdk-mirrors.ts`), which no longer reaches the daemon: a rename in the daemon
// must stop here, or the app keeps reading a name the daemon no longer sends.
test('guard bites: the daemon renames a capability the app reads', { timeout: 60_000 }, () => {
  const daemon = readFileSync(mirror.daemonModuleOf('types.ts'), 'utf8');
  const from = "['worktree', 'timonMcp',";
  assert.ok(daemon.includes(from), `mutation anchor not found in the daemon's backends/types.ts: ${from}`);
  assert.deepEqual(failingWithDaemon('types.ts', daemon), [], 'the in-process check fails without a mutation');
  const failing = failingWithDaemon('types.ts', daemon.replace(from, "['worktree', 'timonTools',"));
  assert.ok(failing.includes('types.ts#BackendCapability'), `expected types.ts#BackendCapability to fail, got ${JSON.stringify(failing)}`);
});

test('the constants of the SDK provider contract equal the daemon\'s', async () => {
  let compared = 0;
  for (const module of mirror.mirrorModules()) {
    const copy = await import(pathToFileURL(join(mirror.MIRROR, module)).href) as Record<string, unknown>;
    const names = Object.keys(copy);
    if (!names.length) continue;
    const original = await import(pathToFileURL(mirror.daemonModuleOf(module)).href) as Record<string, unknown>;
    for (const name of names) {
      assert.ok(name in original, `${module}: the daemon module has no ${name}`);
      assert.deepEqual(copy[name], original[name], `${module}: ${name}`);
      assert.equal(Object.isFrozen(copy[name]), Object.isFrozen(original[name]), `${module}: ${name} frozen differently`);
      compared += 1;
    }
  }
  // The published entry carries exactly the copies' constants: a function there would be behaviour.
  const entry = await import(pathToFileURL(join(REPO, 'packages', 'sdk', 'src', 'provider.ts')).href) as Record<string, unknown>;
  const functions = Object.entries(entry).filter(([, value]) => typeof value === 'function').map(([name]) => name);
  assert.deepEqual(functions, [], '@timon-ai/sdk/provider exports behaviour: it reaches a plugin through ctx.provider.runtime');
  assert.ok(compared >= Object.keys(entry).length, `${compared} constants compared, ${Object.keys(entry).length} exported`);
});
