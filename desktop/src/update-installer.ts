import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, win32 } from 'node:path';
import { THEME } from './data-update.js';
import { INSTALL_PROGRESS_FILE, INSTALL_PROGRESS_LINE, UPDATE_STEPS } from './update-steps.js';

/**
 * The silent installation of a verified update, from inside the app
 * (docs/AUTO-UPDATE.md §10, volet F), without any certificate:
 *
 *  - Windows: the shell, still open, asks Windows for the administrator
 *    permission (UAC) on behalf of its own window; once granted, an elevated
 *    watcher runs the NSIS installer with `/S --updated`, the shell quits,
 *    and Explorer reopens Timon with the desktop session's privileges.
 *    Every OS command of this file lives here.
 *  - macOS: `installer -pkg … -target /` behind the system's administrator
 *    prompt (`osascript … with administrator privileges`).
 *  - Linux `.deb`: `pkexec`, then `apt-get` (or `dpkg` without apt).
 *
 * The bytes were verified by the shell; they are verified once more by the
 * process that installs them, at the last moment and out of the user's reach:
 * root copies the file into a folder it alone can write, hashes the copy and
 * installs that copy (macOS, Linux); on Windows the watcher holds the file
 * open with read-only sharing, hashes it and starts it while nothing can
 * replace it. A file swapped after the shell's check is therefore never run
 * with the rights the person granted for an update.
 *
 * Nothing from the network is ever interpreted by a shell: every program text
 * below is a constant, and the file, its sha256 and the prompt reach it as
 * arguments (`$1`, `item 1 of argv`), environment variables, or (for the
 * elevated Windows watcher, whose environment Windows rebuilds) base64
 * literals that no character of a name can break out of.
 *
 * Anything that does not end in an installation answers `cancelled` (the
 * person dismissed the prompt: nothing to report) or `unavailable` / `failed`
 * (with a reason for the log): the caller then falls back to the assisted
 * flow, which opens the installer for the person.
 */

export type SilentFormat = 'nsis' | 'pkg' | 'deb';

export type SilentOutcome =
  /** macOS, Linux: the new version is installed; the shell restarts into it. */
  | { status: 'installed' }
  /** Windows: the watcher took over the installation and relaunch, so the shell can quit. */
  | { status: 'handed_over' }
  /** The person dismissed the system's password prompt: the verified file stays ready. */
  | { status: 'cancelled' }
  /** No tool to install silently on this machine (no pkexec, no PowerShell). */
  | { status: 'unavailable'; reason: string }
  | { status: 'failed'; reason: string };

export type Command = { file: string; args: string[]; env?: NodeJS.ProcessEnv; cwd?: string };

export type CommandResult = { code: number | null; stderr: string };

export type InstallerSystem = {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** The running shell's executable: reopened through Explorer after a Windows update attempt. */
  appExe: string;
  /** An executable file at this path. */
  executable: (path: string) => boolean;
  /** Runs to completion; never rejects for a non-zero exit, only when the program cannot start. */
  run: (command: Command) => Promise<CommandResult>;
  /** Writes a file the shell's own account owns (the Windows watcher's script, beside the installer). */
  writeFile: (path: string, bytes: Buffer) => void;
  /**
   * Windows: the handle of the window the person clicked "Update" in, as a
   * decimal string, or null. The UAC prompt is owned by it, so Windows shows
   * it in front instead of flashing it in the taskbar.
   */
  ownerWindow?: () => string | null;
};

export type SilentInput = {
  format: SilentFormat;
  /** The verified file, in Timon's data folder. */
  path: string;
  sha256: string;
  /** The line the macOS administrator prompt shows, in the person's language. */
  prompt: string;
  /** Windows: the words and colours of the progress window shown while the silent installer runs. */
  progress?: WindowsProgressView;
};

const SHA256 = /^[a-f0-9]{64}$/;

/**
 * The flags the downloaded NSIS installer runs with. `/S` and `--updated` are
 * electron-builder's (`NsisTarget.js` turns `updated` into `isUpdated`): pages
 * skipped, the previous install mode and folder reused (`initMultiUser` reads
 * them from the registry, a per-machine install elevates by itself).
 * `--timon-app-update` is ours (`installer.nsh`): it lets the installer pause
 * the Timon service under `/S`, which it never does for an unattended install.
 *
 * Omitting `--force-run` leaves the relaunch to Explorer. NSIS's `StartApp`
 * has launched Timon elevated after an in-app update, which blocks input
 * from ordinary desktop apps.
 */
export const NSIS_SILENT_ARGS = ['/S', '--updated', '--timon-app-update'] as const;

/** Exit status of the root scripts below when the copy does not hash to the signed sha256. */
export const CHECKSUM_EXIT = 65;

/**
 * Exit status of the NSIS installer when something of Timon still ran after
 * its service pause (`TIMON_SERVICE_STILL_RUNNING` in `installer.nsh`): it
 * replaced nothing, since a daemon left alive keeps the port and the new
 * version cannot start. `packaging.test.ts` holds the two together.
 */
export const NSIS_SERVICE_STILL_RUNNING = 5;

/**
 * Exit status of the NSIS installer when its service pause did not run to its
 * verdict (`TIMON_SERVICE_PAUSE_FAILED` in `installer.nsh`): Windows would not
 * start PowerShell, or the script ended on an error. Nothing checked that the
 * daemon was gone, so the installer replaced nothing either.
 */
export const NSIS_SERVICE_PAUSE_FAILED = 6;

/**
 * Exit status of the NSIS installer when, right before it moves the previous
 * files away, something still ran from the installation folder or one of its
 * files stayed open (`TIMON_FILES_IN_USE` in `installer.nsh`, `$filesInUse` in
 * `timon-service-pause.ps1`). It stops there: copying over an open file is how
 * an update left a Timon.exe beside another version's resources.pak.
 */
