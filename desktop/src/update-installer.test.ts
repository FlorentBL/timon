/**
 * The silent installation of a verified update (docs/AUTO-UPDATE.md §10,
 * volet F): which command each system gets, that nothing from the network is
 * ever part of a program text, and how each refusal falls back.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHECKSUM_EXIT, MAC_ADMIN_SCRIPT, NSIS_SERVICE_PAUSE_FAILED, NSIS_SERVICE_STILL_RUNNING, NSIS_SILENT_ARGS, ROOT_INSTALL_SCRIPT, WINDOWS_NOT_STARTED, WINDOWS_RESULT_FILE,
  WINDOWS_BOOTSTRAP, WINDOWS_LAUNCHER, WINDOWS_LAUNCH_CANCELLED, WINDOWS_LAUNCH_STANDARD_ACCOUNT, WINDOWS_PROGRESS_FALLBACK, WINDOWS_WATCHER, WINDOWS_WATCHER_FILE,
  debCommand, debOutcome, macCommand, macOutcome, silentInstall, takeWindowsInstallFailure, windowHandle, windowsCommand, windowsInstallFailureReason,
  windowsOutcome, windowsResultFile, windowsWatcherScript,
  type Command, type CommandResult, type InstallerSystem, type WindowsProgressView,
} from './update-installer.js';
import { THEME } from './data-update.js';
import { INSTALL_PROGRESS_FILE, INSTALL_PROGRESS_LINE, INSTALLER_PROGRESS_TOKENS, UPDATE_STEPS } from './update-steps.js';

const SHA = 'a'.repeat(64);
// Everything a hostile name could try on each shell: none of it may reach a program text.
const HOSTILE = `Timon Setup 'x' "y" $(id) \`id\` ; & | %PATH% !z`;

function fakeSystem(platform: NodeJS.Platform, overrides: Partial<InstallerSystem> = {}) {
  const ran: Command[] = [];
  const written: { path: string; bytes: Buffer }[] = [];
  const system: InstallerSystem = {
    platform,
    env: { SystemRoot: 'D:\\Win', ELECTRON_RUN_AS_NODE: '1', TIMON_HOME: 'C:\\Users\\Ana\\.timon' },
    appExe: platform === 'win32' ? 'C:\\Users\\Ana\\AppData\\Local\\Programs\\Timon\\Timon.exe' : '/opt/Timon/timon-desktop',
    executable: () => true,
    run: async (command) => { ran.push(command); return { code: 0, stderr: '' }; },
    writeFile: (path, bytes) => { written.push({ path, bytes }); },
    ownerWindow: () => '197322',
    ...overrides,
  };
  return { system, ran, written };
}

const LITERAL = /^\[Text\.Encoding\]::UTF8\.GetString\(\[Convert\]::FromBase64String\('([A-Za-z0-9+/=]*)'\)\)$/;
const decode = (literal: string): string => {
  const found = LITERAL.exec(literal);
  assert.ok(found, `not a base64 literal: ${literal}`);
  return Buffer.from(found[1]!, 'base64').toString('utf8');
};

/** The values put in front of the watcher or the bootstrap, decoded as PowerShell would. */
function watcherValues(script: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of script.split('\n')) {
    const literal = /^\$(installer|app|result|progress|logo|title|detail|percentText|watcher) = (.*)$/.exec(line);
    if (literal) values[literal[1]!] = decode(literal[2]!);
    const sha = /^\$(sha|watcherSha) = '([a-f0-9]{64})'$/.exec(line);
    if (sha) values[sha[1]!] = sha[2]!;
  }
  return values;
}

