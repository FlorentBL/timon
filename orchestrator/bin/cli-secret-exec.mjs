/**
 * How `timon secret exec` starts its command. On Windows `npm`, `npx` and every
 * other npm shim are `.cmd` files: a bare name is not found without a shell, and
 * Node refuses to spawn a `.cmd` directly (CVE-2024-27980, `spawn EINVAL`). The
 * name is therefore looked up on PATH with PATHEXT (`resolveWindowsCommand`), and
 * a `.cmd`/`.bat` goes through `cmd.exe` with every argument quoted by
 * `windowsShimLaunch`, never with `shell: true`, so an argument cannot become
 * shell syntax. Pure but for the file lookup, so the tests can simulate win32.
 *
 * `host` is `{ resolveWindowsCommand, windowsShimLaunch }` from dist/host/windows-shell.
 */
export function secretExecLaunch(command, host, options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (!host || platform !== 'win32') return { file: command[0], args: command.slice(1), windowsVerbatimArguments: false };
  const file = host.resolveWindowsCommand(command[0], { env, platform, isFile: options.isFile });
  const args = command.slice(1);
  const shim = host.windowsShimLaunch(file, args, platform, env.ComSpec ?? env.COMSPEC ?? env.comspec);
  if (shim) return { file: shim.file, args: shim.args, windowsVerbatimArguments: true };
  return { file, args, windowsVerbatimArguments: false };
}