export const NSIS_FILES_IN_USE = 7;

/** Written by the Windows watcher beside the installer when it did not end with 0; the next launch reads it. */
export const WINDOWS_RESULT_FILE = 'install-result.txt';
/** What the watcher writes when the installer never ran: its bytes changed, or Windows would not start it. */
export const WINDOWS_NOT_STARTED = 'not-started';

/**
 * Windows watcher, run ELEVATED by PowerShell (`windowsWatcherScript` puts the
 * installer, its sha256, Timon's executable, the verdict and progress files and
 * the progress window's words and colours in front of it, as base64 literals
 * or checked hex colours: Windows rebuilds the environment of an elevated
 * process, so nothing travels there). The file is held with read-only sharing
 * from its hash until the installer has exited, so nothing can rewrite or
 * rename it in between. Running elevated, the installer's own service pause
 * asks for nothing more.
 *
 * As soon as the installer exits, Explorer reopens the installed Timon,
 * including the previous version after an installer failure, without waiting
 * for the service's task to run again: the desktop session's Explorer handles
 * the request with its own privileges, and the new shell waits on the
 * service's daemon while the pause's resume starts it.
 *
 * A silent installer says nothing on screen, and the shell has quit by then:
 * from its start to the new Timon's first window (about a minute on a Windows
 * 11 machine with Defender) the watcher shows a window of its own, with the
 * Timon logo and every step of the update (`UPDATE_STEPS`), done, running or
 * to come, and the extraction's real percentage. Without it the person saw
 * nothing for minutes and took the update for a failure. The installer tells
 * its steps through `install-progress.txt` (`update-steps.ts`): the watcher
 * creates that file beside the installer while it holds the installer open
 * (so the folder cannot be swapped for another), never over an existing name,
 * holds it open without delete sharing so that the path keeps naming it, and
 * only believes the lines of the closed list. The window is WPF built from
 * constants: no compiler runs (Add-Type with C# compiles in the person's own
 * temporary folder, which an elevated process must not load from). A machine
 * where WPF cannot load waits as before, without it.
 *
 * The watcher also writes how the installer ended to `$result` unless it
 * ended with 0, and the Timon that starts next reports it (`takeWindowsInstallFailure`).
 * Without that, an update the installer refused (the previous service could
 * not be stopped) only looked like an app that closed and opened again on the
 * same version.
 */
const WATCHER_XAML = '<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" WindowStyle="None" AllowsTransparency="True" Background="Transparent" ResizeMode="NoResize" SizeToContent="Height" Width="480" Topmost="True" WindowStartupLocation="CenterScreen" UseLayoutRounding="True">'
  + '<Border Name="frame" Margin="20" CornerRadius="16" Padding="24"><Border.Effect><DropShadowEffect BlurRadius="24" ShadowDepth="3" Opacity="0.3"/></Border.Effect><StackPanel>'
  + '<DockPanel><Image Name="logo" Width="44" Height="44" Margin="0,0,14,0" VerticalAlignment="Top"/><StackPanel VerticalAlignment="Center">'
  + '<TextBlock Name="title" FontSize="16" FontWeight="SemiBold" TextWrapping="Wrap"/><TextBlock Name="detail" FontSize="12.5" Margin="0,3,0,0" TextWrapping="Wrap"/></StackPanel></DockPanel>'
  + '<Border Name="card" CornerRadius="12" Padding="16,10" Margin="0,20,0,0"><StackPanel Name="rows"/></Border>'
  + '<Canvas Name="lane" Height="6" Margin="0,20,0,0" ClipToBounds="True"><Border Name="fill" Height="6" CornerRadius="3"/></Canvas>'
  + '</StackPanel></Border></Window>';

/** The width of the bar, in WPF units: the window's 480 less its margins and padding. */
const WATCHER_LANE = 392;

