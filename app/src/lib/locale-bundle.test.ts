/**
 * No dictionary in the JavaScript bundle, English included (task 01c14e5b,
 * docs/I18N.md): the English one put 600 KB into the root layout, loaded by
 * every page. Every language is now fetched, which holds two conditions:
 *
 *  - no source imports a dictionary file, or it lands back in a chunk;
 *  - nothing calls `t()` while a module loads: before `LocaleProvider` has
 *    the dictionaries in, the call would return the bare key, frozen for the
 *    life of the page.
 *
 * Measuring the bytes needs a production build (`scripts/measure-bundle.mjs`,
 * docs/BUNDLE-SIZE.md); these two checks are what keeps the cut, read from
 * the sources.
 */
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * A few kilobytes read whole by a renderer that has no `t()` (the vault
 * graph's own markup). Each entry is a deliberate exception, not a pattern.
 */
const DICTIONARY_IMPORTS_ALLOWED = new Set([
  'vendor/vault-graph/markup.ts',
  'plugins-client/vault/brain-disc.tsx',
]);

/** The product's translator: what `t()` reads from. */
const TRANSLATOR = /from\s+['"](?:@\/lib\/i18n|\.{1,2}\/(?:\.\.\/)*(?:lib\/)?i18n)['"]/;
const READERS = new Set(['t', 'sourceText', 'hasKey']);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(?:ts|tsx|mts|mjs)$/.test(entry.name) && !/\.test\.|\.fixture\./.test(entry.name) ? [path] : [];
  });
}

const FILES = sources(SRC).map((path) => ({ path, name: relative(SRC, path).split(sep).join('/'), text: readFileSync(path, 'utf8') }));

test('no source imports a dictionary file: every language is fetched', () => {
  const offenders = FILES
    .filter((file) => !DICTIONARY_IMPORTS_ALLOWED.has(file.name))
    .filter((file) => /from\s+['"](?:@\/locales\/|(?:\.\.\/)+locales\/)(?!\.generated\/catalog['"])/.test(file.text) || /locales\/\.generated\/en['"]/.test(file.text))
    .map((file) => file.name);
  assert.deepEqual(offenders, [], 'a dictionary imported here goes back into the bundle; read it through t()');
});

test('nothing calls t() while a module loads: the dictionaries are not in yet', () => {
  const offenders: string[] = [];
  for (const file of FILES) {
    if (!TRANSLATOR.test(file.text)) continue;
    const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, file.path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const visit = (node: ts.Node): void => {
      // Inside a function the call runs at render or on an event, after the provider.
      if (ts.isFunctionLike(node)) return;
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && READERS.has(node.expression.text)) {
        offenders.push(`${file.name}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.getText().slice(0, 60)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual(offenders, [], 'move the call into the function that renders or uses the text');
});
