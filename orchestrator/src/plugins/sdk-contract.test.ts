/**
 * The daemon reads the plugin contract (`packages/sdk/src/contract/`, MIT)
 * through declarations generated from it (`plugins/sdk-contract/*.d.ts`): it
 * compiles with `rootDir: src`, which refuses a source file of another package,
 * and it must never load a module of the SDK at run time (the packaged daemon
 * ships `dist/` alone). Three promises keep that layout sound:
 *
 *   - the declarations are exactly what the generator writes from the contract;
 *   - the daemon names them type-only (a declaration has no JavaScript behind
 *     it: a value import compiles and then fails at run time);
 *   - the three values the contract carries have a daemon copy equal to it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { API_ERROR_CODE, apiError } from '../api-error.js';
import { PLUGIN_EVENT_KINDS } from './event-kinds.js';
import { PLUGIN_API_VERSION } from './manifest.js';

const SRC = resolve(import.meta.dirname, '..');
const REPO = resolve(SRC, '..', '..');
const SDK_CONTRACT = join(REPO, 'packages', 'sdk', 'src', 'contract');
const rel = (p: string): string => relative(REPO, p).split('\\').join('/');

type Generator = {
  render(): Record<string, string>;
  staleFiles(files?: Record<string, string>): string[];
};

test('the contract declarations are those the generator writes from the SDK', async () => {
  const generator = await import(pathToFileURL(join(REPO, 'packages', 'sdk', 'scripts', 'gen-daemon-contract.mjs')).href) as Generator;
  const files = generator.render();
  const leaves = readdirSync(SDK_CONTRACT).filter((f) => f.endsWith('.ts')).length;
  assert.equal(Object.keys(files).length, leaves, 'one declaration per contract leaf');
  assert.deepEqual(generator.staleFiles(files), [],
    'the declarations of plugins/sdk-contract/ differ from the contract: run `node packages/sdk/scripts/gen-daemon-contract.mjs`');
});

/** Every `.ts` file of the daemon, tests included. */
function daemonFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'sdk-contract' ? [] : daemonFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

/** Specifiers a file names, and whether each naming is type-only. */
function references(file: string): Array<{ specifier: string; typeOnly: boolean; line: number }> {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: Array<{ specifier: string; typeOnly: boolean; line: number }> = [];
  const at = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly = !!clause && (clause.isTypeOnly
        || (!clause.name && !!clause.namedBindings && ts.isNamedImports(clause.namedBindings)
          && clause.namedBindings.elements.every((e) => e.isTypeOnly)));
      found.push({ specifier: node.moduleSpecifier.text, typeOnly, line: at(node) });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const typeOnly = node.isTypeOnly
        || (!!node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.every((e) => e.isTypeOnly));
      found.push({ specifier: node.moduleSpecifier.text, typeOnly, line: at(node) });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      found.push({ specifier: node.argument.literal.text, typeOnly: true, line: at(node) });
    } else if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
      found.push({ specifier: node.arguments[0].text, typeOnly: false, line: at(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('the daemon names the contract declarations type-only', () => {
  const files = daemonFiles(SRC);
  assert.ok(files.length > 500, 'the scan no longer reads the daemon');
  const values: string[] = [];
  let named = 0;
  for (const file of files) {
    for (const { specifier, typeOnly, line } of references(file)) {
      if (!specifier.includes('sdk-contract/')) continue;
      named += 1;
      if (!typeOnly) values.push(`${rel(file)}:${line} → ${specifier}`);
    }
  }
  assert.ok(named > 100, `only ${named} references to the contract: the scan no longer sees them`);
  assert.deepEqual(values, [],
    'a value imported from a contract declaration has no JavaScript behind it: use `import type`, or the daemon copy of the value (api-error.ts, plugins/event-kinds.ts, plugins/manifest.ts)');
});

test('the daemon sources never name the SDK package', () => {
  const stray: string[] = [];
  for (const file of daemonFiles(SRC).filter((f) => !f.endsWith('.test.ts'))) {
    for (const { specifier, line } of references(file)) {
      if (specifier.includes('packages/sdk') || specifier.startsWith('@timon-ai/sdk')) stray.push(`${rel(file)}:${line} → ${specifier}`);
    }
  }
  assert.deepEqual(stray, [], 'the packaged daemon ships dist/ alone: name the contract through plugins/sdk-contract/, type-only');
});

test('the daemon copies of the contract values equal the contract', async () => {
  const manifest = await import(pathToFileURL(join(SDK_CONTRACT, 'manifest.ts')).href) as { PLUGIN_API_VERSION: number };
  const events = await import(pathToFileURL(join(SDK_CONTRACT, 'events.ts')).href) as { PLUGIN_EVENT_KINDS: readonly string[] };
  const errors = await import(pathToFileURL(join(SDK_CONTRACT, 'api-error.ts')).href) as {
    API_ERROR_CODE: RegExp; apiError: typeof apiError;
  };
  assert.equal(PLUGIN_API_VERSION, manifest.PLUGIN_API_VERSION);
  assert.deepEqual([...PLUGIN_EVENT_KINDS], [...events.PLUGIN_EVENT_KINDS]);
  assert.equal(Object.isFrozen(PLUGIN_EVENT_KINDS), Object.isFrozen(events.PLUGIN_EVENT_KINDS));
  assert.equal(API_ERROR_CODE.source, errors.API_ERROR_CODE.source);
  assert.equal(API_ERROR_CODE.flags, errors.API_ERROR_CODE.flags);
  // Same body, line for line: a behaviour sample would miss a branch nobody thought to try.
  assert.equal(apiError.toString(), errors.apiError.toString());
  const params = { slug: 'acme', count: 2, nan: Number.NaN, nested: { a: 1 }, flag: true };
  assert.deepEqual(apiError('slug_taken', 'taken', params), errors.apiError('slug_taken', 'taken', params));
  assert.throws(() => apiError('Not_ok', 'x'), TypeError);
  assert.throws(() => errors.apiError('Not_ok', 'x'), TypeError);
});
