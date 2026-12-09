#!/usr/bin/env node
/**
 * Builds "Timon Computer Use.app" for the macOS package (`npm run prepare:mac-helper`, run by `npm run dist`
 * before electron-builder) into `build-resources/computer-use/`, which `electron-builder.yml` ships as
 * `Contents/Resources/computer-use/` (where `macHelperSource` looks).
 *
 * Signing: the identity is `TIMON_MAC_HELPER_SIGN_IDENTITY` (a name or hash `codesign` finds in the
 * keychain), else ad hoc. A real identity gets the hardened runtime (build.sh). A Developer ID identity is
 * the one to release with; a self-signed one (`mac-local-signing-identity.sh`) keeps a development Mac's
 * grants across rebuilds.
 *
 * Nothing breaks elsewhere: not on macOS, or without `swiftc`, the step is skipped with a warning and no
 * helper ships; Timon then drives the Mac through its osascript scripts, as before.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
export const MAC_HELPER_BUILD_DIR = join(desktopRoot, 'build-resources', 'computer-use');
export const MAC_HELPER_APP_NAME = 'Timon Computer Use.app';
export const SIGN_IDENTITY_ENV = 'TIMON_MAC_HELPER_SIGN_IDENTITY';

/** Whether `swiftc` runs here. */
function hasSwiftc() {
  // portability: swiftc is the Apple toolchain, and this is only asked on macOS
  return spawnSync('swiftc', ['--version'], { stdio: 'ignore' }).status === 0;
}

/**
 * What to do on this machine: `{ build: true }` or `{ build: false, reason }`. The probes are injected
 * so the decision is testable on any OS.
 */
export function planMacHelperBuild({ platform = process.platform, swiftc = hasSwiftc } = {}) {
  if (platform !== 'darwin') return { build: false, reason: `not macOS (${platform})` };
  if (!swiftc()) return { build: false, reason: 'swiftc not found (install the Xcode command line tools)' };
  return { build: true };
}

/** Builds the helper; returns the bundle path, or null when the step was skipped. Throws when the build fails. */
export function buildMacHelper(options = {}) {
  const plan = planMacHelperBuild(options);
  if (!plan.build) {
    // A stale helper from an earlier build must not ride along into a package that could not rebuild it.
    rmSync(MAC_HELPER_BUILD_DIR, { recursive: true, force: true });
    console.warn(`[mac-helper] Skipped: ${plan.reason}. Timon Computer Use is not built; the package uses the osascript scripts.`);
    return null;
  }
  const identity = process.env[SIGN_IDENTITY_ENV]?.trim();
  console.log(`[mac-helper] Building with ${identity ? `identity "${identity}"` : 'an ad-hoc signature (set ' + SIGN_IDENTITY_ENV + ' to sign)'}`);
  // portability: build.sh drives swiftc, lipo and codesign, macOS only (checked above)
  const result = spawnSync('sh', [join(desktopRoot, 'native', 'macos-computer-use', 'build.sh')], {
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
    env: {
      ...process.env,
      OUT_DIR: MAC_HELPER_BUILD_DIR,
      // Builds are native (beforePack refuses another CPU), so build.sh's default, the host's, is the package's.
      ...(identity ? { SIGN_IDENTITY: identity } : {}),
    },
  });
  if (result.status !== 0) throw new Error('The Timon Computer Use helper did not build (see the output above).');
  const app = join(MAC_HELPER_BUILD_DIR, MAC_HELPER_APP_NAME);
  if (!existsSync(app)) throw new Error(`build.sh succeeded but ${app} does not exist`);
  console.log(`[mac-helper] Built ${app}`);
  return app;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) buildMacHelper();