export const WINDOWS_WATCHER = [
  "$ErrorActionPreference = 'Stop'",
  `$outcome = '${WINDOWS_NOT_STARTED}'`,
  // An earlier attempt's verdict must not be read as this one's.
  'if ($result) { try { [IO.File]::Delete($result) } catch { } }',
  // The step on screen (index in $labels), the extraction's percentage, the step a failed installer stopped at.
  '$step = 0; $percent = -1; $failed = -1; $ui = $null; $feed = $null; $seen = 0; $tail = \'\'; $painted = \'\'; $sliding = $false; $closing = $false',
  // The window, shown before the hash so it follows the UAC prompt at once. Any failure leaves `$ui` empty.
  'try {',
  ' Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase',
  ' $c = @{}; foreach ($k in @($palette.Keys)) { $c[$k] = [Windows.Media.BrushConverter]::new().ConvertFromString($palette[$k]) }',
  ` $w = [Windows.Markup.XamlReader]::Parse('${WATCHER_XAML}')`,
  " $frame = $w.FindName('frame'); $rows = $w.FindName('rows'); $lane = $w.FindName('lane'); $fill = $w.FindName('fill'); $img = $w.FindName('logo')",
  " $w.Title = $title; $w.FontFamily = [Windows.SystemFonts]::MessageFontFamily; $w.FontSize = 13; $w.Foreground = $c.foreground",
  " $w.FindName('title').Text = $title; $w.FindName('detail').Text = $detail; $w.FindName('detail').Foreground = $c.muted",
  " $frame.Background = $c.background; $w.FindName('card').Background = $c.chip; $lane.Background = $c.border; $fill.Background = $c.primary",
  ` $lane.Clip = [Windows.Media.RectangleGeometry]::new([Windows.Rect]::new(0, 0, ${WATCHER_LANE}, 6), 3, 3)`,
  // Read whole into memory: a file kept open would hold the folder the installer moves away.
  " try { $bmp = [Windows.Media.Imaging.BitmapImage]::new(); $bmp.BeginInit(); $bmp.CacheOption = 'OnLoad'; $bmp.DecodePixelWidth = 128; $bmp.StreamSource = [IO.MemoryStream]::new([IO.File]::ReadAllBytes($logo)); $bmp.EndInit(); $bmp.Freeze(); $img.Source = $bmp; $w.Icon = $bmp } catch { }",
  ' $spin = [Windows.Media.Animation.DoubleAnimation]::new(0, 360, [Windows.Duration]::new([TimeSpan]::FromSeconds(1)))',
  ' $spin.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever',
  ` $slide = [Windows.Media.Animation.DoubleAnimation]::new(-96, ${WATCHER_LANE}, [Windows.Duration]::new([TimeSpan]::FromSeconds(1.6)))`,
  ' $slide.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever',
  // One row per step: a mark (ring, turning arc, tick) and its words.
  ' $marks = foreach ($label in $labels) {',
  "  $row = [Windows.Controls.DockPanel]::new(); $row.Margin = '0,5'",
  "  $box = [Windows.Controls.Grid]::new(); $box.Width = 16; $box.Height = 16; $box.Margin = '0,0,12,0'",
  '  $ring = [Windows.Shapes.Ellipse]::new(); $ring.StrokeThickness = 1.5',
  "  $arc = [Windows.Shapes.Ellipse]::new(); $arc.Stroke = $c.primary; $arc.StrokeThickness = 2; $arc.StrokeDashArray = '5 20'; $arc.RenderTransformOrigin = '0.5,0.5'",
  '  $arc.RenderTransform = [Windows.Media.RotateTransform]::new(); $arc.RenderTransform.BeginAnimation([Windows.Media.RotateTransform]::AngleProperty, $spin)',
  "  $tick = [Windows.Shapes.Path]::new(); $tick.Data = [Windows.Media.Geometry]::Parse('M4.6,8.3 L7,10.6 L11.4,5.6'); $tick.Stroke = $c.primaryForeground; $tick.StrokeThickness = 1.8; $tick.StrokeStartLineCap = 'Round'; $tick.StrokeEndLineCap = 'Round'",
  "  $text = [Windows.Controls.TextBlock]::new(); $text.TextTrimming = 'CharacterEllipsis'; $text.VerticalAlignment = 'Center'",
  '  foreach ($x in $ring, $arc, $tick) { [void]$box.Children.Add($x) }',
  '  [void]$row.Children.Add($box); [void]$row.Children.Add($text); [void]$rows.Children.Add($row)',
  '  ,@($ring, $arc, $tick, $text)',
  ' }',
  // Nothing to close: closing it would only hide the one sign that the update goes on. It can be moved.
  ' $w.Add_Closing({ param($s, $e) if (-not $closing) { $e.Cancel = $true } })',
  ' $w.Add_MouseLeftButtonDown({ try { $w.DragMove() } catch { } })',
  ' $ui = $w',
  // This process was started hidden (SW_HIDE): Windows may apply that to the first window it shows, never to the second.
  ' $w.Show(); $w.Hide(); $w.Show()',
  '} catch { $ui = $null }',
  // Paints the steps: 0 done, 1 running, 2 to come, 3 where a failed installer stopped. The bar fills during the extraction, slides otherwise.
  'function Show-Steps {',
  ' if (-not $ui) { return }',
  ' $key = "$step $percent $failed"; if ($key -eq $script:painted) { return }; $script:painted = $key',
  ' try {',
  '  for ($i = 0; $i -lt $marks.Count; $i++) {',
  '   $ring, $arc, $tick, $text = $marks[$i]',
  '   $state = if ($i -eq $failed) { 3 } elseif ($i -eq $step) { 1 } elseif ($i -lt $step -and ($failed -lt 0 -or $i -lt $failed)) { 0 } else { 2 }',
  '   $ring.Stroke = if ($state -eq 0) { $c.primary } elseif ($state -eq 3) { $c.muted } else { $c.border }',
  '   $ring.Fill = if ($state -eq 0) { $c.primary } elseif ($state -eq 3) { $c.muted } else { $null }',
  "   $arc.Visibility = if ($state -eq 1) { 'Visible' } else { 'Hidden' }",
  "   $tick.Visibility = if ($state -eq 0) { 'Visible' } else { 'Hidden' }",
  '   $text.Foreground = if ($state -le 1) { $c.foreground } else { $c.muted }',
  "   $text.FontWeight = if ($state -eq 1) { 'SemiBold' } else { 'Normal' }",
  '   $text.Text = $labels[$i]',
  "   if ($i -eq 4 -and $state -eq 1 -and $percent -ge 0) { $text.Text += '  ' + $percentText.Replace('#', [string]$percent) }",
  '  }',
  '  if ($step -eq 4 -and $percent -ge 0) {',
  '   if ($sliding) { $fill.BeginAnimation([Windows.Controls.Canvas]::LeftProperty, $null); $script:sliding = $false }',
  `   [Windows.Controls.Canvas]::SetLeft($fill, 0); $fill.Width = [Math]::Max(6, ${WATCHER_LANE} * $percent / 100)`,
  '  } elseif (-not $sliding) {',
  '   $fill.Width = 96; $fill.BeginAnimation([Windows.Controls.Canvas]::LeftProperty, $slide); $script:sliding = $true',
  '  }',
  ' } catch { }',
  '}',
  // Waits while the window keeps answering: its marks turn, Windows does not call it frozen.
  'function Pump([int]$ms) {',
  ' if (-not $ui) { Start-Sleep -Milliseconds $ms; return }',
  ' try {',
  '  $df = [Windows.Threading.DispatcherFrame]::new(); $dt = [Windows.Threading.DispatcherTimer]::new()',
  '  $dt.Interval = [TimeSpan]::FromMilliseconds($ms); $dt.Add_Tick({ $dt.Stop(); $df.Continue = $false }.GetNewClosure()); $dt.Start()',
  '  [Windows.Threading.Dispatcher]::PushFrame($df)',
  ' } catch { Start-Sleep -Milliseconds $ms }',
  '}',
  // The installer's new lines: only a step of the closed list, steps only move forward, `done` stays on `place`.
  'function Read-Feed {',
  ' if (-not $feed) { return }',
  ' try {',
  '  $len = $feed.Length; if ($len -le $script:seen) { return }',
  '  $from = [Math]::Max($script:seen, $len - 4096); $buf = [byte[]]::new($len - $from)',
  '  $feed.Position = $from; $n = $feed.Read($buf, 0, $buf.Length); $script:seen = $from + $n',
  "  $lines = ($script:tail + [Text.Encoding]::ASCII.GetString($buf, 0, $n)) -split \"`n\"",
  '  $last = $lines[$lines.Count - 1]; $script:tail = $last.Substring(0, [Math]::Min(64, $last.Length))',
  '  for ($j = 0; $j -lt $lines.Count - 1; $j++) {',
  `   if ($lines[$j].Trim() -cmatch '${INSTALL_PROGRESS_LINE.source}') {`,
  "    $i = [Math]::Min(5, 1 + [array]::IndexOf(@('pause', 'close', 'aside', 'extract', 'place', 'done'), $Matches[1]))",
  '    if ($i -gt $script:step) { $script:step = $i; $script:percent = -1 }',
  '    if ($i -eq $script:step -and $Matches[2]) { $script:percent = [int]$Matches[2] }',
  '   }',
  '  }',
  ' } catch { }',
  '}',
  'Show-Steps',
  '$hold = $null',
  'try {',
  '  $hold = [IO.File]::Open($installer, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)',
  '  $digest = [Security.Cryptography.SHA256]::Create().ComputeHash($hold)',
  "  $actual = -join ($digest | ForEach-Object { $_.ToString('x2') })",
  "  if ($actual -ne $sha) { throw 'checksum' }",
  // Never over an existing name (a link left there), and always held without delete sharing: the path keeps naming this file.
  // Kept open for reading only: NSIS shares the files it writes with readers, never with another writer.
  "  try { [IO.File]::Delete($progress); $made = [IO.FileStream]::new($progress, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::ReadWrite); try { $feed = [IO.FileStream]::new($progress, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite) } finally { $made.Dispose() } } catch { $feed = $null }",
  '  $step = 1; Show-Steps',
  '  $info = New-Object System.Diagnostics.ProcessStartInfo',
  '  $info.FileName = $installer',
  `  $info.Arguments = '${NSIS_SILENT_ARGS.join(' ')}'`,
  '  $info.UseShellExecute = $true',
  '  $info.WorkingDirectory = [IO.Path]::GetDirectoryName($installer)',
  '  $process = [Diagnostics.Process]::Start($info)',
  '  while (-not $process.WaitForExit(0)) { Read-Feed; Show-Steps; Pump 100 }',
  '  $process.WaitForExit()',
  '  $outcome = [string]$process.ExitCode',
  '} catch {',
  '} finally {',
  '  if ($hold) { $hold.Dispose() }',
  '}',
  "if ($result -and $outcome -ne '0') { try { [IO.File]::WriteAllText($result, $outcome) } catch { } }",
  'Read-Feed',
  // Started as soon as the installer exits, before the service is back: a shell
  // that finds the boot task still Disabled waits on the service's daemon and
  // never starts its own (`startDesktopService` answers `started` for a task
  // that ran before, `windowsStartBranch` keeps the service branch).
  // The service's relay can run as Timon.exe in this session without a window.
  // If a desktop instance already opened, its single-instance lock handles the launch.
  'if ([IO.File]::Exists($app)) {',
  // The existing desktop Explorer handles the request with the session's privileges.
  '  $again = New-Object System.Diagnostics.ProcessStartInfo',
  "  $again.FileName = [IO.Path]::Combine($env:SystemRoot, 'explorer.exe')",
  `  $again.Arguments = '"' + $app + '"'`,
  '  $again.UseShellExecute = $false',
  '  [Diagnostics.Process]::Start($again) | Out-Null',
  '}',
  // Only for the window's steps: the service's task comes back (the pause's resume starts it once the installer has exited), half a minute at most.
  "if ($outcome -ne '0') { $failed = $step } elseif ($ui) {",
  '  $step = 6; Show-Steps',
  '  $until = [DateTime]::UtcNow.AddSeconds(30)',
  '  while ([DateTime]::UtcNow -lt $until) {',
  "    $state = try { [string](Get-ScheduledTask -TaskName 'TimonOrchestrator' -TaskPath '\\' -ErrorAction Stop).State } catch { 'none' }",
  "    if ($state -eq 'Running' -or $state -eq 'none') { break }",
  '    Pump 500',
  '  }',
  '}',
  '$step = 7; Show-Steps',
  // Kept until a Timon window of this session is up, a minute at most (23 s after the installer on the test machine).
  'if ($ui) {',
  '  $name = [IO.Path]::GetFileNameWithoutExtension($app)',
  '  $session = (Get-Process -Id $PID).SessionId',
  '  $until = [DateTime]::UtcNow.AddSeconds(60)',
  '  while ([DateTime]::UtcNow -lt $until) {',
  '    $shown = @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session -and $_.MainWindowHandle -ne [IntPtr]::Zero })',
  '    if ($shown.Count -gt 0) { break }',
  '    Pump 500',
  '  }',
  '  $closing = $true',
  '  try { $ui.Close() } catch { }',
  '}',
  // Released last: the new Timon reads which steps were done from it (`takeInstalledUpdate`), and removes it.
  'if ($feed) { $feed.Dispose() }',
].join('\n');

