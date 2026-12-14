#!/usr/bin/env node
/**
 * Writes `orchestrator/src/plugins/sdk-contract/*.d.ts`: the declarations of the
 * plugin contract (`src/contract/`), as the daemon reads them.
 *
 *   node scripts/gen-daemon-contract.mjs           # rewrite the declarations
 *   node scripts/gen-daemon-contract.mjs --check   # exit 1 when they are stale
 *
 * Why a generated copy: the contract is MIT and lives in this package, the daemon
 * is AGPL and compiles with `rootDir: src`. TypeScript refuses a source file
 * outside `rootDir` in the program, even one reached by `import type` (TS6059),
 * and moving `rootDir` would move every file of `dist/`. A declaration file is
 * exempt: the daemon names the contract through these, type-only (a declaration
 * has no JavaScript behind it), and keeps its own copy of the three values the
 * contract carries (`PLUGIN_API_VERSION`, `apiError` / `API_ERROR_CODE`,
 * `PLUGIN_EVENT_KINDS`), held equal by tests. The source of truth stays here:
 * `plugins/sdk-contract.test.ts` refuses a stale copy.
 *
 * The declarations are what `tsc` emits for the contract, with each specifier
 * that leaves `src/contract/` rewritten to stay valid from the daemon's folder:
 * a module of the provider contract (`src/provider/`, the SDK's MIT copy of the
 * daemon's provider kit) is named by the daemon module it copies
 * (`provider-mirror.mjs`), so the daemon checks its plugin context against its
 * own provider types, held equal to the copy by `backends/sdk-provider-mirror.test.ts`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { daemonModuleOf, MIRROR } from './provider-mirror.mjs';

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(PACKAGE, '..', '..');
export const CONTRACT = join(PACKAGE, 'src', 'contract');
export const TARGET = join(REPO, 'orchestrator', 'src', 'plugins', 'sdk-contract');

function compiler() {
  const candidates = [process.env.TIMON_TSC, join(REPO, 'orchestrator', 'node_modules', 'typescript', 'bin', 'tsc')].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('No TypeScript compiler found (set TIMON_TSC).');
  return found;
}

const posix = (p) => p.split(sep).join('/');

/** A specifier written in `src/contract/<file>`, as the same file in `TARGET` must write it. */
function rewrite(specifier) {
  if (!specifier.startsWith('.')) return specifier;
  let absolute = resolve(CONTRACT, specifier);
  if (dirname(absolute) === CONTRACT) return specifier;
  if (absolute.startsWith(MIRROR + sep)) {
    absolute = daemonModuleOf(relative(MIRROR, absolute).replace(/\.js$/, '.ts')).replace(/\.ts$/, '.js');
  }
  const moved = posix(relative(TARGET, absolute));
  return moved.startsWith('.') ? moved : `./${moved}`;
}

/** `{ '<leaf>.d.ts': text }`: the declarations of every contract leaf, ready for `TARGET`. */
export function render() {
  const leaves = readdirSync(CONTRACT).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts')).sort();
  const work = mkdtempSync(join(tmpdir(), 'timon-sdk-contract-'));
  try {
    const out = join(work, 'out');
    const config = join(work, 'tsconfig.json');
    writeFileSync(config, JSON.stringify({
      extends: join(PACKAGE, 'tsconfig.build.json'),
      compilerOptions: { outDir: out, declaration: true, emitDeclarationOnly: true, newLine: 'lf', removeComments: false },
      files: leaves.map((leaf) => join(CONTRACT, leaf)),
      include: [],
    }));
    const result = spawnSync(process.execPath, [compiler(), '-p', config], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`the contract does not compile:\n${result.stdout}${result.stderr}`);
    const emitted = join(out, posix(relative(join(PACKAGE, 'src'), CONTRACT)));
    const files = {};
    for (const leaf of leaves) {
      const name = leaf.replace(/\.ts$/, '.d.ts');
      const body = readFileSync(join(emitted, name), 'utf8')
        .replace(/(\bfrom\s*|\bimport\s*\(\s*)(['"])([^'"]+)\2/g, (_, head, quote, spec) => `${head}${quote}${rewrite(spec)}${quote}`);
      files[name] = `// Generated from packages/sdk/src/contract/${leaf} by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.\n${body}`;
    }
    return files;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Names of the declarations that differ from (or are missing in, or are extra to) `TARGET`. */
export function staleFiles(files = render()) {
  const present = existsSync(TARGET) ? readdirSync(TARGET) : [];
  const stale = Object.entries(files)
    .filter(([name, text]) => !present.includes(name) || readFileSync(join(TARGET, name), 'utf8') !== text)
    .map(([name]) => name);
  return [...stale, ...present.filter((name) => !(name in files))].sort();
}

export function write(files = render()) {
  mkdirSync(TARGET, { recursive: true });
  for (const name of readdirSync(TARGET)) if (!(name in files)) rmSync(join(TARGET, name));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(TARGET, name), text);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = staleFiles();
    if (stale.length) {
      console.error(`stale contract declarations in ${TARGET}: ${stale.join(', ')}. Run \`node packages/sdk/scripts/gen-daemon-contract.mjs\`.`);
      process.exit(1);
    }
    console.log('contract declarations up to date');
  } else {
    write();
    console.log(`contract declarations written into ${TARGET}`);
  }
}
