#!/usr/bin/env node
/**
 * Builds `@timon-ai/plugin-check` into `dist/`: JavaScript and declarations,
 * nothing else, with the compiler of the repository (no dependency is added to
 * the package for it).
 *
 *   node scripts/build.mjs [--out <dir>]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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

export function build(outDir = join(PACKAGE, 'dist')) {
  rmSync(outDir, { recursive: true, force: true });
  const result = spawnSync(process.execPath, [compiler(), '-p', join(PACKAGE, 'tsconfig.build.json'), '--outDir', outDir], {
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    console.error('The plugin checks did not build.');
    process.exit(result.status ?? 1);
  }
  return outDir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--out');
  const out = build(at > 0 ? resolve(process.argv[at + 1] ?? '') : undefined);
  console.log(`@timon-ai/plugin-check built into ${out}`);
}
