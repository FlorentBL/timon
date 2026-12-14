/**
 * An official provider is written like a third-party one (`docs/PROVIDERS-SDK.md` § 12.1):
 * against `ctx.provider` and nothing else. The day a provider imports `orchestrator/src`
 * it stops being a plugin and becomes core code in the wrong directory, and a fix the SDK
 * lacks is hidden instead of added to it.
 *
 * The guard reads every provider listed in `builtin-plugins.json` and refuses any import
 * specifier that is not a Node built-in, the SDK, or a file inside the plugin's own package.
 * The conformance bench, `@timon-ai/provider-testing`, is AGPL and a test devDependency: a
 * test file may import it, the code the plugin ships may not, so no AGPL code leaves with it.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const { readBuiltinList } = await import('../plugins/builtin.js');

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const STATIC_IMPORT = /\b(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT = /\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Every module specifier a source text imports, comments excluded. */
export function importSpecifiers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  return [...[...code.matchAll(STATIC_IMPORT)], ...[...code.matchAll(DYNAMIC_IMPORT)]].map((match) => match[1]!);
}

const BENCH = '@timon-ai/provider-testing';

/**
 * Whether `file` of the package at `dir` is a test file: under `test/`, or named `*.test.*`,
 * and never shipped code (`lib/`, `src/`, an entry of the manifest).
 */
export function isTestFile(file: string, dir: string, entries: ReadonlySet<string> = new Set()): boolean {
  const resolved = resolve(file);
  if (entries.has(resolved)) return false;
  const segments = relative(dir, resolved).split(sep);
  if (segments[0] === 'lib' || segments[0] === 'src') return false;
  return segments[0] === 'test' || /\.test\.[^.]+$/.test(segments[segments.length - 1] ?? '');
}

/** Why `specifier`, imported from `file` of the package at `dir`, is not allowed; null when it is. */
export function importProblem(
  specifier: string,
  file: string,
  dir: string,
  entries: ReadonlySet<string> = new Set(),
): string | null {
  if (specifier.startsWith('node:')) return null;
  if (specifier === '@timon-ai/sdk' || specifier.startsWith('@timon-ai/sdk/')) return null;
  if (specifier === BENCH || specifier.startsWith(`${BENCH}/`)) {
    return isTestFile(file, dir, entries)
      ? null
      : `\`${specifier}\` is the AGPL conformance bench: only a test file may import it, never shipped code`;
  }
  if (specifier.startsWith('.') || isAbsolute(specifier)) {
    const target = resolve(dirname(file), specifier);
    const rel = relative(dir, target);
    return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
      ? `\`${specifier}\` leaves the plugin's package (a missing SDK facade is added to the SDK, never reached around)`
      : null;
  }
  return `\`${specifier}\` is neither a Node built-in nor the SDK`;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules') return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(?:js|mjs|cjs|ts|mts)$/.test(name) ? [path] : [];
  });
}

/**
 * The browser half of a provider package (`exports["./client"]`) runs in the page, where the
 * host provides what `timon.client.external` names (React, `@timon/ui`): those are its SDK.
 */
function clientExternals(dir: string): { file: string; external: Set<string> } | null {
  try {
    const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      exports?: Record<string, unknown>;
      timon?: { client?: { external?: unknown } };
    };
    const entry = json.exports?.['./client'];
    const external = json.timon?.client?.external;
    if (typeof entry !== 'string' || !Array.isArray(external)) return null;
    return { file: resolve(dir, entry), external: new Set(external.filter((name): name is string => typeof name === 'string')) };
  } catch {
    return null;
  }
}

/** Every file the manifest of the package at `dir` names as an entry (`main`, `module`, `exports`). */
function manifestEntries(dir: string): Set<string> {
  const entries = new Set<string>();
  const collect = (value: unknown): void => {
    if (typeof value === 'string') entries.add(resolve(dir, value));
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') Object.values(value).forEach(collect);
  };
  try {
    const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Record<string, unknown>;
    collect([json.main, json.module, json.exports]);
  } catch {
    // No readable manifest: nothing is an entry, `lib/` and `src/` stay shipped code.
  }
  return entries;
}