/** A string as a PowerShell expression that no character of it can break out of. */
function powershellLiteral(value: string): string {
  return `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(value, 'utf8').toString('base64')}'))`;
}

export type WindowsProgressPalette = { [K in keyof typeof THEME]: string };

/**
 * What the Windows progress window shows, in the person's language and the
 * shell's colours: its title, its line, one label per step of `UPDATE_STEPS`,
 * and the extraction's percentage with `#` where the number goes.
 */
export type WindowsProgressView = { title: string; detail: string; steps: string[]; percent: string; palette: WindowsProgressPalette };

/** Only when the shell gives no translation (an older caller, a test). */
export const WINDOWS_PROGRESS_FALLBACK: WindowsProgressView = {
  title: 'Updating Timon',
  detail: 'Timon is installing its update. This takes a few minutes: Timon is closed meanwhile and reopens by itself.',
  steps: [
    'Checking the downloaded file', 'Pausing the Timon service', 'Closing Timon', 'Setting the previous version aside',
    'Unpacking the files', 'Moving the files into place', 'Restarting the Timon service', 'Starting Timon',
  ],
  percent: '#%',
  palette: { ...THEME },
};

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;

/** The view as given when every part of it holds, the English one in the shell's dark colours otherwise. */
function checkedView(view: WindowsProgressView | undefined): WindowsProgressView {
  if (!view) return WINDOWS_PROGRESS_FALLBACK;
  const steps = view.steps.length === UPDATE_STEPS.length && view.steps.every((step) => typeof step === 'string' && step.length > 0)
    ? view.steps : WINDOWS_PROGRESS_FALLBACK.steps;
  const keys = Object.keys(THEME) as (keyof typeof THEME)[];
  const palette = keys.every((key) => HEX_COLOUR.test(view.palette?.[key] ?? '')) ? view.palette : WINDOWS_PROGRESS_FALLBACK.palette;
  return { title: view.title, detail: view.detail, steps, percent: view.percent.includes('#') ? view.percent : '#%', palette };
}