/** The step labels and the colours put in front of the watcher. */
function watcherView(script: string): { steps: string[]; palette: Record<string, string> } {
  const labels = /^\$labels = @\((.*)\)$/m.exec(script)?.[1] ?? '';
  const steps = labels.split(', ').map(decode);
  const palette = Object.fromEntries([...(/^\$palette = @\{ (.*) \}$/m.exec(script)?.[1] ?? '').matchAll(/(\w+) = '([^']*)'/g)].map((m) => [m[1]!, m[2]!]));
  return { steps, palette };
}

/** The watcher the bootstrap of `command` runs: the file the shell wrote, checked against the sha256 in the bootstrap. */
function writtenWatcher(command: Command, written: { path: string; bytes: Buffer }[]): string {
  const bootstrap = Buffer.from(command.env!.TIMON_UPDATE_ELEVATED!.split(' ')[7]!, 'base64').toString('utf16le');
  const values = watcherValues(bootstrap);
  const file = written.find((entry) => entry.path === values.watcher);
  assert.ok(file, 'the bootstrap runs the file the shell wrote');
  assert.equal(createHash('sha256').update(file.bytes).digest('hex'), values.watcherSha);
  return file.bytes.toString('utf8');
}

test('Windows: the shell waits for a PowerShell launcher, by absolute path, which starts the elevated watcher', async () => {
  const path = `C:\\Users\\Ana\\.timon\\updates\\0.1.9\\${HOSTILE}.exe`;
  const { system, ran, written } = fakeSystem('win32');
  assert.deepEqual(await silentInstall({ format: 'nsis', path, sha256: SHA, prompt: '' }, system), { status: 'handed_over' });
  assert.equal(ran.length, 1, 'run to completion: the shell is still open while the permission is asked');
  const [command] = ran;
  assert.equal(command!.file, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  // I6 of audit-packaged-os: no profile, no prompt, no policy in the way.
  assert.deepEqual(command!.args.slice(0, 7), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand']);
  assert.equal(Buffer.from(command!.args[7]!, 'base64').toString('utf16le'), WINDOWS_LAUNCHER);
  assert.equal('watcher' in command!, false, 'only the launcher is run');
  const env = command!.env!;
  assert.equal(env.TIMON_UPDATE_POWERSHELL, command!.file, 'the elevated watcher runs on the same system PowerShell');
  assert.equal(env.TIMON_UPDATE_OWNER, '197322', 'the prompt is owned by the window the person clicked in');
  assert.equal(env.TIMON_UPDATE_DIR, 'C:\\Users\\Ana\\.timon\\updates\\0.1.9', 'never inside the folder being replaced');
  assert.equal(env.ELECTRON_RUN_AS_NODE, undefined, 'nothing started from here is Node');
  assert.equal(env.TIMON_HOME, 'C:\\Users\\Ana\\.timon');
  assert.equal(command!.cwd, 'C:\\Users\\Ana\\.timon\\updates\\0.1.9');
  // The elevated command line: the same flags, then the bootstrap with its values as base64 literals.
  const elevated = env.TIMON_UPDATE_ELEVATED!.split(' ');
  assert.deepEqual(elevated.slice(0, 7), [...command!.args.slice(0, 7)]);
  assert.equal(elevated.length, 8);
  const bootstrap = Buffer.from(elevated[7]!, 'base64').toString('utf16le');
  assert.ok(bootstrap.endsWith(WINDOWS_BOOTSTRAP));
  assert.ok(!bootstrap.includes('Ana'), 'no character of a name reaches the program text');
  // Far under the 32 767 characters of a Windows command line, whatever the watcher says.
  assert.ok(env.TIMON_UPDATE_ELEVATED!.length < 8000, String(env.TIMON_UPDATE_ELEVATED!.length));
  assert.deepEqual(watcherValues(bootstrap), {
    watcher: `C:\\Users\\Ana\\.timon\\updates\\0.1.9\\${WINDOWS_WATCHER_FILE}`,
    watcherSha: createHash('sha256').update(written[0]!.bytes).digest('hex'),
    result: `C:\\Users\\Ana\\.timon\\updates\\0.1.9\\${WINDOWS_RESULT_FILE}`,
  });
  // The watcher the shell wrote beside the installer, with its values as base64 literals.
  assert.equal(written.length, 1);
  const script = writtenWatcher(command!, written);
  assert.ok(script.endsWith(WINDOWS_WATCHER));
  assert.ok(!script.includes(path) && !script.includes('Ana'), 'no character of a name reaches the program text');
  assert.deepEqual(watcherValues(script), {
    installer: path,
    sha: SHA,
    app: system.appExe,
    result: `C:\\Users\\Ana\\.timon\\updates\\0.1.9\\${WINDOWS_RESULT_FILE}`,
    progress: `C:\\Users\\Ana\\.timon\\updates\\0.1.9\\${INSTALL_PROGRESS_FILE}`,
    logo: 'C:\\Users\\Ana\\AppData\\Local\\Programs\\Timon\\resources\\app\\public\\icon-512.png',
    title: WINDOWS_PROGRESS_FALLBACK.title,
    detail: WINDOWS_PROGRESS_FALLBACK.detail,
    percentText: WINDOWS_PROGRESS_FALLBACK.percent,
  });
  assert.deepEqual(watcherView(script), { steps: WINDOWS_PROGRESS_FALLBACK.steps, palette: { ...THEME } });
});

test('Windows: a watcher the shell could not write installs nothing', async () => {
  const { system, ran } = fakeSystem('win32', { writeFile: () => { throw new Error('EACCES: permission denied'); } });
  const outcome = await silentInstall({ format: 'nsis', path: 'C:\\u\\Timon Setup 0.1.9.exe', sha256: SHA, prompt: '' }, system);
  assert.equal(outcome.status, 'failed');
  assert.deepEqual(ran, [], 'no permission is asked for a watcher that is not there');
});

// The watcher, its window and its words came to ~32 000 characters of command line (11 900 of script, 2.7
// characters each once encoded): Windows stops at 32 767. The file is run only if its bytes are the ones hashed.
test('Windows: the bootstrap runs the watcher\'s bytes it read and hashed, and nothing else', () => {
  const at = (text: string): number => {
    const index = WINDOWS_BOOTSTRAP.indexOf(text);
    assert.ok(index >= 0, text);
    return index;
  };
  const opened = at('[IO.File]::Open($watcher, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)');
  const read = at('$file.Read($bytes, $read, $bytes.Length - $read)');
  const hashed = at('ComputeHash($bytes)');
  const refused = at("if ($actual -ne $watcherSha) { throw 'checksum' }");
  const run = at('. ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($bytes)))');
  assert.ok(opened < read && read < hashed && hashed < refused && refused < run);
  // Refused: the next launch says the installer never started.
  assert.ok(at(`[IO.File]::WriteAllText($result, '${WINDOWS_NOT_STARTED}')`) < run);
  assert.match(WINDOWS_BOOTSTRAP, /if \(\$file\.Length -gt \d+\) \{ throw 'size' \}/);
  assert.doesNotMatch(WINDOWS_BOOTSTRAP, /Invoke-Expression|iex |Get-Content|\$env:/);
});

test('Windows: the progress window says what the shell gives it, as literals no character breaks out of', async () => {
  // french-ok: accented, non-ASCII words the base64 literals must carry intact
  const steps = ['Vérification', 'Pause $(calc)', 'Fermeture', "Mise de côté'", 'Décompression', 'Mise en place', 'Service', 'Démarrage'];
  // french-ok: accented, non-ASCII words the base64 literals must carry intact
  const progress: WindowsProgressView = { title: `Mise à jour vers 0.1.9 ${HOSTILE}`, detail: 'Timon s’installe… $(calc)', steps, percent: '# %', palette: { ...THEME, primary: '#B4683F' } };
  const { system, ran, written } = fakeSystem('win32');
  await silentInstall({ format: 'nsis', path: 'C:\\u\\Timon Setup 0.1.9.exe', sha256: SHA, prompt: '', progress }, system);
  const script = writtenWatcher(ran[0]!, written);
  const values = watcherValues(script);
  assert.deepEqual({ title: values.title, detail: values.detail, percent: values.percentText }, { title: progress.title, detail: progress.detail, percent: '# %' });
  assert.deepEqual(watcherView(script), { steps, palette: { ...THEME, primary: '#B4683F' } });
  assert.ok(!script.includes('calc') && !script.includes('Mise'), 'no character of the text reaches the program text');

  // A colour that is not one, or a list that is not the steps, never reaches the script: the shell's own view does.
  const hostile = { ...progress, steps: steps.slice(1), palette: { ...THEME, primary: "#000'; calc; '" } };
  const other = fakeSystem('win32');
  await silentInstall({ format: 'nsis', path: 'C:\\u\\Timon Setup 0.1.9.exe', sha256: SHA, prompt: '', progress: hostile }, other.system);
  const fallback = writtenWatcher(other.ran[0]!, other.written);
  assert.deepEqual(watcherView(fallback), { steps: WINDOWS_PROGRESS_FALLBACK.steps, palette: { ...THEME } });
  assert.ok(!fallback.includes('calc'));
  assert.equal(WINDOWS_PROGRESS_FALLBACK.steps.length, UPDATE_STEPS.length);
});

// The maintainer's run on Windows 11 (0.1.12-rc.2 to 0.1.12): nearly three minutes
// without anything on screen between the permission prompt and the new
// window, taken for a failed update. Then (29/11/2026) a window, but one line and a
// moving bar for every step: "nothing says what it does".
test('Windows: a progress window stays up from the permission to the new Timon\'s window, and never stands in the way', () => {
  const at = (text: string): number => {
    const index = WINDOWS_WATCHER.indexOf(text);
    assert.ok(index >= 0, text);
    return index;
  };
  const shown = at('$w.Show(); $w.Hide(); $w.Show()');
  assert.ok(shown < at('ComputeHash($hold)'), 'shown before the hash, right after the permission');
  // Loaded inside a try: a Windows without WPF waits as before, without the window.
  assert.ok(at('try {\n Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase') < shown);
  assert.ok(at('} catch { $ui = $null }') > shown);
  // No compiler: Add-Type with C# compiles in the person's temporary folder, which an elevated process must not load from.
  assert.doesNotMatch(WINDOWS_WATCHER, /-TypeDefinition|-MemberDefinition|DllImport|DefineDynamicAssembly/);
  assert.match(WINDOWS_WATCHER, /Topmost="True"/);
  assert.ok(at('if (-not $closing) { $e.Cancel = $true }') < shown, 'nothing to close: it would hide the only sign of the update');
  assert.ok(WINDOWS_WATCHER.includes('$w.DragMove()'), 'it can be moved out of the way');
  // The logo is read whole before the installer moves the previous version away.
  assert.ok(at('[IO.File]::ReadAllBytes($logo)') < at('[Diagnostics.Process]::Start($info)'));
  assert.ok(WINDOWS_WATCHER.includes("$bmp.CacheOption = 'OnLoad'"));
  // The window keeps answering while the installer runs, and paints each new step.
  const pumped = at('while (-not $process.WaitForExit(0)) { Read-Feed; Show-Steps; Pump 100 }');
  assert.ok(at('[Diagnostics.Process]::Start($info)') < pumped && pumped < at('$process.WaitForExit()'));
  assert.ok(WINDOWS_WATCHER.includes('[Windows.Threading.Dispatcher]::PushFrame($df)'));
  // Timon first, then the service's task for the window only; a failed installer marks where it stopped.
  const service = at("if ($outcome -ne '0') { $failed = $step } elseif ($ui) {\n  $step = 6; Show-Steps");
  assert.ok(at('$outcome = [string]$process.ExitCode') < at('[Diagnostics.Process]::Start($again) | Out-Null'));
  assert.ok(at('[Diagnostics.Process]::Start($again) | Out-Null') < service);
  assert.ok(service < at("[string](Get-ScheduledTask -TaskName 'TimonOrchestrator' -TaskPath '\\' -ErrorAction Stop).State"));
  assert.ok(service < at('$step = 7; Show-Steps'));
  // Closed once a Timon window of this session is up, a minute at most, after the service step.
  const closed = at('try { $ui.Close() } catch { }');
  assert.ok(at('$step = 7; Show-Steps') < at('$until = [DateTime]::UtcNow.AddSeconds(60)'));
  assert.ok(at('$_.SessionId -eq $session -and $_.MainWindowHandle -ne [IntPtr]::Zero') < closed);
  assert.ok(at('$closing = $true') < closed);
  assert.doesNotMatch(WINDOWS_WATCHER, /ShowDialog|Application\]::Run\(/, 'never a modal loop: the installer must be waited for');
  // One row per step, words set from the literals, never parsed as XAML.
  assert.ok(WINDOWS_WATCHER.includes(' $marks = foreach ($label in $labels) {'));
  assert.ok(WINDOWS_WATCHER.includes('$text.Text = $labels[$i]'));
  const xaml = /XamlReader\]::Parse\('([^']*)'\)/.exec(WINDOWS_WATCHER)?.[1] ?? '';
  assert.ok(xaml.startsWith('<Window '), 'the window is a constant');
  assert.doesNotMatch(xaml, /\$|\{/);
});

// The installer tells its steps through a file beside it: that file must never let anyone else write where the
// elevated installer writes, nor put anything but a step on screen.
test('Windows: the progress file is the watcher\'s own, and only a step of the closed list is believed', () => {
  const at = (text: string): number => {
    const index = WINDOWS_WATCHER.indexOf(text);
    assert.ok(index >= 0, text);
    return index;
  };
  // Made after the installer is held (its folder cannot be swapped), never over an existing name, and
  // always held without delete sharing, so the path the installer opens keeps naming it.
  const made = at('[IO.FileStream]::new($progress, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::ReadWrite)');
  const kept = at('$feed = [IO.FileStream]::new($progress, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)');
  assert.ok(at("if ($actual -ne $sha) { throw 'checksum' }") < made && made < kept && kept < at('$made.Dispose()'));
  assert.ok(kept < at('[Diagnostics.Process]::Start($info)'));
  assert.doesNotMatch(WINDOWS_WATCHER, /FileShare\]::(Delete|ReadWrite, \[IO\.FileShare\]::Delete)|FileShare.Delete/);
  // The same closed list as the app's reader and the installer's lines, matched whole and case-sensitive.
  assert.ok(WINDOWS_WATCHER.includes(`-cmatch '${INSTALL_PROGRESS_LINE.source}'`));
  assert.ok(WINDOWS_WATCHER.includes(`@(${INSTALLER_PROGRESS_TOKENS.map((token) => `'${token}'`).join(', ')})`));
  // Read from the tail only, a partial line kept short: a large file is not the installer's.
  assert.ok(WINDOWS_WATCHER.includes('$from = [Math]::Max($script:seen, $len - 4096)'));
  assert.ok(WINDOWS_WATCHER.includes('$script:tail = $last.Substring(0, [Math]::Min(64, $last.Length))'));
  // Released last: the next Timon reads it once the watcher let go.
  assert.ok(at('if ($feed) { $feed.Dispose() }') > at('try { $ui.Close() } catch { }'));
});

test('Windows: only a granted permission lets the shell quit', async () => {
  const input = { format: 'nsis' as const, path: 'C:\\u\\Timon Setup 0.1.9.exe', sha256: SHA, prompt: '' };
  const outcome = async (code: number | null, stderr = '') => silentInstall(input, fakeSystem('win32', { run: async () => ({ code, stderr }) }).system);
  assert.deepEqual(await outcome(0), { status: 'handed_over' });
  assert.deepEqual(await outcome(WINDOWS_LAUNCH_CANCELLED), { status: 'cancelled' }, 'a "No" on the prompt keeps Timon open');
  const standard = await outcome(WINDOWS_LAUNCH_STANDARD_ACCOUNT);
  assert.equal(standard.status, 'unavailable', 'a standard account gets the visible installer');
  assert.deepEqual(await outcome(1, 'Access is denied.\r\n'), { status: 'failed', reason: 'Access is denied.' });
  assert.equal((await outcome(null)).status, 'failed');
  assert.deepEqual(windowsOutcome({ code: 0, stderr: '' }), { status: 'handed_over' });
});

test('Windows: the launcher checks the account, asks for the permission owned by the window, and tells a refusal apart', () => {
  const admin = WINDOWS_LAUNCHER.indexOf("Select-String -SimpleMatch 'S-1-5-32-544')) { exit 3 }");
  const runas = WINDOWS_LAUNCHER.indexOf("$info.Verb = 'runas'");
  assert.ok(admin > 0 && admin < runas, 'a standard account is sent to the installer before any prompt');
  assert.ok(WINDOWS_LAUNCHER.includes("[IO.Path]::Combine($env:SystemRoot, 'System32', 'whoami.exe')"), 'whoami by absolute path');
  assert.ok(WINDOWS_LAUNCHER.includes('$info.ErrorDialog = $true; $info.ErrorDialogParentHandle = [IntPtr][Int64]$env:TIMON_UPDATE_OWNER'));
  assert.ok(WINDOWS_LAUNCHER.includes('$info.Arguments = $env:TIMON_UPDATE_ELEVATED'));
  assert.match(WINDOWS_LAUNCHER, /NativeErrorCode -eq 1223\) \{ exit 4 \}/, 'ERROR_CANCELLED is the person saying no');
  assert.doesNotMatch(WINDOWS_LAUNCHER, /Start-Process|Invoke-Expression|iex /);
});

