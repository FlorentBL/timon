#!/usr/bin/env node
/**
 * Builds `@timon-ai/provider-testing` into `dist/`: JavaScript and declarations,
 * nothing else, with the compiler of the repository (no dependency is added to the
 * package for it).
 *
 *   node scripts/build.mjs [--out <dir>]
 *
 * The output keeps the repository's layout (`dist/packages/provider-testing/src/…`,
 * `dist/orchestrator/src/…`, `dist/packages/sdk/src/…`): the bench drives a
 * dialect with the daemon's own provider runtime, whose modules live in the
 * daemon's tree but reach nothing else of it (`orchestrator/src/backends/
 * sdk-closure.test.ts` pins them), and reads the provider contract's types and
 * constants from the SDK. Those daemon modules are AGPL, which is why the bench
 * is a package of its own: a test-only dependency, never shipped with a plugin.
 * `exports` in `package.json` hides the paths from the consumer.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { productCredentialDirs, render, TARGET } from './gen-product-credential-dirs.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE = resolve(HERE, '..');

/** The compiler: `TIMON_TSC` if set, else the repository's own. */
export function compiler() {
  const candidates = [
    process.env.TIMON_TSC,
    join(PACKAGE, '..', '..', 'orchestrator', 'node_modules', 'typescript', 'bin', 'tsc'),
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    console.error('No TypeScript compiler found. Set TIMON_TSC to the path of tsc, or build from a checkout that has orchestrator/node_modules.');
    process.exit(1);
  }
  return found;
}

/**
 * The bench carries the product's sign-in folders as a copy of the official manifests
 * (`src/product-credential-dirs.ts`): a stale copy would let a provider's own test accept a
 * folder the daemon refuses, so it is never published.
 */
function assertCredentialDirsFresh() {
  if (readFileSync(TARGET, 'utf8') !== render(productCredentialDirs())) {
    console.error(`${TARGET} is stale: run \`node packages/provider-testing/scripts/gen-product-credential-dirs.mjs\`.`);
    process.exit(1);
  }
}

export function build(outDir = join(PACKAGE, 'dist')) {
  assertCredentialDirsFresh();
  rmSync(outDir, { recursive: true, force: true });
  const result = spawnSync(process.execPath, [compiler(), '-p', join(PACKAGE, 'tsconfig.build.json'), '--outDir', outDir], {
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    console.error('The provider bench did not build.');
    process.exit(result.status ?? 1);
  }
  return outDir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--out');
  const out = build(at > 0 ? resolve(process.argv[at + 1] ?? '') : undefined);
  console.log(`@timon-ai/provider-testing built into ${out}`);
}
