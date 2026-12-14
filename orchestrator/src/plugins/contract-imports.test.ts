/**
 * The leaves of `packages/sdk/src/contract/` are the public plugin contract: the
 * SDK entry names them, and a leaf that imports the daemon drags the daemon into
 * every plugin's types (TODO #512, volet 3), and its AGPL sources into the MIT
 * package. So a leaf imports other leaves and the provider contract the SDK
 * carries (`packages/sdk/src/provider/`, types only), and nothing else, except
 * through the one door pinned below (`MANDATED_DOORS`):
 *
 *   - `http.ts` re-exports Express's `Router`, what `ctx.router()` returns.
 *
 * The provider door (`provider-kit.ts`, arbitrated 2026-10-29) is gone: the
 * provider kit's types now live in the package as an MIT copy, held equal to
 * the daemon by `backends/sdk-provider-mirror.test.ts`.
 *
 * Every form a module can be named in counts: `import`, `export … from`,
 * `import('…')` in a type position, and a dynamic `import()` or `require()`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const CONTRACT = join(REPO, 'packages', 'sdk', 'src', 'contract');
const rel = (p: string): string => relative(REPO, p).split('\\').join('/');
const PROVIDER_CONTRACT = rel(join(REPO, 'packages', 'sdk', 'src', 'provider')) + '/';

/**
 * The only modules a leaf may name outside `contract/` and the provider contract,
 * per door. A closed list, arbitrated 2026-10-29 (TODO #512, volet 3): the HTTP
 * door keeps Express's `Router`, since a structural interface would narrow the
 * public contract; the published package declares `@types/express` (volet 5).
 * A second door is a new decision, not an edit of this list.
 */
const MANDATED_DOORS: Record<string, readonly string[]> = {
  'http.ts': ['express'],
};

type Reference = { specifier: string; typeOnly: boolean };