test('Windows: the owner window is a plain number or nothing', () => {
  const base = { path: 'C:\\u\\Timon Setup 0.1.9.exe', sha256: SHA, appExe: 'C:\\Timon\\Timon.exe' };
  assert.equal(windowsCommand({ ...base, env: { TIMON_UPDATE_OWNER: '12' }, owner: null }).env!.TIMON_UPDATE_OWNER, undefined, 'never inherited');
  assert.equal(windowsCommand({ ...base, env: {}, owner: '1; calc' }).env!.TIMON_UPDATE_OWNER, undefined);
  assert.equal(windowsCommand({ ...base, env: {}, owner: '4242' }).env!.TIMON_UPDATE_OWNER, '4242');
  const handle = Buffer.alloc(8);
  handle.writeBigUInt64LE(0x2_0a_3cn);
  assert.equal(windowHandle(handle), String(0x2_0a_3c));
  const short = Buffer.alloc(4);
  short.writeUInt32LE(77);
  assert.equal(windowHandle(short), '77');
  assert.equal(windowHandle(Buffer.alloc(8)), null);
  assert.equal(windowHandle(Buffer.alloc(2)), null);
  assert.equal(windowHandle(undefined), null);
  assert.throws(() => windowsWatcherScript({ installer: 'C:\\u.exe', sha256: "a' ; calc", app: 'C:\\t.exe', result: 'C:\\r.txt' }));
});

