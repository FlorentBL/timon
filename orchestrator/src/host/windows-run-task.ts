/**
 * Windows: runs one program in a scheduled task of its own, registered for
 * this run and removed by the task itself once the program has exited.
 *
 * Why not a detached spawn (`detached.ts`): a process started from an SSH
 * session stays in the job object OpenSSH puts that session in, and the job
 * is closed, with every process in it, the moment the session ends. Breaking
 * the parent link is not enough: the job is not a tree. Seen on Windows 11
 * (12/12/2026): `timon upgrade` started the NSIS installer detached, returned,
 * the SSH session ended, and the installer was gone 25 s later with nothing
 * in its log. The task service starts the program in a job of its own, out
 * of reach of the session, of `taskkill /T` on the daemon's tree, and of the
 * Timon service's own task when the installer stops it.
 *
 * The task:
 *  - has a time trigger in the past and no repetition: registering it needs no
 *    elevation (a logon trigger does, see `service-install.ts`), and it never
 *    fires on its own; only `/Run` starts it;
 *  - runs as this account, S4U first: it starts whether or not anyone is
 *    logged on to the desktop. When Windows refuses S4U, or never opens the
 *    logon (an account it cannot resolve, TODO #342), the same task with an
 *    interactive token, which needs an open desktop session;
 *  - runs PowerShell, which writes a start line carrying a nonce to the log,
 *    runs the program with its output in the log, writes its exit code, and
 *    deletes the task. The caller waits for the start line: that line, not
 *    `/Run`'s "SUCCESS", proves the program was started.
 *
 * Paths sit in PowerShell literals inside `-Command "…"`: Windows forbids a
 * double quote in a path, so nothing can end the argument early. No
 * `-EncodedCommand`: antivirus heuristics score it.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { escapeArgument, needsCmdShell } from './windows-shell.js';

export type RunTaskSpec = {
  /** Task name: letters, digits and dashes only; it travels through schtasks and PowerShell. */
  name: string;
  file: string;
  args: string[];
  cwd: string;
  /** Set for the program on top of the account's own environment. Never a secret: it is readable in the task. */
  env?: Record<string, string>;
  logFile: string;
};

export type RunTaskExec = (file: string, args: string[]) => { code: number | null; output: string };

export type RunTaskDeps = {
  exec: RunTaskExec;
  /** Writes the definition `schtasks /XML` reads; returns its path and how to remove it. */
  stage: (xml: string) => { file: string; dispose: () => void };
  /** The log's content, `''` when it does not exist yet. */
  readLog: (file: string) => string;
  sleep: (ms: number) => Promise<void>;
  /** The account the task runs as: its SID, else `DOMAIN\user`. */
  userId: () => string;
  nonce?: () => string;
  /** How long a started task has to write its start line. */
  startTimeoutMs?: number;
  comspec?: string;
};

export type RunTaskResult = { logon: 'S4U' | 'InteractiveToken' };

const NAME = /^[A-Za-z0-9-]+$/;
const START_TIMEOUT_MS = 20_000;
const POLL_MS = 500;

