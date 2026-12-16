/**
 * Drops from the staged dependency trees the files no runtime ever opens.
 *
 * A Windows update spends most of its time unpacking ~11 000 files while
 * Defender scans each one (docs/WINDOWS-UPDATE-DUREE.md, TODO #1273). Inside
 * `node_modules`, a few thousand of them are documentation, type declarations,
 * TypeScript sources, source maps, C sources and CI configuration: the daemon
 * and the app run compiled JavaScript on the shipped Node, never `tsc`, never
 * `node-gyp`, and no source map is enabled. They cost an antivirus scan each,
 * on every install and every update, for nothing.
 *
 * Only `node_modules` is pruned: the user documentation (`public-docs`), the
 * agent presets and the built-in plugins are Markdown the daemon reads. And
 * three kinds of file stay even there, because a doubt is kept, not guessed:
 *
 *  - licence and notice files (`LICENSE.md`, `NOTICE.md`…): the licences of
 *    the dependencies travel with them;
 *  - the README of a package that ships no licence file, where its licence
 *    text often lives (`cookie-signature`, several `@radix-ui` packages);
 *  - every file a `package.json` names as a runtime entry (`main`, `module`,
 *    `bin`, `browser`, `exports`, `imports`, whatever the condition but
 *    `types`): a package whose entry is TypeScript keeps it, and the
 *    `./src/*` subpaths Cordis exports keep their sources. A pattern does not
 *    keep the declarations (`.d.ts`) of the folder it exposes: they hold no
 *    code.
 *
 * YAML goes only when it is CI or editor configuration (a dot-file, or under a
 * dot-folder such as `.github/`): a package could read a data file of its own.
 */
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { basename, dirname, join, posix, relative, sep } from 'node:path';

const LICENCE = /^(licen[cs]e|copying|notice|copyright|authors|third[-_]?party)/i;
const README = /^readme/i;
const MARKDOWN = /\.(md|markdown)$/i;
const TYPESCRIPT = /\.[cm]?ts$/i;
const DECLARATION = /\.d\.[cm]?ts$/i;
const SOURCE_MAP = /\.([cm]?js|[cm]?ts|css)\.map$/i;
const NATIVE_SOURCE = /\.(cc|h)$/i;
const YAML = /\.ya?ml$/i;
const ESLINT_CONFIG = /^\.eslintrc/i;
/** `exports` conditions no runtime resolves. */
const TYPE_CONDITIONS = new Set(['types', 'typings']);

/** Every regular file under `root`, as POSIX paths relative to it. Links are neither followed nor listed. */
function filesUnder(root) {
  return readdirSync(root, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'));
}

/** The string leaves of a `package.json` field, skipping the type-only conditions of `exports`. */
function runtimeTargets(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const item of value) runtimeTargets(item, out);
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) if (!TYPE_CONDITIONS.has(key)) runtimeTargets(item, out);
  }
  return out;
}

/** What the `package.json` files of the tree name as runtime entries: exact paths and `*` patterns. */
function declaredEntries(root, files) {
  const exact = new Set();
  const patterns = [];
  for (const file of files) {
    if (posix.basename(file) !== 'package.json' || !file.split('/').includes('node_modules')) continue;
    let manifest;
    try { manifest = JSON.parse(readFileSync(join(root, file), 'utf8')); } catch { continue; }
    if (!manifest || typeof manifest !== 'object') continue;
    const fields = ['main', 'module', 'bin', 'browser', 'exports', 'imports'].map((key) => manifest[key]);
    for (const target of runtimeTargets(fields)) {
      if (target.startsWith('#') || /^[a-z]+:/i.test(target)) continue;
      const path = posix.normalize(posix.join(posix.dirname(file), target));
      const star = path.indexOf('*');
      if (star === -1) {
        exact.add(path);
        // An extensionless entry resolves to whatever a loader appends; tsx tries TypeScript too.
        if (!posix.extname(path)) for (const ext of ['.ts', '.cts', '.mts']) { exact.add(path + ext); exact.add(`${path}/index${ext}`); }
      } else patterns.push({ prefix: path.slice(0, star), suffix: path.slice(star + 1) });
    }
  }
  // A pattern (`./v4/locales/*`) exposes a folder; the declarations in it hold no code a loader could run.
  return (file) => exact.has(file) || (!DECLARATION.test(file)
    && patterns.some(({ prefix, suffix }) => file.length >= prefix.length + suffix.length && file.startsWith(prefix) && file.endsWith(suffix)));
}

/** Why a file inside `node_modules` is never opened at runtime, or `null` when it may be. */
export function prunableKind(file, siblings) {
  const parts = file.split('/');
  const name = parts[parts.length - 1];
  const at = parts.lastIndexOf('node_modules');
  if (at === -1 || at === parts.length - 1) return null;
  if (LICENCE.test(name)) return null;
  if (SOURCE_MAP.test(name)) return 'source map';
  if (TYPESCRIPT.test(name)) return 'TypeScript';
  if (NATIVE_SOURCE.test(name)) return 'C source';
  if (ESLINT_CONFIG.test(name)) return 'lint configuration';
  if (YAML.test(name)) {
    const dotted = name.startsWith('.') || parts.slice(at + 1, -1).some((part) => part.startsWith('.'));
    return dotted ? 'CI configuration' : null;
  }
  if (MARKDOWN.test(name)) {
    const here = siblings(parts.slice(0, -1).join('/'));
    if (README.test(name) && here.includes('package.json') && !here.some((sibling) => LICENCE.test(sibling))) return null;
    return 'documentation';
  }
  return null;
}

/** The files of `root` that pruning removes (POSIX paths relative to it) and why. Removes nothing. */
export function planPrune(root) {
  const files = filesUnder(root);
  const byDir = new Map();
  for (const file of files) {
    const dir = posix.dirname(file) === '.' ? '' : posix.dirname(file);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(posix.basename(file));
  }
  const siblings = (dir) => byDir.get(dir) ?? [];
  const declared = declaredEntries(root, files);
  return files.sort()
    .map((file) => ({ file, kind: declared(file) ? null : prunableKind(file, siblings) }))
    .filter((entry) => entry.kind !== null);
}

/**
 * Removes what `planPrune` lists, then the folders that removal emptied (a
 * `.github/`, a package's `src/`), never one that was empty before. Returns
 * what it removed.
 */
export function pruneStagedTree(root) {
  const removed = planPrune(root);
  const touched = new Set();
  for (const { file } of removed) {
    const path = join(root, ...file.split('/'));
    rmSync(path);
    touched.add(dirname(path));
  }
  const deepestFirst = [...touched].sort((a, b) => b.length - a.length);
  for (let dir of deepestFirst) {
    // A deeper folder's climb may already have removed this one (`lib/types/sub` empties and removes `lib/types`).
    while (dir.startsWith(root + sep) && existsSync(dir) && readdirSync(dir).length === 0) {
      rmdirSync(dir);
      dir = dirname(dir);
    }
  }
  return removed;
}

/** A one-line account of a pruning, by kind, for the build log. */
export function describePrune(root, removed) {
  const counts = new Map();
  for (const { kind } of removed) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const detail = [...counts].sort((a, b) => b[1] - a[1]).map(([kind, count]) => `${count} ${kind}`).join(', ');
  return `${removed.length} file(s) never opened at runtime removed from ${basename(root)}${detail ? ` (${detail})` : ''}`;
}