/** Where the installed Timon's logo is: read once, before the installer moves the previous version away. */
export function windowsLogoFile(appExe: string): string {
  return win32.join(win32.dirname(appExe), 'resources', 'app', 'public', 'icon-512.png');
}

/** Where the installer tells its steps: beside it, in its update folder. */
export function windowsProgressFile(installer: string): string {
  return win32.join(win32.dirname(installer), INSTALL_PROGRESS_FILE);
}

/** The elevated watcher with its values in front. */
export function windowsWatcherScript(input: {
  installer: string; sha256: string; app: string; result: string; progress?: WindowsProgressView;
}): string {
  if (!SHA256.test(input.sha256)) throw new Error('Unexpected checksum.');
  const view = checkedView(input.progress);
  const keys = Object.keys(THEME) as (keyof typeof THEME)[];
  return [
    `$installer = ${powershellLiteral(input.installer)}`,
    `$sha = '${input.sha256}'`,
    `$app = ${powershellLiteral(input.app)}`,
    `$result = ${powershellLiteral(input.result)}`,
    `$progress = ${powershellLiteral(windowsProgressFile(input.installer))}`,
    `$logo = ${powershellLiteral(windowsLogoFile(input.app))}`,
    `$title = ${powershellLiteral(view.title)}`,
    `$detail = ${powershellLiteral(view.detail)}`,
    `$percentText = ${powershellLiteral(view.percent)}`,
    `$labels = @(${view.steps.map(powershellLiteral).join(', ')})`,
    // Checked against HEX_COLOUR above: nothing but `#` and hex digits.
    `$palette = @{ ${keys.map((key) => `${key} = '${view.palette[key]}'`).join('; ')} }`,
    WINDOWS_WATCHER,
  ].join('\n');
}

/** The watcher's script, written by the shell beside the installer and run by the elevated bootstrap. */
export const WINDOWS_WATCHER_FILE = 'update-watcher.ps1';

/** Above this, the file is not the watcher the shell wrote. */
const WATCHER_MAX_BYTES = 1024 * 1024;

/**
 * What the elevated PowerShell is given on its command line: the watcher, its
 * window and its words no longer fit there (a Windows command line stops at
 * 32 767 characters, and an encoded script takes 2.7 per character). The shell
 * writes the watcher beside the installer; this reads its bytes once, through
 * a handle that shares nothing but reading, checks their sha256 against the one
 * the shell put here before asking for the permission, and runs those very
 * bytes. A file changed after the shell wrote it is never run: nothing is
 * installed, and the next launch says the installer never started.
 */
export const WINDOWS_BOOTSTRAP = [
  "$ErrorActionPreference = 'Stop'",
  'try {',
  '  $file = [IO.File]::Open($watcher, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)',
  '  try {',
  `    if ($file.Length -gt ${WATCHER_MAX_BYTES}) { throw 'size' }`,
  '    $bytes = [byte[]]::new($file.Length); $read = 0',
  "    while ($read -lt $bytes.Length) { $n = $file.Read($bytes, $read, $bytes.Length - $read); if ($n -le 0) { throw 'short' }; $read += $n }",
  '  } finally { $file.Dispose() }',
  "  $actual = -join ([Security.Cryptography.SHA256]::Create().ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })",
  "  if ($actual -ne $watcherSha) { throw 'checksum' }",
  '} catch {',
  `  try { [IO.File]::WriteAllText($result, '${WINDOWS_NOT_STARTED}') } catch { }`,
  '  exit 1',
  '}',
  // Dot-sourced: the watcher's functions and handlers share its variables, as when it was the command itself.
  '. ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($bytes)))',
].join('\n');

