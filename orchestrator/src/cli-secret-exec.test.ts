/**
 * `timon secret exec` on Windows: npm and the other shims are `.cmd` files,
 * found through PATH/PATHEXT and started by cmd.exe with quoted arguments.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { secretExecLaunch } = await import('../bin/cli-secret-exec.mjs');
const host = await import('./host/windows-shell.js');

const env = { Path: 'C:\\nodejs', PATHEXT: '.EXE;.CMD', ComSpec: 'C:\\Windows\\System32\\cmd.exe' };
const isFile = (f: string) => f === 'C:\\nodejs\\npm.cmd' || f === 'C:\\nodejs\\node.exe';

test('win32: npm resolves to npm.cmd and runs through cmd.exe, arguments quoted, no shell option', () => {
  const launch = secretExecLaunch(['npm', 'run', 'x & calc'], host, { platform: 'win32', env, isFile });
  assert.equal(launch.file, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(launch.windowsVerbatimArguments, true);
  assert.deepEqual(launch.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.match(launch.args[3]!, /npm\.cmd/);
  assert.doesNotMatch(launch.args[3]!, /x & calc/, 'the metacharacters are escaped, not left to cmd.exe');
  assert.match(launch.args[3]!, /\^&/);
});

test('win32: a real .exe is spawned directly', () => {
  const launch = secretExecLaunch(['node', '-v'], host, { platform: 'win32', env, isFile });
  assert.deepEqual(launch, { file: 'C:\\nodejs\\node.exe', args: ['-v'], windowsVerbatimArguments: false });
});

test('posix: the command is untouched', () => {
  assert.deepEqual(secretExecLaunch(['npm', 'test'], host, { platform: 'linux', env }), { file: 'npm', args: ['test'], windowsVerbatimArguments: false });
});
