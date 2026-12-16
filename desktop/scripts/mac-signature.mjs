/**
 * macOS code signature of a packaged Timon.app, read with `codesign`.
 *
 * Apple Silicon kills at launch an app whose signature does not match its
 * code (SIGKILL, Code Signature Invalid) — 0.1.1-rc.1 shipped that way and the
 * build said nothing. Both `npm run dist` (afterPack) and `build-rc.mjs` check
 * the bundle with this module so a broken signature fails the build instead.
 *
 * No dependency: `build-rc.mjs` imports it from the repository root, where
 * desktop/node_modules may not be installed.
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Reads `codesign -dv` output (it prints on stderr). A Developer ID signature
 * names its authority; without one electron-builder skips signing and the app
 * keeps Electron's ad-hoc signature, which Gatekeeper does not trust.
 */
export function parseSignatureDetails(details) {
  const authority = /^Authority=(.+)$/m.exec(details)?.[1] ?? null;
  if (/^Signature=adhoc$/m.test(details)) return { kind: 'adhoc', authority: null };
  if (authority?.startsWith('Developer ID Application:')) return { kind: 'developer-id', authority };
  return { kind: authority ? 'other' : 'unsigned', authority };
}

export function describeSignature({ kind, authority }) {
  if (kind === 'developer-id') return `Developer ID (${authority})`;
  if (kind === 'adhoc') return 'ad-hoc, no Developer ID identity: Gatekeeper blocks the first launch, right-click the app then Open';
  if (kind === 'other') return `signed by ${authority}, not a Developer ID: Gatekeeper will not trust it`;
  return 'unsigned: Apple Silicon refuses to launch it';
}

/** Verifies the bundle as the loader will, then says how it is signed. Throws when the signature is broken. */
export function checkMacSignature(appPath) {
  // portability: codesign exists on macOS only, and this only runs when packaging for macOS on a Mac
  const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', appPath], { encoding: 'utf8' });
  if (verify.error) throw new Error(`codesign: ${verify.error.message}`);
  if (verify.status !== 0) {
    throw new Error(`${appPath} has a broken code signature; Apple Silicon kills it at launch (SIGKILL, Code Signature Invalid).\n${verify.stderr.trim()}`);
  }
  // portability: same as above, macOS-only packaging step
  const details = spawnSync('codesign', ['-dv', '--verbose=2', appPath], { encoding: 'utf8' });
  if (details.error) throw new Error(`codesign: ${details.error.message}`);
  return parseSignatureDetails(`${details.stdout}\n${details.stderr}`);
}

/**
 * What Gatekeeper needs beyond a Developer ID signature, checked on a build a
 * hosted runner signed and notarized with secrets (`--require-mac-signature` of
 * scripts/release/build-package.mjs). electron-builder skips notarization with
 * a warning when its credentials are incomplete, and skips the installer
 * signature when the Developer ID Installer certificate is missing from the
 * imported file: only the artifacts say what really happened.
 *
 * Every function takes the tool runner as a parameter, so the parsing and the
 * verdicts are tested on text, on any OS.
 */

/** Runs one tool: `{ status, output }` with stdout and stderr together (codesign, spctl and pkgutil talk on stderr). */
export function runTool(command, args) {
  // portability: these tools exist on macOS only, and this only runs when packaging for macOS on a Mac
  const run = spawnSync(command, args, { encoding: 'utf8' });
  if (run.error) throw new Error(`${command}: ${run.error.message}`);
  return { status: run.status, output: `${run.stdout ?? ''}\n${run.stderr ?? ''}`.trim() };
}

/** The Mach-O architecture `lipo -archs` names for a Node/Electron CPU architecture. */
export const MACH_O_ARCH = { x64: 'x86_64', arm64: 'arm64' };

/**
 * Throws unless the executables that must run on the target CPU, the app's own
 * and the Node the daemon runs on, are single-architecture binaries of `arch`
 * (`x64` or `arm64`). A package built on the wrong machine, or a runtime
 * fetched for another CPU, is a binary that starts on nobody's Mac.
 */
export function checkMacArch(appPath, arch, { run = runTool, list = (dir) => readdirSync(dir) } = {}) {
  const expected = MACH_O_ARCH[arch];
  if (!expected) throw new Error(`no macOS build for the CPU architecture ${arch}`);
  // An Electron app has exactly one executable in Contents/MacOS.
  const [main] = list(join(appPath, 'Contents', 'MacOS'));
  if (!main) throw new Error(`${appPath} has no executable in Contents/MacOS`);
  for (const file of [join(appPath, 'Contents', 'MacOS', main), join(appPath, 'Contents', 'Resources', 'node', 'node')]) {
    const result = run('lipo', ['-archs', file]);
    const found = result.output.trim();
    if (result.status !== 0) throw new Error(`lipo could not read ${file}: ${found}`);
    if (found !== expected) throw new Error(`${file} is built for "${found}", this package is for ${expected}`);
  }
}

/** The `source=` line of `spctl --assess --verbose`: "Notarized Developer ID" is the only one Gatekeeper opens without a warning. */
export function parseAssessmentSource(output) {
  return /^source=(.+)$/m.exec(output)?.[1].trim() ?? null;
}

function requireNotarized(path, type, run) {
  const stapled = run('xcrun', ['stapler', 'validate', path]);
  if (stapled.status !== 0) throw new Error(`${path} carries no notarization ticket (xcrun stapler validate failed):\n${stapled.output}`);
  const assessed = run('spctl', ['--assess', '--type', type, '--verbose=4', path]);
  const source = parseAssessmentSource(assessed.output);
  if (assessed.status !== 0 || source !== 'Notarized Developer ID') {
    throw new Error(`Gatekeeper does not accept ${path} as notarized (spctl: ${source ?? 'no verdict'}):\n${assessed.output}`);
  }
}

/** Throws unless the .app is signed by Gatekeeper's standard: Developer ID, notarized, ticket stapled. */
export function checkMacNotarized(appPath, { run = runTool } = {}) {
  requireNotarized(appPath, 'execute', run);
}

/** The leaf certificate of `pkgutil --check-signature`: "Developer ID Installer: <name> (<team>)". */
export function parsePkgSignature(output) {
  const trusted = /Status:\s*signed by a developer certificate issued by Apple/.test(output);
  const leaf = /^\s*1\.\s+(.+)$/m.exec(output)?.[1].trim() ?? null;
  return { trusted, installer: leaf?.startsWith('Developer ID Installer:') ? leaf : null };
}

/** Throws unless the .pkg is signed with a Developer ID Installer certificate, notarized and stapled. */
export function checkMacPkg(pkgPath, { run = runTool } = {}) {
  const signature = run('pkgutil', ['--check-signature', pkgPath]);
  const { trusted, installer } = parsePkgSignature(signature.output);
  if (signature.status !== 0 || !trusted || !installer) {
    throw new Error(`${pkgPath} is not signed with a Developer ID Installer certificate (electron-builder leaves a pkg unsigned when that certificate is not in the imported file):\n${signature.output}`);
  }
  requireNotarized(pkgPath, 'install', run);
  return installer;
}
