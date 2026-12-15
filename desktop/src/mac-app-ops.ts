/**
 * The macOS tools behind `MacOps` (`mac-app-bundle.ts`), and the start of an
 * app's bundle with its handoff on stdin (`mac-app-handoff.ts`). No Electron
 * here: a script run with Node on a Mac drives the same code
 * (docs/MACOS-APP-BUNDLE.md, how it was checked).
 */
import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { MAC_APP_ID_KEY, lockHolder, plistString, type MacOps } from './mac-app-bundle.js';
import { quitHandoff, type MacAppHandoff } from './mac-app-handoff.js';

const run = promisify(execFile);

/** The macOS tools, by absolute path: a `PATH` of the person's never picks them. */
const PLUTIL = '/usr/bin/plutil';
const CODESIGN = '/usr/bin/codesign';
const XATTR = '/usr/bin/xattr';
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

const TOOL_TIMEOUT_MS = 60_000;
/** How long an app asked to quit gets before its bundle is left as it is. */
const QUIT_BUDGET_MS = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((done) => { setTimeout(done, ms); });
}

/**
 * Starts an app's process apart from this one (the bundle's executable on
 * macOS, Timon's own with `--timon-app=<id>` on Linux) and writes `handoff`
 * on its stdin, the one channel only the two hold. Resolves once it started.
 */
export function startWithHandoff(executable: string, handoff: MacAppHandoff, args: readonly string[] = []): Promise<{ exited: Promise<void> }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], { detached: true, stdio: ['pipe', 'ignore', 'ignore'], env: process.env });
    const exited = new Promise<void>((done) => { child.once('exit', () => done()); });
    child.once('error', reject);
    // The app reads stdin to its end; a pipe broken by an app that quit at once is not the caller's failure.
    child.stdin.on('error', () => undefined);
    child.once('spawn', () => {
      child.stdin.end(JSON.stringify(handoff));
      child.unref();
      resolve({ exited });
    });
  });
}

/** The executable of a bundle made by `mac-app-bundle.ts`, read from its own `Info.plist`. */
export function executableOf(bundle: string): string | null {
  try {
    const name = plistString(readFileSync(join(bundle, 'Contents', 'Info.plist'), 'utf8'), 'CFBundleExecutable');
    return name && name === basename(name) ? join(bundle, 'Contents', 'MacOS', name) : null;
  } catch {
    return null;
  }
}

/** The system's tools, for `profiles` (where each app's lock lives). */
export function macOps(profiles: string): MacOps {
  return {
    async readPlist(path) {
      try {
        // portability: macOS only, the bundles are made on macOS
        const { stdout } = await run(PLUTIL, ['-convert', 'json', '-o', '-', path], { timeout: TOOL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 });
        const parsed: unknown = JSON.parse(stdout);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
      } catch {
        return null;
      }
    },
    async sign(bundle) {
      // Ad hoc, on this Mac: a file made here carries no quarantine and needs no notarisation.
      // portability: macOS only, as above
      await run(CODESIGN, ['--force', '--sign', '-', bundle], { timeout: TOOL_TIMEOUT_MS });
    },
    async verify(bundle) {
      // portability: macOS only, as above
      await run(CODESIGN, ['--verify', '--strict', bundle], { timeout: TOOL_TIMEOUT_MS });
    },
    async clearQuarantine(bundle) {
      // A clone keeps the extended attributes of Timon.app, its download's quarantine included.
      // portability: macOS only, as above
      await run(XATTR, ['-dr', 'com.apple.quarantine', bundle], { timeout: TOOL_TIMEOUT_MS }).catch(() => undefined);
    },
    async register(bundle) {
      // portability: macOS only, as above
      await run(LSREGISTER, ['-f', bundle], { timeout: TOOL_TIMEOUT_MS });
    },
    async unregister(bundle) {
      // portability: macOS only, as above
      await run(LSREGISTER, ['-u', bundle], { timeout: TOOL_TIMEOUT_MS });
    },
    async quit(bundle) {
      // The app's own channel: a start that finds its lock taken hands "quit" to the running one.
      const executable = executableOf(bundle);
      let id: string | null = null;
      try { id = plistString(readFileSync(join(bundle, 'Contents', 'Info.plist'), 'utf8'), MAC_APP_ID_KEY); } catch { /* not ours */ }
      if (!executable || !id) return;
      try {
        const { exited } = await startWithHandoff(executable, quitHandoff());
        await Promise.race([exited, sleep(QUIT_BUDGET_MS)]);
      } catch {
        return;
      }
      const deadline = Date.now() + QUIT_BUDGET_MS;
      while (lockHolder(join(profiles, id)) !== null && Date.now() < deadline) await sleep(200);
    },
  };
}
