/**
 * The machine's process table, and what hangs under one process.
 *
 * Why it exists: the idle reaper has to tell a mission that is waiting for a
 * background job of its own (a test suite started with `run_in_background`)
 * from one that is really idle. The job is a child of the backend CLI, so the
 * question is "does anything run under this pid that was not there when the
 * CLI came up" — see `backgroundDescendants`.
 *
 * Reads pid, parent pid and executable name. A command line is read too
 * (`cmd`), but only to be matched against the language-server rule in
 * `backgroundDescendants`: it carries credentials, so it is never logged or
 * stored beyond the snapshot. Never throws; an unreadable table is an empty one, which
 * the reaper reads as "nothing in the background" (today's behaviour), never
 * as a reason to keep a mission alive.
 */
import { readdir, readFile } from 'node:fs/promises';
import type { Host } from './types.js';

export type ProcessEntry = { pid: number; ppid: number; name: string; cmd?: string };

type TableHost = Pick<Host, 'platform' | 'execAsync'>;

/** Linux: `/proc/<pid>/stat` is `pid (comm) state ppid …`; `comm` may hold
 *  spaces and parentheses, so the fields are read after its LAST `)`. */
export function parseProcStat(stat: string): ProcessEntry | null {
  const open = stat.indexOf('(');
  const close = stat.lastIndexOf(')');
  if (open < 0 || close < open) return null;
  const pid = Number(stat.slice(0, open).trim());
  const rest = stat.slice(close + 1).trim().split(/\s+/);
  const ppid = Number(rest[1]);
  if (!Number.isInteger(pid) || !Number.isInteger(ppid)) return null;
  return { pid, ppid, name: stat.slice(open + 1, close) };
}

/** `ps -A -o pid=,ppid=,comm=` (macOS and other Unix): `comm` can be a full
 *  path with spaces, so it is everything after the two numbers. */
export function parsePsOutput(stdout: string): ProcessEntry[] {
  const out: ProcessEntry[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), name: baseName(m[3]!) });
  }
  return out;
}

/** Windows, from `ConvertTo-Csv` of `Win32_Process` (ProcessId, ParentProcessId,
 *  Name, optionally CommandLine; a quote inside a field is doubled). */
export function parseCimCsv(stdout: string): ProcessEntry[] {
  const out: ProcessEntry[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^"(\d+)","(\d+)","([^"]*)"(?:,"((?:[^"]|"")*)")?\s*$/.exec(line.trim());
    if (!m) continue;
    const entry: ProcessEntry = { pid: Number(m[1]), ppid: Number(m[2]), name: m[3]! };
    if (m[4]) entry.cmd = m[4].replace(/""/g, '"');
    out.push(entry);
  }
  return out;
}

/** `ps -A -o pid=,args=` (macOS and other Unix): the command line per pid. */
export function parsePsArgs(stdout: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) out.set(Number(m[1]), m[2]!);
  }
  return out;
}

/**
 * Windows, from `tasklist /FO CSV /NH`: `"Image Name","PID",...` per line.
 * Anything else (the localized "no task" notice) is skipped.
 */
export function parseTasklistCsv(stdout: string): Array<{ pid: number; name: string }> {
  const out: Array<{ pid: number; name: string }> = [];
  for (const line of stdout.split(/\r?\n/)) {
    const m = /^"([^"]*)","(\d+)"/.exec(line.trim());
    if (m) out.push({ pid: Number(m[2]), name: m[1]! });
  }
  return out;
}

/**
 * The executable name of one live process (`grepai.exe` on Windows, `grepai`
 * elsewhere), `''` when no process has that pid, null when that cannot be
 * told. Synchronous on purpose, for callers that answer a status without
 * awaiting: they must cache a positive answer, as even one `tasklist`
 * filtered by pid holds the event loop for about half a second. The pid
 * filter is the cheap one; a filter by image name walks every process and
 * costs several times more.
 */