test('Windows: the watcher hashes the installer under a read lock and runs it silently', () => {
  assert.deepEqual([...NSIS_SILENT_ARGS], ['/S', '--updated', '--timon-app-update']);
  assert.ok(WINDOWS_WATCHER.includes("$info.Arguments = '/S --updated --timon-app-update'"));
  // Read-only sharing from the hash to the installer's exit: nothing rewrites or renames it in between.
  const hold = WINDOWS_WATCHER.indexOf('[IO.FileShare]::Read)');
  const hash = WINDOWS_WATCHER.indexOf('ComputeHash($hold)');
  const start = WINDOWS_WATCHER.indexOf('[Diagnostics.Process]::Start($info)');
  const release = WINDOWS_WATCHER.indexOf('$hold.Dispose()');
  assert.ok(hold > 0 && hold < hash && hash < start && start < WINDOWS_WATCHER.indexOf('WaitForExit()') && WINDOWS_WATCHER.indexOf('WaitForExit()') < release);
  assert.match(WINDOWS_WATCHER, /\$actual -ne \$sha\) \{ throw/);
  // Literal paths: no wildcard or provider interpretation of what comes from the environment.
  assert.doesNotMatch(WINDOWS_WATCHER, /Start-Process|Invoke-Expression|iex /);
  assert.doesNotMatch(WINDOWS_WATCHER, /\$env:TIMON_UPDATE_/, 'an elevated process does not get the shell\'s environment');
});