/** The bootstrap with its values in front. */
export function windowsBootstrapScript(input: { watcher: string; sha256: string; result: string }): string {
  if (!SHA256.test(input.sha256)) throw new Error('Unexpected checksum.');
  return [
    `$watcher = ${powershellLiteral(input.watcher)}`,
    `$watcherSha = '${input.sha256}'`,
    `$result = ${powershellLiteral(input.result)}`,
    WINDOWS_BOOTSTRAP,
  ].join('\n');
}

/** Where the shell writes the watcher: in the update's folder, which the next download prunes. */
export function windowsWatcherFile(installer: string): string {
  return win32.join(win32.dirname(installer), WINDOWS_WATCHER_FILE);
}

/** The launcher, and the watcher the shell writes before running it. */
export type WindowsCommand = Command & { watcher: { file: string; bytes: Buffer } };

/** Exit status of `WINDOWS_LAUNCHER` when the account cannot approve a UAC prompt (not an administrator). */
export const WINDOWS_LAUNCH_STANDARD_ACCOUNT = 3;
/** Exit status of `WINDOWS_LAUNCHER` when the person said no to the UAC prompt (ERROR_CANCELLED). */
export const WINDOWS_LAUNCH_CANCELLED = 4;

/**
 * Run by the shell, which waits for it while its window is still open: the
 * UAC prompt is asked for here, owned by the window the person clicked in, so
 * Windows shows it in front. Until 0.1.10 the prompt came from the installer,
 * after the shell had quit, from processes without any window: Windows only
 * flashed it in the taskbar, nobody saw it, the installer waited forever and
 * Timon never came back.
 *
 * A standard account would have to type another account's password, and the
 * installer would then run as that other person and update their copy of
 * Timon: such an account gets the visible installer instead (exit 3).
 */
export const WINDOWS_LAUNCHER = [
  "$ErrorActionPreference = 'Stop'",
  // Administrators (S-1-5-32-544): a filtered administrator token lists it as deny-only, a standard account not at all.
  "$whoami = [IO.Path]::Combine($env:SystemRoot, 'System32', 'whoami.exe')",
  `if (-not (& $whoami /groups /fo csv | Select-String -SimpleMatch 'S-1-5-32-544')) { exit ${WINDOWS_LAUNCH_STANDARD_ACCOUNT} }`,
  'try {',
  '  $info = New-Object System.Diagnostics.ProcessStartInfo',
  '  $info.FileName = $env:TIMON_UPDATE_POWERSHELL',
  '  $info.Arguments = $env:TIMON_UPDATE_ELEVATED',
  "  $info.Verb = 'runas'",
  '  $info.UseShellExecute = $true',
  "  $info.WindowStyle = 'Hidden'",
  '  $info.WorkingDirectory = $env:TIMON_UPDATE_DIR',
  // .NET Framework hands the owner window to ShellExecuteEx only when ErrorDialog is set.
  '  if ($env:TIMON_UPDATE_OWNER) { $info.ErrorDialog = $true; $info.ErrorDialogParentHandle = [IntPtr][Int64]$env:TIMON_UPDATE_OWNER }',
  '  [Diagnostics.Process]::Start($info) | Out-Null',
  '  exit 0',
  '} catch {',
  '  $e = $_.Exception',
  `  while ($e) { if ($e.NativeErrorCode -eq 1223) { exit ${WINDOWS_LAUNCH_CANCELLED} }; $e = $e.InnerException }`,
  '  [Console]::Error.WriteLine($_.Exception.Message)',
  '  exit 1',
  '}',
].join('\n');

/**
 * Root's part on macOS and Linux, run by `/bin/sh -c` from this constant:
 * `$1` is the verified file, `$2` its sha256, `$3` what installs it
 * (`pkg`, `apt` or `dpkg`). `mktemp -d` gives a folder only root can write.
 */
export const ROOT_INSTALL_SCRIPT = [
  'set -eu',
  'PATH=/usr/sbin:/usr/bin:/sbin:/bin',
  'export PATH',
  'dir=$(mktemp -d)',
  'trap \'rm -rf "$dir"\' EXIT',
  'copy="$dir/update"',
  'cp "$1" "$copy"',
  'if command -v sha256sum >/dev/null 2>&1; then sum=$(sha256sum "$copy"); else sum=$(shasum -a 256 "$copy"); fi',
  `[ "\${sum%% *}" = "$2" ] || exit ${CHECKSUM_EXIT}`,
  'case "$3" in',
  '  pkg) mv "$copy" "$copy.pkg"; installer -pkg "$copy.pkg" -target / ;;',
  '  apt) mv "$copy" "$copy.deb"; DEBIAN_FRONTEND=noninteractive apt-get install -y "$copy.deb" ;;',
  '  dpkg) mv "$copy" "$copy.deb"; dpkg -i "$copy.deb" ;;',
  '  *) exit 64 ;;',
  'esac',
].join('\n');

/**
 * macOS: AppleScript from constant lines; the script, the file, its sha256 and
 * the prompt are the `argv` of `on run`, each quoted for the shell by
 * `quoted form of`.
 */
export const MAC_ADMIN_SCRIPT = [
  'on run argv',
  'do shell script "/bin/sh -c " & quoted form of (item 1 of argv) & " timon-update " & quoted form of (item 2 of argv) & " " & quoted form of (item 3 of argv) & " pkg" with prompt (item 4 of argv) with administrator privileges',
  'end run',
];

/** Where `pkexec` lives on the distributions Timon's `.deb` targets. */
const PKEXEC = ['/usr/bin/pkexec', '/bin/pkexec']; // portability: Linux-only branch, absolute system paths
const APT_GET = ['/usr/bin/apt-get', '/bin/apt-get']; // portability: Linux-only branch, absolute system paths
const OSASCRIPT = '/usr/bin/osascript'; // portability: macOS-only branch, the system's AppleScript runner
const SH = '/bin/sh'; // portability: the root script runs on macOS or Linux only

