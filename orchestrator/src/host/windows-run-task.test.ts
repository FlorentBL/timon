import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInWindowsTask, runTaskScript, runTaskXml, taskProgram, type RunTaskDeps, type RunTaskSpec } from './windows-run-task.js';

const SPEC: RunTaskSpec = {
  name: 'TimonUpdateInstaller',
  file: 'C:\\Users\\O\'Neil\\.timon\\updates\\Timon Setup 0.2.0.exe',
  args: ['/S', '--updated', '--timon-app-update'],
  cwd: 'C:\\Users\\O\'Neil\\AppData\\Local\\Temp',
  logFile: 'C:\\Users\\O\'Neil\\AppData\\Local\\Temp\\timon-update-installer.log',
};

type Call = { file: string; args: string[] };

function fakeDeps(script: { create?: (logon: string) => number; run?: () => number; starts?: (attempt: number) => boolean }): { deps: RunTaskDeps; calls: Call[]; staged: string[] } {
  const calls: Call[] = [];
  const staged: string[] = [];
  let log = '';
  let attempt = 0;
  let currentNonce = '';
  let currentLogon = '';
  const deps: RunTaskDeps = {
    exec: (file, args) => {
      calls.push({ file, args });
      if (args[0] === '/Create') return { code: script.create?.(currentLogon) ?? 0, output: 'ERROR: Access is denied.' };
      if (args[0] === '/Run') {
        attempt += 1;
        const code = script.run?.() ?? 0;
        if (code === 0 && (script.starts?.(attempt) ?? true)) log += `[t] ${currentNonce} started\n`;
        return { code, output: '' };
      }
      return { code: 0, output: '' };
    },
    stage: (xml) => {
      staged.push(xml);
      currentNonce = /\] ([a-z0-9]+) ' \+ 'started'/.exec(xml.replace(/&apos;/g, "'"))?.[1] ?? '';
      currentLogon = /<LogonType>(\w+)<\/LogonType>/.exec(xml)?.[1] ?? '';
      return { file: 'C:\\Temp\\task.xml', dispose: () => undefined };
    },
    readLog: () => log,
    sleep: async () => undefined,
    userId: () => 'S-1-5-21-1-2-3-1001',
    nonce: (() => { let n = 0; return () => `nonce${(n += 1)}`; })(),
    startTimeoutMs: 1000,
  };
  return { deps, calls, staged };
}

test('the task runs S4U first and returns once its start line is in the log', async () => {
  const { deps, calls, staged } = fakeDeps({});
  assert.deepEqual(await runInWindowsTask(SPEC, deps), { logon: 'S4U' });
  assert.deepEqual(calls.map((c) => c.args.slice(0, 3)), [['/Create', '/TN', 'TimonUpdateInstaller'], ['/Run', '/TN', 'TimonUpdateInstaller']]);
  assert.match(staged[0]!, /<LogonType>S4U<\/LogonType>/);
  assert.match(staged[0]!, /<UserId>S-1-5-21-1-2-3-1001<\/UserId>/);
});

test('an S4U task Windows refuses to register falls back to the interactive token', async () => {
  const { deps, staged } = fakeDeps({ create: (logon) => (logon === 'S4U' ? 1 : 0) });
  assert.deepEqual(await runInWindowsTask(SPEC, deps), { logon: 'InteractiveToken' });
  assert.match(staged[1]!, /<LogonType>InteractiveToken<\/LogonType>/);
});

test('an S4U task that never starts is ended and removed before the interactive one runs', async () => {
  const { deps, calls } = fakeDeps({ starts: (attempt) => attempt > 1 });
  assert.deepEqual(await runInWindowsTask(SPEC, deps), { logon: 'InteractiveToken' });
  assert.deepEqual(calls.map((c) => c.args[0]), ['/Create', '/Run', '/End', '/Delete', '/Create', '/Run']);
});

