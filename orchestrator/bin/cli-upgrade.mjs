import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const UPGRADE_USAGE = 'Usage: timon upgrade [--force] [--json]';

/**
 * How to start the package's CLI launcher. On Windows it is `timon.cmd`, which
 * Node refuses to spawn without a shell (CVE-2024-27980: `spawn EINVAL`, thrown
 * synchronously), so it goes through `cmd.exe` with its arguments quoted by
 * `windowsShimLaunch` (host/windows-shell). Pure, for the tests.
 */
export function cliCommand(launcher, args, shimLaunch, platform = process.platform) {
  const shim = shimLaunch(launcher, args, platform);
  if (shim) return { file: shim.file, args: shim.args, windowsVerbatimArguments: true };
  return { file: launcher, args: [...args], windowsVerbatimArguments: false };
}

/**
 * `timon upgrade [--force] [--json]`: download, install, apply and approve a
 * newer Timon on this machine, the flow of
 * `plugins-bundled/updates/upgrade.ts`; this file only wires it to the
 * terminal, the daemon and the package's files.
 *
 * Every compiled module it needs is loaded BEFORE the package tool runs: the
 * tool replaces the very files this process was started from, and a module
 * loaded afterwards would come from the other version. Past the install, only
 * programs (the new package's CLI) and HTTP run.
 *
 * `ctx`: `{ loadDist, httpRaw, updateRequest, timonHome, packaged }` from
 * bin/timon, and `write` (stdout by default) and `spawn` (node's by default)
 * for the tests.
 */
export async function cmdUpgrade(rest, daemonSpec, ctx) {
  const known = new Set(['--force', '--json', '--finish']);
  if (rest.some((arg) => !known.has(arg))) throw new Error(UPGRADE_USAGE);
  if (daemonSpec !== undefined) throw new Error('Run timon upgrade on the machine to update, as the account that runs Timon.');
  const json = rest.includes('--json');
  const { timonVersion } = await ctx.loadDist('data-version');
  const system = await ctx.loadDist('host/system-package');
  const { UpdateDownloader } = await ctx.loadDist('plugins-bundled/updates/download');
  const { DOWNLOAD_MESSAGES } = await ctx.loadDist('plugins-bundled/updates/remote');
  const { runUpgrade } = await ctx.loadDist('plugins-bundled/updates/upgrade');
  const { windowsShimLaunch } = await ctx.loadDist('host/windows-shell');
  const spawnChild = ctx.spawn ?? spawn;

  const platform = process.platform;
  // This CLI's own package: bin/ sits in its orchestrator directory.
  const installDir = fileURLToPath(new URL('..', import.meta.url));
  const packageRoot = system.packageRootOf(installDir, platform);
  const interactive = !json && Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const home = ctx.timonHome();
  const write = ctx.write ?? ((text) => process.stdout.write(text));
  const log = (line) => { if (!json) write(`${line}\n`); };

  const result = await runUpgrade({ force: rest.includes('--force'), finish: rest.includes('--finish') }, {
    platform,
    arch: process.arch,
    cliVersion: timonVersion(),
    packaged: ctx.packaged,
    packageRoot,
    format: system.packageFormatOf(platform, packageRoot),
    isRoot: system.isRootUser(),
    interactive,
    check: async () => {
      try {
        const response = await ctx.httpRaw('POST', '/api/updates/check', {}, 60_000);
        if (response.ok) return response.body;
        throw new Error(`The daemon refused the update check (HTTP ${response.status}).`);
      } catch (error) {
        if (error instanceof TypeError || error?.name === 'TimeoutError') return null;
        throw error;
      }
    },
    missions: async () => {
      try {
        const response = await ctx.httpRaw('GET', '/api/updates/missions', undefined, 10_000);
        return response.ok ? response.body : null;
      } catch { return null; }
    },
    updateStatus: async () => {
      try {
        const response = await ctx.updateRequest('status', undefined, 5000);
        return response.ok ? await response.json() : null;
      } catch { return null; }
    },
    // Saving the data before a migration takes as long as the data are large.
    approve: async (version) => {
      try {
        const response = await ctx.updateRequest('approve', { version, approve: true }, 60 * 60_000);
        return await response.json();
      } catch { return null; }
    },
    download: async (offer) => {
      let shown = -1;
      const downloader = new UpdateDownloader({
        root: join(home, 'updates'),
        onState: (state) => {
          if (!interactive || state.phase !== 'downloading') return;
          const percent = Math.floor((state.received / state.total) * 100);
          if (percent === shown) return;
          shown = percent;
          process.stderr.write(`\r  ${percent}% of ${(state.total / 1048576).toFixed(1)} MB`);
        },
      });
      const state = await downloader.start(offer);
      if (shown >= 0) process.stderr.write('\n');
      const ready = downloader.ready();
      if (state.phase === 'ready' && ready) return { path: ready.path };
      return { error: state.phase === 'failed' ? DOWNLOAD_MESSAGES[state.code] : 'The download did not complete.' };
    },
    install: (plan) => system.installPackage(plan, interactive),
    readVersion: (root) => system.installedPackageVersion(root, platform),
    runCli: (launcher, args) => new Promise((resolve) => {
      const env = { ...process.env, TIMON_HOME: home };
      delete env.TIMON_CLI_REEXEC;
      let output = '';
      const command = cliCommand(launcher, args, windowsShimLaunch, platform);
      let child;
      try {
        child = spawnChild(command.file, command.args, {
          env,
          stdio: json ? ['ignore', 'pipe', 'pipe'] : 'inherit',
          windowsHide: true,
          windowsVerbatimArguments: command.windowsVerbatimArguments,
        });
      } catch (error) {
        // A launch refused before any process exists is a failed step, not a crash.
        resolve({ code: 127, output: `${error instanceof Error ? error.message : String(error)}\n` });
        return;
      }
      child.stdout?.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
      child.stderr?.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
      child.once('error', (error) => resolve({ code: 127, output: `${output}${error.message}\n` }));
      child.once('close', (code) => resolve({ code: code ?? 1, output }));
    }),
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    log,
  });

  if (json) {
    write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    write(`${result.message}\n`);
    if (result.commands.length) write(`\n${result.commands.map((command) => `  ${command}`).join('\n')}\n`);
  }
  if (!result.ok) process.exitCode = 1;
}