test('Windows: after either installer outcome, Explorer reopens Timon even when its service relay is running', () => {
  const exited = WINDOWS_WATCHER.indexOf('$outcome = [string]$process.ExitCode');
  const launch = WINDOWS_WATCHER.indexOf('if ([IO.File]::Exists($app)) {');
  const start = WINDOWS_WATCHER.indexOf('[Diagnostics.Process]::Start($again)');
  const window = WINDOWS_WATCHER.indexOf('MainWindowHandle');
  assert.ok(exited >= 0 && exited < launch && launch < start && start < window);
  assert.doesNotMatch(WINDOWS_WATCHER.slice(exited, start), /Get-Process -Name \$name/);
  assert.ok(WINDOWS_WATCHER.includes("$again.FileName = [IO.Path]::Combine($env:SystemRoot, 'explorer.exe')"));
  assert.ok(WINDOWS_WATCHER.includes(`$again.Arguments = '"' + $app + '"'`));
  assert.match(WINDOWS_WATCHER, /SessionId -eq \$session -and \$_\.MainWindowHandle -ne \[IntPtr\]::Zero/);
});

/**
 * The relaunch used to wait for the boot task to run again, which only
 * happens at the pause's resume, after the installer has exited: two to six
 * seconds more than 0.1.13. Explorer is now asked at the installer's exit,
 * and the task is only read to paint the window's step.
 */
