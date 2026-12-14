/**
 * The provider contract the SDK publishes (`src/provider/`, MIT) is a copy of the
 * daemon's provider kit, module for module: `src/provider/<path>.ts` describes the
 * daemon's `backends/<path>.ts`, except the two modules that live at the root of
 * the daemon's sources. Types and the contract's constants are written out; the
 * functions and classes are declared only, their behaviour reaching a plugin
 * through `ctx.provider.runtime`.
 *
 * Two readers need the pairing, and both read it from here:
 *   - `gen-daemon-contract.mjs`, which points the daemon's copy of the plugin
 *     contract at the daemon's own modules (the daemon never reads the SDK);
 *   - the daemon test that holds each copy equal to its original
 *     (`backends/sdk-provider-mirror.test.ts`).
 */
import { readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = resolve(PACKAGE, '..', '..');
export const MIRROR = join(PACKAGE, 'src', 'provider');
const DAEMON_SRC = join(REPO, 'orchestrator', 'src');

/** Mirror modules whose original is not under the daemon's `backends/`. */
const AT_DAEMON_ROOT = new Set(['ask-mcp.ts', 'rate-limit.ts']);

const posix = (p) => p.split(sep).join('/');

/** Every module of the mirror, as a path relative to `src/provider/` (`engine/definition.ts`). */
export function mirrorModules() {
  return readdirSync(MIRROR, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') && !e.name.endsWith('.test.ts'))
    .map((e) => posix(relative(MIRROR, join(e.parentPath ?? e.path, e.name))))
    .sort();
}

/** The absolute path of the daemon module a mirror module copies. */
export function daemonModuleOf(mirrorPath) {
  const rel = posix(mirrorPath);
  return AT_DAEMON_ROOT.has(rel) ? join(DAEMON_SRC, rel) : join(DAEMON_SRC, 'backends', ...rel.split('/'));
}