function literal(value: string): string {
  if (/[\r\n\0"]/.test(value)) throw new Error('Invalid task value');
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * A PowerShell expression for a command line that holds double quotes, which
 * cannot sit inside `-Command "…"`: each one is spelt `[char]34`.
 */
function quotedExpression(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new Error('Invalid task value');
  return `(${value.split('"').map((part) => `'${part.replace(/'/g, "''")}'`).join(' + [char]34 + ')})`;
}

function xmlText(value: string): string {
  return value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
}

/** One argument for the C runtime's parser, as `CreateProcess` hands it over. */
function crtQuote(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
}

/**
 * What `ProcessStartInfo` runs. A `.cmd` (the package's `timon.cmd`) goes
 * through cmd.exe with the quoting of the npm shims (`windows-shell.ts`).
 */
export function taskProgram(file: string, args: readonly string[], comspec = 'cmd.exe'): { file: string; args: string } {
  if (needsCmdShell(file)) {
    const command = [file.replace(/([()\][%!^"`<>&|;, *?])/g, '^$1'), ...args.map((arg) => escapeArgument(arg, true))].join(' ');
    return { file: comspec, args: `/d /s /c "${command}"` };
  }
  return { file, args: args.map(crtQuote).join(' ') };
}

/** The PowerShell the task runs, one line. */
export function runTaskScript(spec: RunTaskSpec, nonce: string, comspec?: string): string {
  const program = taskProgram(spec.file, spec.args, comspec);
  const log = literal(spec.logFile);
  const stamp = `('[' + (Get-Date -Format o) + '] ${nonce} ' + `;
  const env = Object.entries(spec.env ?? {}).map(([key, value]) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error('Invalid task variable');
    return `$i.EnvironmentVariables[${literal(key)}] = ${literal(value)}; `;
  }).join('');
  return `$l = ${log}; $c = -1; `
    + `Add-Content -LiteralPath $l -Value ${stamp}'started'); `
    // The CLI that registered the task is still exiting; the installer replaces its files.
    + 'Start-Sleep -Seconds 2; '
    + `try { $i = New-Object Diagnostics.ProcessStartInfo; $i.FileName = ${literal(program.file)}; `
    + `$i.Arguments = ${quotedExpression(program.args)}; $i.WorkingDirectory = ${literal(spec.cwd)}; ${env}`
    + '$i.UseShellExecute = $false; $i.CreateNoWindow = $true; $i.RedirectStandardOutput = $true; $i.RedirectStandardError = $true; '
    + '$p = [Diagnostics.Process]::Start($i); $o = $p.StandardOutput.ReadToEndAsync(); $e = $p.StandardError.ReadToEnd(); $p.WaitForExit(); $c = $p.ExitCode; '
    + 'Add-Content -LiteralPath $l -Value $o.Result; Add-Content -LiteralPath $l -Value $e } '
    + 'catch { Add-Content -LiteralPath $l -Value $_.Exception.Message } '
    + `Add-Content -LiteralPath $l -Value ${stamp}'exit ' + $c); `
    + `& schtasks.exe /Delete /TN ${literal(spec.name)} /F | Out-Null`;
}

export function runTaskXml(spec: RunTaskSpec, opts: { userId: string; logon: RunTaskResult['logon']; nonce: string; comspec?: string }): string {
  const script = runTaskScript(spec, opts.nonce, opts.comspec);
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Timon — runs ${xmlText(spec.name)} once, then removes itself.</Description>
  </RegistrationInfo>
  <Triggers>
    <TimeTrigger>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xmlText(opts.userId)}</UserId>
      <LogonType>${opts.logon}</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>false</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>powershell.exe</Command>
      <Arguments>${xmlText(`-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command "${script}"`)}</Arguments>
      <WorkingDirectory>${xmlText(spec.cwd)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

async function startedWithin(deps: RunTaskDeps, spec: RunTaskSpec, nonce: string): Promise<boolean> {
  const deadline = (deps.startTimeoutMs ?? START_TIMEOUT_MS);
  for (let waited = 0; ; waited += POLL_MS) {
    if (deps.readLog(spec.logFile).includes(`${nonce} started`)) return true;
    if (waited >= deadline) return false;
    await deps.sleep(POLL_MS);
  }
}

/**
 * Registers the task, runs it and waits for its start line. Throws with what
 * schtasks said when neither logon starts it.
 */
export async function runInWindowsTask(spec: RunTaskSpec, deps: RunTaskDeps = defaultRunTaskDeps()): Promise<RunTaskResult> {
  if (!NAME.test(spec.name)) throw new Error('Invalid task name');
  const userId = deps.userId();
  const failures: string[] = [];
  for (const logon of ['S4U', 'InteractiveToken'] as const) {
    const nonce = deps.nonce?.() ?? randomBytes(8).toString('hex');
    const staged = deps.stage(runTaskXml(spec, { userId, logon, nonce, comspec: deps.comspec }));
    let created: ReturnType<RunTaskExec>;
    try {
      created = deps.exec('schtasks', ['/Create', '/TN', spec.name, '/XML', staged.file, '/F']);
    } finally {
      staged.dispose();
    }
    if (created.code !== 0) {
      failures.push(`${logon}: ${created.output.trim() || `exit ${created.code ?? 'unknown'}`}`);
      continue;
    }
    const ran = deps.exec('schtasks', ['/Run', '/TN', spec.name]);
    if (ran.code === 0 && await startedWithin(deps, spec, nonce)) return { logon };
    failures.push(`${logon}: ${ran.code === 0 ? 'the task did not start' : ran.output.trim() || `exit ${ran.code ?? 'unknown'}`}`);
    // A start that came late must not run beside the next attempt.
    deps.exec('schtasks', ['/End', '/TN', spec.name]);
    deps.exec('schtasks', ['/Delete', '/TN', spec.name, '/F']);
  }
  throw new Error(`the scheduled task ${spec.name} could not run it (${failures.join('; ')})`);
}

/** `whoami /user` prints the SID in ASCII whatever the console code page. */
function currentUserId(exec: RunTaskExec): string {
  const res = exec('whoami', ['/user', '/fo', 'csv', '/nh']);
  const sid = /"(S-1-\d+(?:-\d+)+)"/.exec(res.output)?.[1];
  if (res.code === 0 && sid) return sid;
  const user = process.env.USERNAME ?? '';
  return process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${user}` : user;
}

export function defaultRunTaskDeps(): RunTaskDeps {
  const exec: RunTaskExec = (file, args) => {
    const res = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
    return { code: res.error ? null : res.status, output: `${res.stdout ?? ''}${res.stderr ?? ''}${res.error ? res.error.message : ''}` };
  };
  return {
    exec,
    stage: (xml) => {
      const dir = mkdtempSync(join(tmpdir(), 'timon-run-task-'));
      const file = join(dir, 'task.xml');
      // UTF-16 with a BOM: what `schtasks /XML` reads without losing characters.
      writeFileSync(file, `﻿${xml}`, 'utf16le');
      return { file, dispose: () => rmSync(dir, { recursive: true, force: true }) };
    },
    readLog: (file) => {
      try { return readFileSync(file, 'utf8'); } catch { return ''; }
    },
    sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    userId: () => currentUserId(exec),
    comspec: process.env.ComSpec ?? process.env.comspec,
  };
}