test('Windows: Timon is reopened at the installer\'s exit, never after the service\'s task', () => {
  const exited = WINDOWS_WATCHER.indexOf('$outcome = [string]$process.ExitCode');
  const start = WINDOWS_WATCHER.indexOf('[Diagnostics.Process]::Start($again)');
  const task = WINDOWS_WATCHER.indexOf('Get-ScheduledTask');
  assert.ok(exited > 0 && start > exited && task > start, 'Explorer is asked before the task is read');
  // Between the exit and the launch: the verdict and the last steps, no wait of any kind.
  assert.doesNotMatch(WINDOWS_WATCHER.slice(exited, start), /Pump |Start-Sleep|WaitForExit|Get-ScheduledTask/);
  // Without a window, nothing waits on the task at all.
  assert.ok(WINDOWS_WATCHER.includes("if ($outcome -ne '0') { $failed = $step } elseif ($ui) {"));
  assert.equal(WINDOWS_WATCHER.split('Get-ScheduledTask').length, 2, 'one read of the task, inside the window-only branch');
});

test('macOS: the administrator prompt runs root\'s script; the file, its hash and the prompt are arguments, never script', async () => {
  const path = `/Users/ana/.timon/updates/0.1.9/${HOSTILE}.pkg`;
  const prompt = 'Timon needs your password to install version 0.1.9.';
  const { system, ran } = fakeSystem('darwin');
  assert.deepEqual(await silentInstall({ format: 'pkg', path, sha256: SHA, prompt }, system), { status: 'installed' });
  const [command] = ran;
  assert.deepEqual(command, macCommand({ path, sha256: SHA, prompt }));
  assert.equal(command!.file, '/usr/bin/osascript');
  const lines = MAC_ADMIN_SCRIPT.flatMap((line) => ['-e', line]);
  assert.deepEqual(command!.args.slice(0, lines.length), lines);
  assert.deepEqual(command!.args.slice(lines.length), [ROOT_INSTALL_SCRIPT, path, SHA, prompt]);
  for (const line of MAC_ADMIN_SCRIPT) assert.ok(!line.includes('Users'), 'no value inside the AppleScript');
  // Each value reaches the shell quoted by AppleScript itself.
  assert.match(MAC_ADMIN_SCRIPT[1]!, /quoted form of \(item 1 of argv\).*quoted form of \(item 2 of argv\).*quoted form of \(item 3 of argv\).*with prompt \(item 4 of argv\) with administrator privileges/);
});