test('neither logon starting the task throws with what schtasks said', async () => {
  const { deps } = fakeDeps({ create: () => 1 });
  await assert.rejects(runInWindowsTask(SPEC, deps), /TimonUpdateInstaller could not run it \(S4U: ERROR: Access is denied\.; InteractiveToken: ERROR: Access is denied\.\)/);
});

test('a task name that schtasks or PowerShell would have to quote is refused', async () => {
  const { deps, calls } = fakeDeps({});
  await assert.rejects(runInWindowsTask({ ...SPEC, name: 'Timon Update' }, deps), /Invalid task name/);
  assert.equal(calls.length, 0);
});

test('the script holds no double quote, logs the exit code and removes its own task', () => {
  const script = runTaskScript({ ...SPEC, env: { TIMON_HOME: 'C:\\Users\\O\'Neil\\.timon' } }, 'abc123');
  assert.ok(!script.includes('"'), script);
  assert.match(script, /\$l = 'C:\\Users\\O''Neil\\AppData\\Local\\Temp\\timon-update-installer\.log'/);
  assert.match(script, /abc123 ' \+ 'started'/);
  assert.match(script, /abc123 ' \+ 'exit ' \+ \$c/);
  assert.match(script, /\$i\.EnvironmentVariables\['TIMON_HOME'\] = 'C:\\Users\\O''Neil\\\.timon'/);
  assert.match(script, /schtasks\.exe \/Delete \/TN 'TimonUpdateInstaller' \/F/);
  // Every parenthesis opened is closed: PowerShell refuses the whole line otherwise.
  assert.equal((script.match(/\(/g) ?? []).length, (script.match(/\)/g) ?? []).length);
  // cmd.exe's line holds double quotes: they are spelt [char]34.
  const finisher = runTaskScript({ ...SPEC, file: 'C:\\Timon\\cli\\timon.cmd', args: ['upgrade', '--finish'] }, 'n', 'cmd.exe');
  assert.ok(!finisher.includes('"'), finisher);
  assert.match(finisher, /\$i\.FileName = 'cmd\.exe'; \$i\.Arguments = \('\/d \/s \/c ' \+ \[char\]34 \+ /);
});

test('a path with a double quote or a line break never reaches the script', () => {
  assert.throws(() => runTaskScript({ ...SPEC, logFile: 'C:\\a"b.log' }, 'n'), /Invalid task value/);
  assert.throws(() => runTaskScript({ ...SPEC, env: { 'A B': 'x' } }, 'n'), /Invalid task variable/);
});

test('a .cmd runs through cmd.exe, an .exe directly', () => {
  assert.deepEqual(taskProgram('C:\\Timon\\Timon.Setup.exe', ['/S', '--updated']), { file: 'C:\\Timon\\Timon.Setup.exe', args: '/S --updated' });
  const cmd = taskProgram('C:\\Program Files\\Timon\\cli\\timon.cmd', ['upgrade', '--finish'], 'C:\\Windows\\system32\\cmd.exe');
  assert.equal(cmd.file, 'C:\\Windows\\system32\\cmd.exe');
  // Escaped twice, as the npm shims are: timon.cmd hands `%*` to a second parse.
  assert.equal(cmd.args, '/d /s /c "C:\\Program^ Files\\Timon\\cli\\timon.cmd ^^^"upgrade^^^" ^^^"--finish^^^""');
});

test('the definition never fires on its own and runs PowerShell hidden', () => {
  const xml = runTaskXml(SPEC, { userId: 'S-1-5-21-9', logon: 'S4U', nonce: 'n1' });
  assert.match(xml, /<StartBoundary>2026-01-01T00:00:00<\/StartBoundary>/);
  assert.doesNotMatch(xml, /Repetition|LogonTrigger|BootTrigger/);
  assert.match(xml, /<StartWhenAvailable>false<\/StartWhenAvailable>/);
  assert.match(xml, /<Command>powershell\.exe<\/Command>/);
  assert.match(xml, /<Arguments>-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command &quot;/);
  assert.doesNotMatch(xml, /EncodedCommand/);
});
