#!/usr/bin/env node
/**
 * Writes `orchestrator/src/plugins/plugin-check/`: the daemon's copy of this
 * package's modules, byte for byte under a one-line header.
 *
 *   node scripts/gen-daemon-copy.mjs           # rewrite the copy
 *   node scripts/gen-daemon-copy.mjs --check   # exit 1 when it is stale
 *
 * Why a copy: the daemon compiles with `rootDir: src`, and TypeScript refuses a
 * source file outside `rootDir` in the program (TS6059); moving `rootDir` would
 * move every file of `dist/`. The package reaches nothing but Node's built-ins
 * and its own modules, so its files compile unchanged in the daemon's tree.
 * The source of truth stays here: `plugins/plugin-check-copy.test.ts` refuses
 * a stale copy, and the daemon's own judges are handed in by
 * `plugins/preship-check.ts`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(PACKAGE, '..', '..');
export const SOURCE = join(PACKAGE, 'src');
export const TARGET = join(REPO, 'orchestrator', 'src', 'plugins', 'plugin-check');

const isModule = (name) => name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts');

/** The files the copy must hold, by name: each module of `src/` under its header. */
export function render() {
  const out = {};
  for (const name of readdirSync(SOURCE).filter(isModule).sort()) {
    const body = readFileSync(join(SOURCE, name), 'utf8');
    out[name] = `// Generated from packages/plugin-check/src/${name} by packages/plugin-check/scripts/gen-daemon-copy.mjs: do not edit.\n${body}`;
  }
  return out;
}

/** The names of the copy that differ from `render()`, or that should not be there. */
export function staleFiles() {
  const want = render();
  const have = existsSync(TARGET) ? readdirSync(TARGET).filter((n) => n.endsWith('.ts')) : [];
  const stale = Object.keys(want).filter((name) => !have.includes(name) || readFileSync(join(TARGET, name), 'utf8') !== want[name]);
  return [...stale, ...have.filter((name) => !(name in want))].sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = staleFiles();
    if (stale.length) {
      console.error(`stale copy in ${TARGET}: ${stale.join(', ')}. Run \`node packages/plugin-check/scripts/gen-daemon-copy.mjs\`.`);
      process.exit(1);
    }
    console.log('the daemon copy of @timon-ai/plugin-check is up to date');
  } else {
    const want = render();
    mkdirSync(TARGET, { recursive: true });
    for (const name of readdirSync(TARGET)) {
      if (name.endsWith('.ts') && !(name in want)) rmSync(join(TARGET, name));
    }
    for (const [name, content] of Object.entries(want)) writeFileSync(join(TARGET, name), content);
    console.log(`wrote ${Object.keys(want).length} module(s) into ${TARGET}`);
  }
}
