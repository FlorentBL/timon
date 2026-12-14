/**
 * Builds the two code entry points of the SDK (`@timon-ai/sdk`, `/provider`) into
 * `dist/`: JavaScript and declarations, nothing else, with the compiler of the
 * repository (no dependency is added to the package for it), plus `dist/ui.d.ts`
 * (`@timon-ai/sdk/ui`), copied as is.
 *
 *   node scripts/build.mjs [--out <dir>]
 *
 * Everything the entries reach lives in `src/`, under this package's MIT licence:
 * the hand-written plugin contract (`src/contract/`), the provider contract
 * (`src/provider/`, types and the contract's constants) and Express's `Router` as
 * a declaration-only dependency. `dist/` mirrors `src/`. The only values the main
 * entry carries are `PLUGIN_API_VERSION` (and its alias `apiVersion`) and
 * `apiError`; `/provider` carries the provider contract's constants.
 *
 * `ui.d.ts` only declares ambient modules (`@timon/ui`, …) that the daemon
 * serves to the browser: `tsc` never emits a declaration file it reads, hence
 * the copy.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE = resolve(HERE, '..');

/** The compiler: `TIMON_TSC` if set, else the repository's own. */
function compiler() {
  const candidates = [
    process.env.TIMON_TSC,
    join(PACKAGE, '..', '..', 'orchestrator', 'node_modules', 'typescript', 'bin', 'tsc'),
    join(PACKAGE, 'node_modules', 'typescript', 'bin', 'tsc'),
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
    console.error('The SDK did not build.');
    process.exit(result.status ?? 1);
  }
  copyFileSync(join(PACKAGE, 'src', 'ui.d.ts'), join(outDir, 'ui.d.ts'));
  return outDir;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--out');
  const out = build(at > 0 ? resolve(process.argv[at + 1] ?? '') : undefined);
  console.log(`@timon-ai/sdk built into ${out}`);
}