/** The PowerShell of the system, by absolute path: a folder earlier in PATH must not stand in for it. */
export function windowsPowershell(env: NodeJS.ProcessEnv): string {
  return win32.join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** Where the watcher leaves the verdict of this installer: in its own folder, which the next download prunes. */
export function windowsResultFile(installer: string): string {
  return win32.join(win32.dirname(installer), WINDOWS_RESULT_FILE);
}

export type WindowsInstallFailure = { version: string; outcome: string; reason: string };

/** What a silent Windows installer that did not end with 0 means, in words the person can act on. */
export function windowsInstallFailureReason(outcome: string): string {
  if (outcome === String(NSIS_SERVICE_STILL_RUNNING)) {
    return 'Timon was still running in the background and could not be stopped, so nothing was installed. '
      + 'Install the update again and accept the Windows permission prompt; if it fails again, restart the computer first.';
  }
  if (outcome === String(NSIS_SERVICE_PAUSE_FAILED)) {
    return 'The installer could not check that Timon was stopped in the background (Windows PowerShell did not run its check), so nothing was installed. '
      + 'Install the update again; if it fails again, restart the computer first, or run the Timon installer yourself to read its message.';
  }
  if (outcome === String(NSIS_FILES_IN_USE)) {
    return 'Some of Timon\'s files were still in use, so nothing was replaced. '
      + 'Install the update again; if it fails again, restart the computer first.';
  }
  if (outcome === WINDOWS_NOT_STARTED) return 'The installer could not be started. Nothing was installed.';
  return `The installer ended with code ${outcome}. Nothing may have been installed.`;
}

/**
 * The verdict a watcher left under `<home>/updates/<version>/`, read once: the
 * file is removed, so a failure is said at one launch and not at every one.
 * `null` when the last silent installation ended well, or never ran.
 */
export function takeWindowsInstallFailure(updatesRoot: string): WindowsInstallFailure | null {
  let versions: string[];
  try {
    versions = readdirSync(updatesRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return null;
  }
  let found: WindowsInstallFailure | null = null;
  for (const version of versions) {
    const file = join(updatesRoot, version, WINDOWS_RESULT_FILE);
    let outcome: string;
    try { outcome = readFileSync(file, 'utf8').trim(); } catch { continue; }
    rmSync(file, { force: true });
    // Only what the watcher writes: an exit code, or its "never ran" word.
    if (!/^-?\d{1,10}$/.test(outcome) && outcome !== WINDOWS_NOT_STARTED) continue;
    found = { version, outcome, reason: windowsInstallFailureReason(outcome) };
  }
  return found;
}

/** How PowerShell runs both Windows scripts: no profile, no prompt, no policy in the way (I6 of audit-packaged-os). */
const POWERSHELL_FLAGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden'] as const;

/** Encoded: a multi-line script survives the Windows command line intact. */
function encodedScript(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/** A window handle (`getNativeWindowHandle()`, little-endian) as the decimal string the launcher reads, or null. */
export function windowHandle(buffer: Buffer | null | undefined): string | null {
  if (!buffer) return null;
  let value: bigint;
  if (buffer.length >= 8) value = buffer.readBigUInt64LE(0);
  else if (buffer.length >= 4) value = BigInt(buffer.readUInt32LE(0));
  else return null;
  return value > 0n && value < 2n ** 63n ? value.toString() : null;
}

/**
 * Windows: the launcher the shell runs and waits for, which asks for the
 * administrator permission and starts the elevated watcher once granted.
 */
export function windowsCommand(input: {
  path: string; sha256: string; appExe: string; env: NodeJS.ProcessEnv; owner?: string | null; progress?: WindowsProgressView;
}): WindowsCommand {
  const powershell = windowsPowershell(input.env);
  const bytes = Buffer.from(windowsWatcherScript({
    installer: input.path, sha256: input.sha256, app: input.appExe, result: windowsResultFile(input.path), progress: input.progress,
  }), 'utf8');
  const watcher = { file: windowsWatcherFile(input.path), bytes };
  const bootstrap = windowsBootstrapScript({ watcher: watcher.file, sha256: createHash('sha256').update(bytes).digest('hex'), result: windowsResultFile(input.path) });
  const env: NodeJS.ProcessEnv = {
    ...input.env,
    TIMON_UPDATE_POWERSHELL: powershell,
    TIMON_UPDATE_ELEVATED: [...POWERSHELL_FLAGS, '-EncodedCommand', encodedScript(bootstrap)].join(' '),
    // Never the install folder: a process whose current folder is in it keeps the installer from replacing it.
    TIMON_UPDATE_DIR: win32.dirname(input.path),
  };
  delete env.TIMON_UPDATE_OWNER;
  if (input.owner && /^\d{1,19}$/.test(input.owner)) env.TIMON_UPDATE_OWNER = input.owner;
  // Nothing started from here is Node (I2 of audit-packaged-os).
  delete env.ELECTRON_RUN_AS_NODE;
  return {
    file: powershell,
    args: [...POWERSHELL_FLAGS, '-EncodedCommand', encodedScript(WINDOWS_LAUNCHER)],
    env,
    cwd: win32.dirname(input.path),
    watcher,
  };
}

/** The launcher's verdict: only a granted permission lets the shell quit. */
export function windowsOutcome(result: CommandResult): SilentOutcome {
  if (result.code === 0) return { status: 'handed_over' };
  if (result.code === WINDOWS_LAUNCH_CANCELLED) return { status: 'cancelled' };
  if (result.code === WINDOWS_LAUNCH_STANDARD_ACCOUNT) {
    return { status: 'unavailable', reason: 'This Windows account is not an administrator: the installer opens instead.' };
  }
  return { status: 'failed', reason: reasonOf(result.stderr, `the update launcher exited with ${String(result.code)}`) };
}

/** macOS: the administrator prompt, then root's copy, hash and `installer -pkg`. */
export function macCommand(input: { path: string; sha256: string; prompt: string }): Command {
  return {
    file: OSASCRIPT,
    args: [...MAC_ADMIN_SCRIPT.flatMap((line) => ['-e', line]), ROOT_INSTALL_SCRIPT, input.path, input.sha256, input.prompt],
    cwd: dirname(input.path),
  };
}

/** Linux: polkit's prompt, then root's copy, hash and `apt-get` (or `dpkg`). */
export function debCommand(input: { path: string; sha256: string; pkexec: string; apt: boolean }): Command {
  return {
    file: input.pkexec,
    args: [SH, '-c', ROOT_INSTALL_SCRIPT, 'timon-update', input.path, input.sha256, input.apt ? 'apt' : 'dpkg'],
    cwd: dirname(input.path),
  };
}

/** The last meaningful line of a failed command, short enough for a log. */
function reasonOf(stderr: string, fallback: string): string {
  const line = stderr.split(/\r?\n/).map((part) => part.trim()).filter(Boolean).pop();
  return (line ?? fallback).slice(0, 300);
}

/** osascript's verdict: `-128` is the person's Cancel on the administrator prompt. */
export function macOutcome(result: CommandResult): SilentOutcome {
  if (result.code === 0) return { status: 'installed' };
  if (/\(-128\)/.test(result.stderr)) return { status: 'cancelled' };
  if (new RegExp(`\\(${CHECKSUM_EXIT}\\)`).test(result.stderr)) return { status: 'failed', reason: 'The installer changed before it was installed.' };
  return { status: 'failed', reason: reasonOf(result.stderr, `osascript exited with ${String(result.code)}`) };
}

/**
 * pkexec's verdict (pkexec(1)): 126, the person dismissed the dialog; 127, no
 * authorization could be obtained (no polkit agent in this session, a
 * policy that refuses): the guided flow can still work.
 */
export function debOutcome(result: CommandResult): SilentOutcome {
  if (result.code === 0) return { status: 'installed' };
  if (result.code === 126) return { status: 'cancelled' };
  if (result.code === 127) return { status: 'unavailable', reason: reasonOf(result.stderr, 'pkexec could not obtain an authorization') };
  if (result.code === CHECKSUM_EXIT) return { status: 'failed', reason: 'The package changed before it was installed.' };
  return { status: 'failed', reason: reasonOf(result.stderr, `the package manager exited with ${String(result.code)}`) };
}

function firstExecutable(paths: readonly string[], executable: (path: string) => boolean): string | null {
  return paths.find((path) => executable(path)) ?? null;
}

/** Installs the verified file without the person leaving the app, or says why not. */
export async function silentInstall(input: SilentInput, system: InstallerSystem): Promise<SilentOutcome> {
  const { path, sha256, format } = input;
  if (!SHA256.test(sha256)) return { status: 'failed', reason: 'Unexpected checksum.' };
  if (path.includes('\0') || !(system.platform === 'win32' ? win32.isAbsolute(path) : isAbsolute(path))) {
    return { status: 'failed', reason: 'The installer path is not absolute.' };
  }
  try {
    if (format === 'nsis' && system.platform === 'win32') {
      const command = windowsCommand({
        path, sha256, appExe: system.appExe, env: system.env, owner: system.ownerWindow?.() ?? null, progress: input.progress,
      });
      if (!system.executable(command.file)) return { status: 'unavailable', reason: 'PowerShell is not available.' };
      const { watcher, ...launcher } = command;
      try {
        system.writeFile(watcher.file, watcher.bytes);
      } catch (error) {
        return { status: 'failed', reason: `The update watcher could not be written: ${(error as Error).message}` };
      }
      return windowsOutcome(await system.run(launcher));
    }
    if (format === 'pkg' && system.platform === 'darwin') {
      if (!system.executable(OSASCRIPT)) return { status: 'unavailable', reason: 'osascript is not available.' };
      return macOutcome(await system.run(macCommand({ path, sha256, prompt: input.prompt })));
    }
    if (format === 'deb' && system.platform === 'linux') {
      const pkexec = firstExecutable(PKEXEC, system.executable);
      if (!pkexec) return { status: 'unavailable', reason: 'pkexec is not installed.' };
      const apt = firstExecutable(APT_GET, system.executable) !== null;
      return debOutcome(await system.run(debCommand({ path, sha256, pkexec, apt })));
    }
  } catch (error) {
    // The program could not even start (ENOENT, EACCES): the assisted flow takes over.
    return { status: 'unavailable', reason: (error as Error).message };
  }
  return { status: 'unavailable', reason: `No silent installation for ${format} on ${system.platform}.` };
}

/** Bytes of stderr kept for the log: the tail, where the reason is. */
const STDERR_TAIL = 8 * 1024;

/** The real system: `child_process`, with nothing inherited but what each command names. */
export function nodeInstallerSystem(
  appExe: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  ownerWindow?: () => string | null,
): InstallerSystem {
  return {
    platform,
    env,
    appExe,
    ownerWindow,
    executable: (path) => {
      try {
        accessSync(path, platform === 'win32' ? constants.F_OK : constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    writeFile: (path, bytes) => { writeFileSync(path, bytes); },
    run: (command) => new Promise((resolveRun, rejectRun) => {
      const child = spawn(command.file, command.args, {
        cwd: command.cwd, env: command.env ?? env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
      });
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_TAIL); });
      child.once('error', rejectRun);
      child.once('close', (code) => { resolveRun({ code, stderr }); });
    }),
  };
}