/** What the files of the package at `dir` import that they may not. */
function packageProblems(dir: string): string[] {
  const client = clientExternals(dir);
  const entries = manifestEntries(dir);
  return sourceFiles(dir).flatMap((file) =>
    importSpecifiers(readFileSync(file, 'utf8')).flatMap((specifier) => {
      if (client && file === client.file && client.external.has(specifier)) return [];
      const problem = importProblem(specifier, file, dir, entries);
      return problem ? [`${relative(dir, file)}: ${problem}`] : [];
    }));
}

function isProviderPackage(dir: string): boolean {
  try {
    const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { timon?: { kind?: string | string[] } };
    const kind = json.timon?.kind;
    return Array.isArray(kind) ? kind.includes('provider') : kind === 'provider';
  } catch {
    return false;
  }
}

test('the guard itself: what it lets through and what it refuses', () => {
  const dir = join(ROOT, 'official-providers', 'x');
  const file = join(dir, 'lib', 'index.js');
  const source = [
    "import { join } from 'node:path';",
    "import type { X } from '@timon-ai/sdk/provider';",
    "import { y } from './grok.js';",
    "export { z } from '../lib/other.js';",
    "const a = await import('../../../src/backends/types.js');",
    "const b = require('express');",
    "// import { c } from '../../src/agent.js';",
  ].join('\n');
  const found = importSpecifiers(source);
  assert.deepEqual(found, [
    'node:path', '@timon-ai/sdk/provider', './grok.js', '../lib/other.js', '../../../src/backends/types.js', 'express',
  ]);
  assert.deepEqual(found.map((specifier) => importProblem(specifier, file, dir) === null), [true, true, true, true, false, false]);

  // The AGPL bench: accepted in a test file, refused in the code the plugin ships.
  const bench = '@timon-ai/provider-testing';
  assert.equal(importProblem(bench, join(dir, 'test', 'conformance.test.mjs'), dir), null);
  assert.equal(importProblem(`${bench}/fixtures`, join(dir, 'test', 'helpers', 'host.mjs'), dir), null);
  assert.equal(importProblem(bench, join(dir, 'conformance.test.mjs'), dir), null);
  assert.match(importProblem(bench, file, dir) ?? '', /only a test file/);
  assert.match(importProblem(bench, join(dir, 'src', 'index.ts'), dir) ?? '', /only a test file/);
  assert.match(importProblem(bench, join(dir, 'lib', 'index.test.js'), dir) ?? '', /only a test file/);
  const entry = join(dir, 'test', 'entry.test.js');
  assert.match(importProblem(bench, entry, dir, new Set([entry])) ?? '', /only a test file/);
});

/** The provider templates of `examples/` that carry code: written as a third party writes, so held to the same rule. */
function exampleProviders(): Array<{ name: string; dir: string }> {
  const examples = resolve(ROOT, '..', 'examples');
  return readdirSync(examples)
    .map((name) => ({ name, dir: join(examples, name) }))
    .filter(({ dir }) => isProviderPackage(dir) && existsSync(join(dir, 'lib')));
}

test('the provider templates of examples/ import only Node built-ins and the SDK, and Cursor is one of them', () => {
  const found = exampleProviders();
  assert.ok(found.some(({ name }) => name === 'plugin-provider-cursor'), 'the Cursor template is covered');
  // Its browser half imports what the host gives the page, nothing more.
  assert.ok(found.some(({ name }) => name === 'plugin-provider-section'), 'a template with a browser half is covered');
  for (const { name, dir } of found) assert.deepEqual(packageProblems(dir), [], `${name} reaches around the SDK`);
});

test('every official provider imports only Node built-ins and the SDK', () => {
  const providers = readBuiltinList(ROOT).filter(({ source }) => isProviderPackage(resolve(ROOT, source)));
  assert.ok(providers.some((p) => p.pkg === '@timon-ai/provider-claude'));
  assert.ok(providers.some((p) => p.pkg === '@timon-ai/provider-kimi'));
  assert.ok(providers.some((p) => p.pkg === '@timon-ai/provider-zai'));
  for (const { pkg, source } of providers) {
    const dir = resolve(ROOT, source);
    assert.ok(existsSync(dir), `${pkg}: ${dir} is missing`);
    assert.deepEqual(packageProblems(dir), [], `${pkg} reaches around the SDK`);
  }
});
