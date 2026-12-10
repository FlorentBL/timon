import { mkdirSync, writeFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';

/**
 * Shell launchers belong to the package, so upgrades replace them with the
 * runtime. They run `bin/timon` on the Node the package ships
 * (`resources/node`), which loads the natives built for it — never a Node
 * from the PATH, nor Electron itself.
 */
export function packagedCliLauncher(platform) {
  if (platform === 'win32') {
    const runtime = win32.join('..', 'resources', 'node', 'node.exe');
    const cli = win32.join('..', 'resources', 'orchestrator', 'bin', 'timon');
    return ['@echo off', 'setlocal DisableDelayedExpansion',
      `"%~dp0${runtime}" "%~dp0${cli}" %*`, 'exit /b %errorlevel%', ''].join('\r\n');
  }
  return posixLauncher(platform === 'darwin' ? 'Resources' : 'resources', 'node');
}

/**
 * The extensionless `cli/timon` a Windows package ships next to `timon.cmd`,
 * for Git Bash and MSYS, where the agents' shell commands run. cmd.exe ends
 * the command line at the first line break, so `%*` drops the rest of a
 * multi-line argument and every argument after it; this one hands the
 * arguments to the shipped Node as they are. cmd.exe and PowerShell look a
 * bare name up through PATHEXT and keep `timon.cmd`: the same `foo` /
 * `foo.cmd` pair npm installs for every global package. LF line endings, or
 * sh reads `\r` into the last argument.
 */
export function windowsPosixCliLauncher() {
  return posixLauncher('resources', 'node.exe');
}

function posixLauncher(resources, node) {
  const runtime = posix.join('..', resources, 'node', node);
  const cli = posix.join('..', resources, 'orchestrator', 'bin', 'timon');
  // Resolve links without GNU readlink -f: macOS ships the BSD implementation.
  return `#!/bin/sh
# Timon packaged CLI launcher
source_path=$0
while [ -L "$source_path" ]; do
  parent=$(CDPATH= cd -P -- "$(dirname -- "$source_path")" && pwd) || exit 1
  target=$(readlink "$source_path") || exit 1
  case "$target" in
    /*) source_path=$target ;;
    *) source_path="$parent/$target" ;;
  esac
done
launcher_dir=$(CDPATH= cd -P -- "$(dirname -- "$source_path")" && pwd) || exit 1
exec "$launcher_dir/${runtime}" "$launcher_dir/${cli}" "$@"
`;
}

export function writePackagedCli(appDirectory, platform) {
  const directory = join(appDirectory, ...(platform === 'darwin' ? ['Contents'] : []), 'cli');
  mkdirSync(directory, { recursive: true });
  const file = join(directory, platform === 'win32' ? 'timon.cmd' : 'timon');
  writeFileSync(file, packagedCliLauncher(platform), { mode: 0o755 });
  if (platform === 'win32') writeFileSync(join(directory, 'timon'), windowsPosixCliLauncher(), { mode: 0o755 });
  return file;
}