export function processImage(host: Pick<Host, 'platform' | 'exec'>, pid: number): string | null {
  try {
    if (host.platform === 'win32') {
      const r = host.exec('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { timeout: 5_000, windowsHide: true });
      if (r.code !== 0) return null;
      return parseTasklistCsv(r.stdout).find((p) => p.pid === pid)?.name ?? '';
    }
    // `ps` exits 1 with nothing printed when the pid is gone.
    const r = host.exec('ps', ['-p', String(pid), '-o', 'comm='], { timeout: 5_000 });
    const comm = r.stdout.trim();
    if (comm) return baseName(comm);
    return r.code === 1 ? '' : null;
  } catch {
    return null;
  }
}

function baseName(path: string): string {
  // portability: splits a path printed by `ps`, which uses `/` only
  const slash = path.lastIndexOf('/');
  return slash >= 0 ? path.slice(slash + 1) : path;
}

async function readProcTable(): Promise<ProcessEntry[]> {
  // portability: Linux pseudo-fs, reached only behind the platform guard in readProcessTable
  const names = await readdir('/proc');
  const rows = await Promise.all(names.filter((n) => /^\d+$/.test(n)).map(async (n) => {
    try {
      // portability: Linux pseudo-fs, see above
      const entry = parseProcStat(await readFile(`/proc/${n}/stat`, 'utf8'));
      if (!entry) return null;
      try {
        // portability: Linux pseudo-fs, see above
        const raw = await readFile(`/proc/${n}/cmdline`, 'utf8');
        if (raw) entry.cmd = raw.replace(/\0+$/, '').split('\0').map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ');
      } catch { /* no command line: the entry still counts by name */ }
      return entry;
    } catch { return null; } // exited between readdir and read
  }));
  return rows.filter((r): r is ProcessEntry => r !== null);
}

const WINDOWS_TABLE_SCRIPT =
  'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Csv -NoTypeInformation';

/** One snapshot of every process. Empty when the platform cannot say. */
export async function readProcessTable(host: TableHost): Promise<ProcessEntry[]> {
  try {
    if (host.platform === 'linux') return await readProcTable();
    if (host.platform === 'win32') {
      const r = await host.execAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_TABLE_SCRIPT], { timeout: 10_000 });
      return r.code === 0 ? parseCimCsv(r.stdout.replace(/^\uFEFF/, '')) : [];
    }
    const r = await host.execAsync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { timeout: 5_000 });
    if (r.code !== 0) return [];
    const table = parsePsOutput(r.stdout);
    try {
      // A second, best-effort call: without it the table is still usable by name.
      const a = await host.execAsync('ps', ['-A', '-o', 'pid=,args='], { timeout: 5_000 });
      if (a.code === 0) {
        const args = parsePsArgs(a.stdout);
        for (const e of table) { const c = args.get(e.pid); if (c) e.cmd = c; }
      }
    } catch { /* names only */ }
    return table;
  } catch {
    return [];
  }
}

/** Every live process below `rootPid` (the root itself excluded). */
export function descendantsOf(table: readonly ProcessEntry[], rootPid: number): ProcessEntry[] {
  const children = new Map<number, ProcessEntry[]>();
  for (const p of table) {
    const list = children.get(p.ppid);
    if (list) list.push(p); else children.set(p.ppid, [p]);
  }
  const out: ProcessEntry[] = [];
  const seen = new Set<number>([rootPid]);
  const stack = [rootPid];
  while (stack.length > 0) {
    for (const child of children.get(stack.pop()!) ?? []) {
      if (seen.has(child.pid)) continue; // a recycled pid must not loop the walk
      seen.add(child.pid);
      out.push(child);
      stack.push(child.pid);
    }
  }
  return out;
}

/**
 * The process the backend CLI really is. A launcher pid is not always it: on
 * Windows a shim the adapter cannot start directly runs through `cmd.exe`
 * (`kill-tree.ts`), so the pid we hold is `cmd.exe` and the CLI is its only child.
 */
export function cliProcessPid(table: readonly ProcessEntry[], spawnedPid: number, platform: NodeJS.Platform): number {
  if (platform !== 'win32') return spawnedPid;
  let pid = spawnedPid;
  for (let hops = 0; hops < 4; hops++) {
    const self = table.find((p) => p.pid === pid);
    if (!self || self.name.toLowerCase() !== 'cmd.exe') break;
    const kids = descendantsOf(table, pid).filter((p) => p.ppid === pid);
    if (kids.length !== 1) break;
    pid = kids[0]!.pid;
  }
  return pid;
}