test('Linux: pkexec runs root\'s script with apt-get, or dpkg on a system without apt', async () => {
  const path = `/home/ana/.timon/updates/0.1.9/${HOSTILE}.deb`;
  const { system, ran } = fakeSystem('linux');
  assert.deepEqual(await silentInstall({ format: 'deb', path, sha256: SHA, prompt: 'ignored' }, system), { status: 'installed' });
  assert.deepEqual(ran[0], { file: '/usr/bin/pkexec', args: ['/bin/sh', '-c', ROOT_INSTALL_SCRIPT, 'timon-update', path, SHA, 'apt'], cwd: '/home/ana/.timon/updates/0.1.9' });
  const noApt = fakeSystem('linux', { executable: (p) => !p.endsWith('apt-get') });
  await silentInstall({ format: 'deb', path, sha256: SHA, prompt: '' }, noApt.system);
  assert.equal(noApt.ran[0]!.args.at(-1), 'dpkg');
  assert.deepEqual(debCommand({ path, sha256: SHA, pkexec: '/bin/pkexec', apt: false }).file, '/bin/pkexec');
});

test('root\'s script installs only a copy that hashes to the signed sha256, whatever the file name', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'timon silent '));
  const file = join(dir, `${HOSTILE}.deb`);
  writeFileSync(file, 'a verified package');
  const good = createHash('sha256').update('a verified package').digest('hex');
  const run = (sha: string, how: string) => spawnSync('/bin/sh', ['-c', ROOT_INSTALL_SCRIPT, 'timon-update', file, sha, how], { encoding: 'utf8' });
  // A wrong hash stops before any installer runs; the right one reaches the dispatch (64 = no such installer).
  assert.equal(run('b'.repeat(64), 'dpkg').status, CHECKSUM_EXIT);
  assert.equal(run(good, 'neither').status, 64);
  assert.equal(run(`${good}; touch pwned`, 'neither').status, CHECKSUM_EXIT);
});

test('a dismissed prompt is a cancel, not an error; a refusal or a failure falls back', () => {
  const r = (code: number | null, stderr = ''): CommandResult => ({ code, stderr });
  assert.deepEqual(macOutcome(r(0)), { status: 'installed' });
  assert.deepEqual(macOutcome(r(1, '0:250: execution error: User canceled. (-128)\n')), { status: 'cancelled' });
  assert.equal(macOutcome(r(1, 'execution error: installer: Error - the package path specified was invalid. (1)')).status, 'failed');
  assert.match((macOutcome(r(1, `execution error:  (${CHECKSUM_EXIT})`)) as { reason: string }).reason, /changed/);
  assert.deepEqual(debOutcome(r(0)), { status: 'installed' });
  assert.deepEqual(debOutcome(r(126)), { status: 'cancelled' });
  assert.equal(debOutcome(r(127, 'Error executing command as another user: No authentication agent found.')).status, 'unavailable');
  assert.match((debOutcome(r(CHECKSUM_EXIT)) as { reason: string }).reason, /changed/);
  assert.equal(debOutcome(r(100, 'E: Could not get lock /var/lib/dpkg/lock-frontend.')).status, 'failed');
  assert.equal(debOutcome(r(null)).status, 'failed');
});

test('no tool, a program that cannot start, a bad checksum or another system: never silent', async () => {
  const deb = { format: 'deb' as const, path: '/home/ana/u.deb', sha256: SHA, prompt: '' };
  assert.equal((await silentInstall(deb, fakeSystem('linux', { executable: () => false }).system)).status, 'unavailable');
  const enoent = fakeSystem('linux', { run: async () => { throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }); } });
  assert.equal((await silentInstall(deb, enoent.system)).status, 'unavailable');
  const noPowershell = fakeSystem('win32', { executable: () => false });
  assert.equal((await silentInstall({ format: 'nsis', path: 'C:\\u.exe', sha256: SHA, prompt: '' }, noPowershell.system)).status, 'unavailable');
  assert.deepEqual(noPowershell.ran, []);
  const spawnFails = fakeSystem('win32', { run: async () => { throw new Error('EPERM'); } });
  assert.deepEqual(await silentInstall({ format: 'nsis', path: 'C:\\u.exe', sha256: SHA, prompt: '' }, spawnFails.system), { status: 'unavailable', reason: 'EPERM' });
  const other = fakeSystem('linux');
  assert.equal((await silentInstall({ ...deb, format: 'pkg' }, other.system)).status, 'unavailable');
  assert.equal((await silentInstall({ ...deb, sha256: 'not-a-hash' }, other.system)).status, 'failed');
  assert.equal((await silentInstall({ ...deb, path: 'u.deb' }, other.system)).status, 'failed');
  assert.deepEqual(other.ran, []);
});