/** Every module specifier a source file names, and whether the naming is type-only. */
function references(file: string): Reference[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: Reference[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly = !clause || clause.isTypeOnly
        || (!clause.name && !!clause.namedBindings && ts.isNamedImports(clause.namedBindings)
          && clause.namedBindings.elements.every((e) => e.isTypeOnly));
      // A bare `import 'x'` runs x: never type-only.
      found.push({ specifier: node.moduleSpecifier.text, typeOnly: !!clause && typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly = node.isTypeOnly
        || (!!node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.every((e) => e.isTypeOnly));
      found.push({ specifier: node.moduleSpecifier.text, typeOnly });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      found.push({ specifier: node.argument.literal.text, typeOnly: true });
    } else if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      found.push({ specifier: node.arguments[0].text, typeOnly: false });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** A relative specifier as a repository path (`.js` written for a `.ts` source); a package name as is. */
function target(from: string, specifier: string): string {
  if (!specifier.startsWith('.')) return specifier;
  const resolved = resolve(dirname(from), specifier);
  const source = resolved.replace(/\.js$/, '.ts');
  return rel(existsSync(source) ? source : resolved);
}

const leaves = readdirSync(CONTRACT).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).sort();

test('a contract leaf names only other leaves, the provider contract (types only), or what its door allows', () => {
  const contractDir = rel(CONTRACT) + '/';
  const stray: string[] = [];
  const values: string[] = [];
  for (const leaf of leaves) {
    const file = join(CONTRACT, leaf);
    for (const { specifier, typeOnly } of references(file)) {
      const to = target(file, specifier);
      if (to.startsWith(contractDir) && !to.slice(contractDir.length).includes('/')) continue;
      if (MANDATED_DOORS[leaf]?.includes(to)) continue;
      if (to.startsWith(PROVIDER_CONTRACT) && existsSync(resolve(REPO, to))) {
        if (!typeOnly) values.push(`${leaf} → ${specifier}`);
        continue;
      }
      stray.push(`${leaf} → ${specifier}`);
    }
  }
  assert.deepEqual(stray, [], 'the plugin contract reaches the daemon. Spell the type out in a leaf (see type-equality.ts for the guard), or take a new decision: the doors are a closed list (MANDATED_DOORS).');
  // The daemon reads the contract through declarations pointed at its own provider modules
  // (gen-daemon-contract.mjs): a value import would point at a module of the SDK it never loads.
  assert.deepEqual(values, [], 'a contract leaf imports a value from the provider contract: name it type-only');
});

test('the doors only re-export types', () => {
  for (const door of Object.keys(MANDATED_DOORS)) {
    const file = join(CONTRACT, door);
    assert.ok(existsSync(file), `door ${door} is gone: remove it from MANDATED_DOORS so the list stays the truth`);
    const refs = references(file);
    assert.ok(refs.length > 0, `door ${door} names nothing: remove it from MANDATED_DOORS`);
    assert.deepEqual(refs.filter((r) => !r.typeOnly).map((r) => r.specifier), [], `${door} carries a value: a door lets types through, never code`);
    const named = new Set(refs.map((r) => target(file, r.specifier)));
    assert.deepEqual(MANDATED_DOORS[door].filter((t) => !named.has(t)), [], `${door} no longer names these: remove them from MANDATED_DOORS`);
  }
});

/**
 * The closure of the SDK entry `@timon-ai/sdk` (TODO #512, volet 4): what a plugin
 * author's compiler loads when it imports the contract. Up to the door, it is
 * pinned edge by edge: the entry and its own dictation types, the leaves, the
 * provider contract, and the door's target, named by its door. Nowhere may the
 * daemon show up.
 */
const SDK_ENTRY = resolve(REPO, 'packages/sdk/src/index.ts');
const CONTRACT_DIR = rel(CONTRACT) + '/';
const isLeaf = (to: string): boolean => to.startsWith(CONTRACT_DIR) && !to.slice(CONTRACT_DIR.length).includes('/');
const isProviderContract = (to: string): boolean => to.startsWith(PROVIDER_CONTRACT);

/**
 * Who may name what outside `contract/` and the provider contract: the entry its
 * own dictation types, and each door its targets. Adding to this map is a decision.
 */
const ENTRY_EDGES: Record<string, readonly string[]> = {
  'packages/sdk/src/index.ts': ['packages/sdk/src/dictation.ts'],
  'packages/sdk/src/dictation.ts': [],
  ...Object.fromEntries(Object.entries(MANDATED_DOORS).map(([door, targets]) => [CONTRACT_DIR + door, targets])),
};

/**
 * Never in the entry's closure: the daemon's database, licences, vault, host
 * adapter and kernel, nor any other module of the daemon (the last test).
 */
const FORBIDDEN = [/^orchestrator\/src\/db(\.ts|\/)/, /^orchestrator\/src\/license\//, /^orchestrator\/src\/secrets\//,
  /^orchestrator\/src\/host\//, /^orchestrator\/src\/kernel\//, /^@deepseek-ai\/cordis/, /^better-sqlite3$/, /^zod(\/|$)/];

/** Every edge the SDK entry walks, from the entry to the last module it reaches. */
function entryClosure(): Array<[from: string, to: string]> {
  const edges: Array<[string, string]> = [];
  const walked = new Set<string>([rel(SDK_ENTRY)]);
  const queue = [SDK_ENTRY];
  while (queue.length) {
    const file = queue.shift()!;
    const from = rel(file);
    for (const { specifier } of references(file)) {
      const to = target(file, specifier);
      edges.push([from, to]);
      if (walked.has(to)) continue;
      walked.add(to);
      if (specifier.startsWith('.') && existsSync(resolve(REPO, to))) queue.push(resolve(REPO, to));
    }
  }
  return edges;
}

test('the SDK entry reaches only contract leaves, the provider contract, and the door target through its door', () => {
  const edges = entryClosure();
  const stray = edges.filter(([from, to]) => !isLeaf(to) && !ENTRY_EDGES[from]?.includes(to)
    && !(isProviderContract(to) && (isLeaf(from) || isProviderContract(from) || from === rel(SDK_ENTRY)))
    && !(isProviderContract(from) && to.startsWith('node:')));
  assert.deepEqual(stray.map(([from, to]) => `${from} → ${to}`), [],
    'the SDK entry names a module outside packages/sdk/src/. Name it through a leaf (spell the type out, guard it with type-equality.ts), or take a new decision: the doors are a closed list.');
  const missing = Object.entries(ENTRY_EDGES).flatMap(([from, targets]) => targets.map((to) => [from, to] as const))
    .filter(([from, to]) => !edges.some(([f, t]) => f === from && t === to));
  assert.deepEqual(missing.map(([from, to]) => `${from} → ${to}`), [], 'pinned edges the SDK entry no longer walks: remove them so the list stays the truth');
});

test('the SDK entry never reaches the daemon', () => {
  const forbidden = entryClosure().filter(([, to]) => FORBIDDEN.some((re) => re.test(to)));
  assert.deepEqual(forbidden.map(([from, to]) => `${to} (named by ${from})`), [], 'the SDK entry drags the daemon into every plugin');
});

/**
 * The closure of the SDK entry, file by file: the package's own sources and
 * nothing of `orchestrator/`. The SDK is MIT and the daemon AGPL: a daemon module
 * in this walk ships in the package.
 */
test('the SDK entry reaches no file of orchestrator/ and no other package', () => {
  const edges = entryClosure();
  const daemon = edges.filter(([, to]) => to.startsWith('orchestrator/'));
  assert.deepEqual(daemon.map(([from, to]) => `${to} (named by ${from})`), [],
    'the SDK entry reaches the daemon: the package is MIT, the daemon AGPL');
  const own = edges.map(([, to]) => to).filter((to) => to.startsWith('packages/'));
  assert.deepEqual(own.filter((to) => !to.startsWith('packages/sdk/src/')), [], 'the SDK entry reaches another package');
});
