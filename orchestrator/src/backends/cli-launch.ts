/**
 * How the daemon starts an AI CLI for itself (a sign-in, a probe of it), as a
 * mission starts it.
 */
import { chooseLaunchNode, nodeInterpreter, withLaunchPath } from '../host/launch-path.js';
import { systemEnv } from '../secrets/env.js';

/**
 * A CLI as it starts: the program, its arguments and its environment.
 * `interpreted`: `file` is the chosen `node`, the CLI's script its first argument.
 */
export type CliLaunch = { file: string; args: string[]; env: Record<string, string>; interpreted: boolean };

export type CliLaunchHost = {
  platform: NodeJS.Platform;
  /** Where the host adapter finds a binary (pin, then search); `null` when absent. */
  resolveBin: (name: string) => string | null;
};

/**
 * How `cmd` is started, as a mission starts its CLI (#1211). The PATH gets
 * what a Node CLI needs (`host/launch-path.ts`): an npm `codex` found under nvm
 * or `%APPDATA%\npm` runs `env node`, which the service's PATH does not hold
 * (TODO #486). And such a CLI is started with the `node` the host chose
 * (`nodeInterpreter`), never through its `#!/usr/bin/env node` line: these
 * runs are outside the fence, so the first `node` of a PATH entry must not decide
 * what runs there. Windows, a native CLI, or no chosen `node` keep `cmd` as is.
 */
export function cliLaunch(cmd: string, args: readonly string[], env: Record<string, string>, host: CliLaunchHost): CliLaunch {
  const binary = host.resolveBin(cmd);
  const node = chooseLaunchNode({
    platform: host.platform,
    findNode: () => host.resolveBin('node'),
    // Only Electron's binary is no `node`: a daemon run from sources IS on the right one.
    selfExecutable: process.versions.electron ? process.execPath : undefined,
  });
  const next = withLaunchPath(env, { platform: host.platform, binary, node });
  const launchEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(next)) if (value !== undefined) launchEnv[key] = value;
  const interpreter = binary ? nodeInterpreter(binary, node, host.platform) : null;
  return interpreter && binary
    ? { file: interpreter.file, args: [...interpreter.args, binary, ...args], env: launchEnv, interpreted: true }
    : { file: cmd, args: [...args], env: launchEnv, interpreted: false };
}

/**
 * The environment of such a run: the system whitelist, nothing of the daemon's
 * secrets. The graphical session is left out so the CLI does not open a
 * browser on the daemon's desktop (Linux; to check on Mac and Windows).
 */
export function cliProbeEnv(platform: NodeJS.Platform): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(systemEnv(process.env, { platform }))) {
    if (value === undefined || key === 'DISPLAY' || key === 'WAYLAND_DISPLAY') continue;
    env[key] = value;
  }
  return env;
}