test('the launcher never runs from the install folder', () => {
  const command = windowsCommand({ path: 'C:\\Users\\Ana\\.timon\\updates\\0.1.9\\Timon Setup 0.1.9.exe', sha256: SHA, appExe: 'C:\\Program Files\\Timon\\Timon.exe', env: {} });
  assert.equal(command.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.equal(command.cwd, 'C:\\Users\\Ana\\.timon\\updates\\0.1.9');
});

// 0.1.7 to 0.1.8 update: the installer went on over a daemon it had not ended.
// It now stops with a code of its own, silently under /S: the watcher is the
// only witness, and the shell had quit.
test('Windows: the watcher writes how the installer ended, unless it ended well', () => {
  const started = WINDOWS_WATCHER.indexOf('[Diagnostics.Process]::Start($info)');
  const waited = WINDOWS_WATCHER.indexOf('$process.WaitForExit()');
  const read = WINDOWS_WATCHER.indexOf('$outcome = [string]$process.ExitCode');
  const written = WINDOWS_WATCHER.indexOf("if ($result -and $outcome -ne '0') { try { [IO.File]::WriteAllText($result, $outcome) } catch { } }");
  assert.ok(started > 0 && started < waited && waited < read && read < written, WINDOWS_WATCHER);
  assert.ok(written < WINDOWS_WATCHER.indexOf('[Diagnostics.Process]::Start($again)'), 'written before Timon is started again, which reads it');
  // An installer that never ran (changed bytes, a start Windows refused) is said too, and a stale verdict is not kept.
  assert.ok(WINDOWS_WATCHER.includes(`$outcome = '${WINDOWS_NOT_STARTED}'`));
  const cleared = WINDOWS_WATCHER.indexOf('if ($result) { try { [IO.File]::Delete($result) } catch { } }');
  assert.ok(cleared > 0 && cleared < started);
  assert.equal(windowsResultFile('D:\\Data\\updates\\0.1.9\\Timon Setup 0.1.9.exe'), `D:\\Data\\updates\\0.1.9\\${WINDOWS_RESULT_FILE}`);
});

test('Windows: the next launch reports the installer\'s failure code once, and says what to do', () => {
  const root = mkdtempSync(join(tmpdir(), 'timon-updates-'));
  assert.equal(takeWindowsInstallFailure(root), null);
  assert.equal(takeWindowsInstallFailure(join(root, 'absent')), null);
  const dir = join(root, '0.1.9');
  mkdirSync(dir);
  const file = join(dir, WINDOWS_RESULT_FILE);

  writeFileSync(file, `${NSIS_SERVICE_STILL_RUNNING}\r\n`);
  const failure = takeWindowsInstallFailure(root);
  assert.deepEqual(failure, { version: '0.1.9', outcome: '5', reason: windowsInstallFailureReason('5') });
  assert.match(failure!.reason, /still running in the background.*nothing was installed.*permission prompt.*restart the computer/);
  assert.equal(existsSync(file), false, 'said once');
  assert.equal(takeWindowsInstallFailure(root), null);

  // The installer that could not run its check stopped too, and says something else to do.
  writeFileSync(file, String(NSIS_SERVICE_PAUSE_FAILED));
  const unchecked = takeWindowsInstallFailure(root);
  assert.deepEqual(unchecked, { version: '0.1.9', outcome: '6', reason: windowsInstallFailureReason('6') });
  assert.match(unchecked!.reason, /could not check that Timon was stopped.*nothing was installed.*restart the computer/);
  assert.notEqual(unchecked!.reason, windowsInstallFailureReason(String(NSIS_SERVICE_STILL_RUNNING)));

  writeFileSync(file, WINDOWS_NOT_STARTED);
  assert.match(takeWindowsInstallFailure(root)!.reason, /could not be started/);
  writeFileSync(file, '2');
  assert.match(takeWindowsInstallFailure(root)!.reason, /ended with code 2/);
  // Only an exit code or the watcher's own word is ever shown: the file sits in a folder the user can write.
  writeFileSync(file, 'Run this: <script>');
  assert.equal(takeWindowsInstallFailure(root), null);
  assert.equal(existsSync(file), false);
});