/**
 * What a mission's CLI runs for the CLI's own sake, taken once its MCP servers
 * are up: the direct children at that moment. Everything under them is the
 * CLI's plumbing (`npm exec …`, Chrome launched later by a browser MCP).
 */
export function cliBaseline(table: readonly ProcessEntry[], cliPid: number): number[] {
  return table.filter((p) => p.ppid === cliPid).map((p) => p.pid);
}

/** Split a command line into words, honouring double and single quotes. */
function commandWords(cmd: string): string[] {
  const words: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m = re.exec(cmd); m; m = re.exec(cmd)) words.push(m[1] ?? m[2] ?? m[3]!);
  return words;
}

function wordBase(word: string): string {
  return word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1).toLowerCase(); // portability: splits a command-line word of any OS
}

// An executable or script that is a language server: `pyright-langserver`,
// `typescript-language-server`, `langserver.index.js`, plus the common ones
// whose name does not say so. Deliberately a closed shape, not "any --stdio".
const LANGUAGE_SERVER =
  /^(?:[\w.@-]*-(?:langserver|language-server)|langserver\.index|language_server|gopls|rust-analyzer|clangd|jdtls|solargraph|omnisharp|pylsp|ruby-lsp|terraform-ls)(?:\.(?:cmd|bat|exe|js|mjs|cjs))?$/;
const LAUNCHERS = new Set(['node', 'node.exe', 'bun', 'bun.exe', 'deno', 'deno.exe', 'python', 'python3', 'python.exe']);

/** True when the process runs a language server: its program, the script a
 *  launcher runs, or what `cmd /c` runs. A mere mention in an argument
 *  (`npm test -- langserver`) does not count. */
export function isLanguageServer(e: ProcessEntry): boolean {
  if (!e.cmd) return LANGUAGE_SERVER.test(e.name.toLowerCase());
  const words = commandWords(e.cmd);
  const program = wordBase(words[0] ?? '');
  if (LANGUAGE_SERVER.test(program) || LANGUAGE_SERVER.test(e.name.toLowerCase())) return true;
  const rest = words.slice(1);
  if (program === 'cmd' || program === 'cmd.exe') {
    const c = rest.findIndex((w) => /^\/c$/i.test(w));
    return c >= 0 && rest[c + 1] !== undefined && LANGUAGE_SERVER.test(wordBase(rest[c + 1]!));
  }
  if (LAUNCHERS.has(program)) {
    const script = rest.find((w) => !w.startsWith('-'));
    return script !== undefined && LANGUAGE_SERVER.test(wordBase(script));
  }
  return false;
}

/**
 * The work the CLI started after its baseline: a shell of its Bash tool, and
 * whatever that shell runs. This is what keeps a mission "not idle" after its
 * turn ended with `run_in_background`.
 *
 * A language server is not that work: Claude Code starts one lazily, as a
 * direct child of the CLI, the first time a file of its language is touched,
 * so it is absent from the baseline yet lives as long as the CLI. A
 * direct child that is one (or its `cmd /c <server>` wrapper on Windows, with
 * its `conhost`) is plumbing along with its subtree, like the baseline. Only
 * the direct child decides: a Bash-tool shell that merely has a language
 * server somewhere below it, next to a dev server it runs, still counts.
 */
export function backgroundDescendants(
  table: readonly ProcessEntry[],
  cliPid: number,
  baseline: readonly number[],
): ProcessEntry[] {
  const plumbing = new Set(baseline);
  const all = descendantsOf(table, cliPid);
  const byPid = new Map(table.map((e) => [e.pid, e]));
  const topOf = (p: ProcessEntry): ProcessEntry => {
    // Walk up to the direct child of the CLI this process hangs under.
    let top = p;
    for (let hops = 0; top.ppid !== cliPid && hops < 64; hops++) {
      const parent = byPid.get(top.ppid);
      if (!parent) break;
      top = parent;
    }
    return top;
  };
  for (const p of all) if (p.ppid === cliPid && isLanguageServer(p)) plumbing.add(p.pid);
  return all.filter((p) => !plumbing.has(topOf(p).pid));
}
