/**
 * Writes a mission makes in the folder of ANOTHER project Timon knows
 * (TODO #1239).
 *
 * WHY. On 27/11/2026 a mission of one project edited two files of another
 * project's repository and committed there: the backend's own permission
 * filter let it through, and the other project kept no trace of it. Two
 * answers live here, both fed by the same reading of a tool call:
 *
 *   1. the guard (`crossProjectWriteGuard`): a write into another project's
 *      folder, outside the mission's extra folders, waits for a person's
 *      confirmation, and is refused outright on a mission nobody watches;
 *   2. the trace (`noteToolCalls` / `noteToolResults`): a write that went
 *      through is recorded against the project it touched, so that project's
 *      mission list shows the mission.
 *
 * What a tool call writes is read from its input, the same way for every
 * backend (every dialect normalises its calls to `tool_use` blocks). A file
 * tool names its file; a shell command is read with a deliberately small
 * heuristic (`shellWriteTargets`): the folder it runs in (`cd`, `git -C`),
 * its redirections, and the operands of the commands known to write. It is a
 * guard rail against an agent drifting into the wrong repository, not a
 * sandbox: a script that writes elsewhere on its own is not seen. The fence
 * (`host/isolation.ts`) is what confines a process.
 */
import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import type { AgentExtraDir } from './agent-extra-dirs.js';
import { registeredProjects } from './browser-project.js';
import { db } from './db.js';
import { isFenceSegment } from './host/isolation.js';
import { seriesOfRepositories, seriesSlotRepository, seriesWorktreesRoot } from './series-ground.js';
import type { RegisteredProject } from './task-project.js';

/** What a running mission may write without asking, and which project it works for. */
export type WriteScope = {
  /** The mission's working directory (a task's worktree included). */
  cwd: string | null;
  /** The projects the mission works for (its agent's, its task's); empty when it has none. */
  projects: readonly string[];
  /** The agent's and the project's extra folders, as the launch handed them (the vault included). */
  extraDirs: readonly AgentExtraDir[];
  /** The series this mission pilots: its worktree folder (`timon pr branch`) is the mission's ground. */
  seriesId?: string | null;
  /** The mission's own temporary folder (`mission-tmp.ts`): its `TMPDIR`, removed with it, so its ground. */
  tmpDir?: string | null;
};

/** One write into another project's folder. */
export type ProjectWrite = {
  project: string;
  path: string;
  /** `extra_dir`: inside a `write` extra folder of the mission, so allowed without a card. */
  via: 'extra_dir' | 'foreign';
};

type Platform = NodeJS.Platform;

const SHELL_TOOLS = new Set([
  'bash', 'execute', 'shell', 'exec', 'exec_command', 'run_shell_command', 'local_shell', 'powershell', 'run_terminal_cmd',
]);
/** A tool that changes files, by its name, whatever the backend calls it. */
const WRITING_TOOL = /write|edit|patch|replace|create|delete|remove|move|rename|notebook|insert|append/i;
/** Input fields that name the file a writing tool changes. */
const PATH_FIELD = /^(file_?path|filepath|path|notebook_?path|target_?file|target|destination|dest|new_?path|old_?path|source|filename|file|uri)$/i;
/** `*** Update File: x` and its kin, in an apply-patch body. */
const PATCH_FILE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/gm;
const MAX_INPUT_CHARS = 64 * 1024;

const fold = (path: string, platform: Platform): string =>
  (platform === 'win32' || platform === 'darwin' ? path.toLowerCase() : path);

/** `child` is `root` or below it. */
export function isInside(root: string, child: string, platform: Platform = process.platform): boolean {
  const rel = relative(fold(resolve(root), platform), fold(resolve(child), platform));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * The path as the disk resolves it (symbolic links followed). A path that does
 * not exist yet is resolved from its deepest existing folder, so a link higher
 * up (`project/link/new/file.txt`, the link leading out of the project) still
 * counts where it leads.
 */
export function realOrResolved(path: string): string {
  const absolute = resolve(path);
  const rest: string[] = [];
  let at = absolute;
  for (;;) {
    let real: string;
    try {
      real = realpathSync.native(at);
    } catch {
      const parent = resolve(at, '..');
      if (parent === at) return absolute;
      rest.push(basename(at));
      at = parent;
      continue;
    }
    return rest.length ? resolve(real, ...rest.reverse()) : real;
  }
}

function expandHome(word: string, home: string): string | null {
  if (word === '~') return home;
  if (word.startsWith('~/') || word.startsWith('~\\')) return resolve(home, word.slice(2));
  const homeVar = /^(\$HOME|\$\{HOME\})(?=$|[\\/])/.exec(word);
  if (homeVar) return resolve(home, `.${word.slice(homeVar[0].length)}`);
  // Any other variable cannot be read from here.
  if (word.includes('$') || word.includes('`')) return null;
  return word;
}

/* ── Shell reading ───────────────────────────────────────────────────────── */

type Segment = { words: string[]; redirects: string[]; joinedBy: string | null };

/**
 * Words, redirections and command separators of a command line. Quotes and
 * backslash escapes are honoured; substitutions are left as they are written
 * (an unreadable word names no folder).
 */
export function shellSegments(command: string): Segment[] {
  const segments: Segment[] = [];
  let words: string[] = [];
  let redirects: string[] = [];
  let word = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  let redirectNext = false;
  const endWord = () => {
    if (!inWord) return;
    if (redirectNext) {
      redirects.push(word);
      redirectNext = false;
    } else words.push(word);
    word = '';
    inWord = false;
  };
  const endSegment = (joinedBy: string | null) => {
    endWord();
    if (words.length || redirects.length) segments.push({ words, redirects, joinedBy });
    words = [];
    redirects = [];
    redirectNext = false;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === '\\' && quote === '"' && i + 1 < command.length) word += command[++i];
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; inWord = true; continue; }
    if (c === '\\' && i + 1 < command.length) {
      const next = command[i + 1]!;
      if (next === '\n') { i++; continue; }
      word += next; inWord = true; i++; continue;
    }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    if (c === '\n' || c === ';') { endSegment(';'); continue; }
    if (c === '(' || c === ')' || c === '{' || c === '}') { endWord(); continue; }
    if (c === '&' || c === '|') {
      const pair = command[i + 1] === c;
      // `&>` redirects both streams; `>&2` was taken with its `>`.
      if (c === '&' && command[i + 1] === '>') { endWord(); redirectNext = true; i += command[i + 2] === '>' ? 2 : 1; continue; }
      endSegment(pair ? `${c}${c}` : c);
      if (pair) i++;
      continue;
    }
    if (c === '>' || (c === '<' && command[i + 1] !== '<')) {
      // A digit right before (`2>`) is the stream, not a word.
      if (inWord && /^\d$/.test(word)) { word = ''; inWord = false; } else endWord();
      if (c === '<') { redirectNext = false; continue; }
      if (command[i + 1] === '>') i++;
      // `>&1`, `>&2`: another stream, not a file.
      if (command[i + 1] === '&') { i++; while (/\d/.test(command[i + 1] ?? '')) i++; continue; }
      redirectNext = true;
      continue;
    }
    word += c;
    inWord = true;
  }
  endSegment(null);
  return segments;
}

/** Programs that read and never write, whatever their operands. */
const READ_ONLY_PROGRAMS = new Set([
  'cat', 'less', 'more', 'head', 'tail', 'ls', 'll', 'dir', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'wc', 'stat',
  'file', 'du', 'df', 'tree', 'echo', 'printf', 'pwd', 'which', 'type', 'where', 'diff', 'cmp', 'sort', 'uniq', 'cut',
  'tr', 'awk', 'gawk', 'jq', 'yq', 'basename', 'dirname', 'realpath', 'readlink', 'date', 'true', 'false', 'test', '[',
  'sleep', 'whoami', 'id', 'uname', 'hostname', 'ps', 'nl', 'column', 'od', 'xxd', 'hexdump', 'md5sum', 'sha1sum',
  'sha256sum', 'shasum', 'timon', 'get-content', 'get-childitem', 'select-string', 'test-path', 'get-item',
]);
/** Shells whose `-c` script reads as a line of its own: codex runs every command as `/bin/bash -lc '…'`. */
const SCRIPT_SHELLS = new Set(['sh', 'bash', 'zsh']);

/**
 * The script of `bash [-l] -c|-lc '<script>'`, null for any other shell call.
 * With words after the script, `"$1"` may name what it writes, which cannot be
 * read from here: the call stays one that writes where it runs.
 */
function wrappedScript(program: string, args: readonly string[]): string | null {
  if (!SCRIPT_SHELLS.has(program)) return null;
  const [flag, script, ...rest] = args[0] === '-l' ? args.slice(1) : args;
  return (flag === '-c' || flag === '-lc') && script !== undefined && !rest.length ? script : null;
}

/** Commands that only prefix another one. */
const PREFIXES = new Set(['sudo', 'env', 'time', 'nice', 'nohup', 'command', 'builtin', 'exec', 'xargs', 'timeout']);
/** Git subcommands that change neither the working tree nor the history. */
const GIT_READ_ONLY = new Set([
  'status', 'log', 'show', 'diff', 'blame', 'rev-parse', 'ls-files', 'ls-tree', 'cat-file', 'describe', 'shortlog',
  'grep', 'fetch', 'rev-list', 'merge-base', 'show-ref', 'for-each-ref', 'name-rev', 'whatchanged', 'help', 'version',
  'reflog', 'count-objects', 'check-ignore', 'var',
]);
/** Commands whose every operand is written (created, removed, changed). */
const WRITES_EVERY_OPERAND = new Set([
  'rm', 'rmdir', 'mv', 'tee', 'touch', 'mkdir', 'chmod', 'chown', 'chgrp', 'truncate', 'unlink', 'shred', 'del', 'rd',
  'remove-item', 'new-item', 'set-content', 'add-content', 'out-file', 'move-item', 'rename-item',
]);
/** Commands whose last operand is the one written. */
const WRITES_LAST_OPERAND = new Set(['cp', 'install', 'ln', 'rsync', 'scp', 'copy-item', 'copy', 'xcopy', 'robocopy']);

function programOf(word: string): string {
  return basename(word.replace(/\\/g, '/')).toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

function gitIsReadOnly(args: readonly string[]): boolean {
  const sub = args.find((a) => !a.startsWith('-'));
  if (!sub) return true;
  const rest = args.slice(args.indexOf(sub) + 1);
  if (GIT_READ_ONLY.has(sub)) return true;
  if (sub === 'branch') return !rest.some((a) => /^-(d|D|m|M|c|C|f|u)$|^--(delete|move|copy|force|set-upstream|unset-upstream|edit-description)/.test(a)) && !rest.some((a) => !a.startsWith('-'));
  if (sub === 'tag') return rest.length === 0 || rest.every((a) => /^(-l|--list|-n\d*|--contains|--merged|--sort=.*)$/.test(a));
  if (sub === 'remote') return rest.length === 0 || rest.every((a) => a === '-v' || a === '--verbose' || a === 'show' || a === 'get-url');
  if (sub === 'config') return rest.some((a) => a === '--get' || a === '--list' || a === '-l' || a === '--get-all');
  if (sub === 'stash' || sub === 'worktree') return rest[0] === 'list' || rest[0] === 'show';
  return false;
}

/**
 * Folders and files a command line may write, absolute, as far as the line
 * says. `baseDir` is where it starts.
 */
export function shellWriteTargets(command: string, baseDir: string, home: string = homedir()): string[] {
  const targets: string[] = [];
  let dir = baseDir;
  const at = (from: string, word: string): string | null => {
    const expanded = expandHome(word, home);
    return expanded === null ? null : resolve(from, expanded);
  };
  for (const segment of shellSegments(command)) {
    let words = [...segment.words];
    // `VAR=value cmd`: the assignments are not the command.
    while (words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!)) words.shift();
    while (words.length && PREFIXES.has(programOf(words[0]!))) {
      words.shift();
      while (words.length && (words[0]!.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!) || /^\d+[smhd]?$/.test(words[0]!))) words.shift();
    }
    for (const redirect of segment.redirects) {
      if (/^\/dev\/(null|stdout|stderr|tty)$/.test(redirect) || /^nul$/i.test(redirect)) continue;
      const path = at(dir, redirect);
      if (path) targets.push(path);
    }
    if (!words.length) continue;
    const program = programOf(words[0]!);
    const args = words.slice(1);
    // A shell of its own: what it writes is its script's, and its `cd` stays inside it.
    const script = wrappedScript(program, args);
    if (script !== null) {
      targets.push(...shellWriteTargets(script, dir, home));
      continue;
    }
    if (program === 'cd' || program === 'pushd' || program === 'set-location' || program === 'chdir') {
      const next = args.find((a) => !a.startsWith('-'));
      const path = next === undefined ? home : at(dir, next);
      if (path) dir = path;
      continue;
    }
    if (program === 'git') {
      let gitDir = dir;
      const rest: string[] = [];
      for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        if (a === '-C' && i + 1 < args.length) { gitDir = at(gitDir, args[++i]!) ?? gitDir; continue; }
        const tree = /^--(work-tree|git-dir)=(.+)$/.exec(a);
        if (tree) { gitDir = at(gitDir, tree[2]!) ?? gitDir; continue; }
        if ((a === '--work-tree' || a === '--git-dir') && i + 1 < args.length) { gitDir = at(gitDir, args[++i]!) ?? gitDir; continue; }
        if (rest.length === 0 && (a === '-c') && i + 1 < args.length) { i++; continue; }
        rest.push(a);
      }
      if (!gitIsReadOnly(rest)) targets.push(gitDir);
      continue;
    }
    if (READ_ONLY_PROGRAMS.has(program)) continue;
    const operands = args.filter((a) => !a.startsWith('-'));
    if (program === 'find') {
      if (args.some((a) => a === '-delete' || a === '-exec' || a === '-execdir' || a === '-ok')) {
        for (const a of args) {
          if (a.startsWith('-')) break;
          const path = at(dir, a);
          if (path) targets.push(path);
        }
      }
      continue;
    }
    if ((program === 'sed' || program === 'perl') && !args.some((a) => /^-i/.test(a) || a === '--in-place' || /^-[a-z]*i/.test(a))) continue;
    let written: string[];
    if (WRITES_EVERY_OPERAND.has(program)) written = operands;
    else if (WRITES_LAST_OPERAND.has(program)) written = operands.slice(-1);
    else if (program === 'sed' || program === 'perl') written = operands.slice(1);
    else if (program === 'dd') written = args.filter((a) => a.startsWith('of=')).map((a) => a.slice(3));
    else written = [];
    for (const operand of written) {
      const path = at(dir, operand);
      if (path) targets.push(path);
    }
    // Any other program acts in the folder it runs in (a build, a script, a package manager).
    targets.push(dir);
  }
  return [...new Set(targets)];
}

/* ── Tool calls ──────────────────────────────────────────────────────────── */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Input fields a shell call names its command line with, whatever their case, in this order: `command`, codex's
 *  `cmd`, agy's `CommandLine`, `script`. */
const COMMAND_FIELDS = ['command', 'cmd', 'commandline', 'script'];

/** A command line a call's input names: its text (a list of words joined by spaces), and whether it was a list. */
export type InputCommand = { readonly text: string; readonly words: boolean };

/**
 * Every command line `input` names, in the order of `COMMAND_FIELDS`, one per
 * distinct text. Only a non-blank string or a non-empty list of strings is a
 * command: a field of another type (a number, an empty string) is skipped,
 * never taken for the call's command, so it cannot hide the field that holds
 * it. The one reading of a shell call's command line for the permission
 * layer, the write guards and the terminal card.
 */
export function inputCommands(input: unknown): InputCommand[] {
  if (!isRecord(input)) return [];
  const found: InputCommand[] = [];
  const entries = Object.entries(input);
  for (const name of COMMAND_FIELDS) {
    for (const [key, value] of entries) {
      if (key.toLowerCase() !== name) continue;
      const command: InputCommand | null = typeof value === 'string' ? { text: value, words: false }
        : Array.isArray(value) && value.length > 0 && value.every((p) => typeof p === 'string')
          ? { text: value.join(' '), words: true } : null;
      const text = command?.text.trim();
      if (command && text && !found.some((f) => f.text.trim() === text)) found.push(command);
    }
  }
  return found;
}

/**
 * The one command line `input` names, or null when it names none, or
 * different ones in different fields: which of them the agent runs cannot be
 * known, so nothing that keeps a single line (a grant, a terminal card) may
 * pick one. A check that refuses reads every line (`inputCommands`).
 */
export function inputCommand(input: unknown): InputCommand | null {
  const found = inputCommands(input);
  return found.length === 1 ? found[0] ?? null : null;
}

/** Every command line a shell tool's call names, within bounds; none for any other tool. */
function shellCommandsOf(toolName: string, input: unknown): string[] {
  if (!SHELL_TOOLS.has(toolName.trim().toLowerCase())) return [];
  return inputCommands(input).map((c) => c.text).filter((text) => text.length <= MAX_INPUT_CHARS);
}

/** A field that holds the text an edit puts in place: next to it, `target` may be the text it replaces. */
const REPLACEMENT_FIELD = /^replacement(_?content)?$/i;

/**
 * Whether the `target` of this edit is the text it replaces rather than a
 * file: agy's `edit_file` (`{ Path, Target, Replacement }`). Only when the
 * edit carries a replacement AND another field names the file it writes: a
 * `target` with no other destination beside it is read as a path, so an
 * input that does not say which is which may raise a card, never hide a
 * write. A move's `target` has no replacement, and stays a path. An edit of a
 * list may take its file from the call that carries the list (`fileAbove`).
 */
function targetIsSnippet(input: Record<string, unknown>, fileAbove = false): boolean {
  const entries = Object.entries(input);
  return entries.some(([key]) => REPLACEMENT_FIELD.test(key)) && (fileAbove || namesFile(input));
}

/** Whether a field other than `target` names a file the call writes. */
function namesFile(input: Record<string, unknown>): boolean {
  return Object.entries(input).some(([key, value]) => key.toLowerCase() !== 'target' && PATH_FIELD.test(key)
    && typeof value === 'string' && value.trim() !== '' && !value.includes('\n') && value.length <= MAX_INPUT_CHARS);
}

/** Whether a field names a file: every path field, but the `target` of a replacement. */
function isPathField(field: string, snippet: boolean): boolean {
  return PATH_FIELD.test(field) && !(snippet && field.toLowerCase() === 'target');
}

/**
 * The paths a tool call may write, absolute. `cwd` resolves relative paths
 * (a shell tool's own `workdir` / `cwd` field wins when it names one).
 */
export function writeTargetsOf(toolName: string, input: unknown, cwd: string, home: string = homedir()): string[] {
  const commands = shellCommandsOf(toolName, input);
  if (commands.length) {
    const own = isRecord(input) ? input.workdir ?? input.cwd ?? input.working_directory : null;
    const base = typeof own === 'string' && own ? resolve(cwd, expandHome(own, home) ?? cwd) : cwd;
    // Fields that disagree: what any of them would write counts.
    return [...new Set(commands.flatMap((command) => shellWriteTargets(command, base, home)))];
  }
  if (!WRITING_TOOL.test(toolName) || !isRecord(input)) return [];
  const targets: string[] = [];
  const add = (raw: string) => {
    const expanded = expandHome(raw.trim(), home);
    if (expanded) targets.push(resolve(cwd, expanded));
  };
  const topSnippet = targetIsSnippet(input);
  for (const [field, value] of Object.entries(input)) {
    if (typeof value !== 'string' || value.length > MAX_INPUT_CHARS) continue;
    if (isPathField(field, topSnippet) && value.trim() && !value.includes('\n')) add(value.replace(/^file:\/\//, ''));
    // An apply-patch body names its files itself.
    for (const m of value.matchAll(PATCH_FILE)) add((m[1] ?? m[2] ?? '').trim());
  }
  // An edit tool may carry a list of edits, each naming its file.
  const fileAbove = namesFile(input);
  for (const list of Object.values(input)) {
    if (!Array.isArray(list)) continue;
    for (const item of list.slice(0, 64)) {
      if (!isRecord(item)) continue;
      const snippet = targetIsSnippet(item, fileAbove);
      for (const [field, value] of Object.entries(item)) {
        if (typeof value === 'string' && isPathField(field, snippet) && value.trim() && !value.includes('\n')) add(value);
      }
    }
  }
  return [...new Set(targets)];
}

/**
 * What a session driver says of a call besides its input: ACP's `kind` and the
 * files the request names (`locations`, the paths of its diffs). For such a
 * call the tool name is the request's TITLE (`File ../other/x.txt`), which no
 * name-based reading recognises as a write.
 */
export type SessionCall = { readonly kind: string | null; readonly paths: readonly string[] };

/** ACP kinds that change files. */
const WRITE_KINDS = new Set(['edit', 'delete', 'move']);
/** ACP kinds that change nothing: what they name is read, never written. */
const READ_KINDS = new Set(['read', 'search', 'think', 'fetch']);
const WORKDIR_FIELDS = ['workdir', 'cwd', 'working_directory', 'workingdirectory'];

/** A field of `input` by any of `names`, whatever its case. */
function fieldOf(input: unknown, names: readonly string[]): unknown {
  if (!isRecord(input)) return undefined;
  for (const [key, value] of Object.entries(input)) {
    if (names.includes(key.toLowerCase())) return value;
  }
  return undefined;
}

/**
 * The command lines of an `execute` call: every one its input names, else its
 * title (agy titles a call with its command). Null when one of them is out of
 * bounds, or there is none: the call cannot be read.
 */
function sessionCommandsOf(title: string, input: unknown): string[] | null {
  const named = inputCommands(input).map((c) => c.text);
  const texts = named.length ? named : [title.trim()];
  return texts.every((text) => text && text.length <= MAX_INPUT_CHARS) ? texts : null;
}

export type CallTargets = {
  /** Absolute paths the call may write. */
  targets: string[];
  /** The call writes (by its kind) yet names no path Timon can read: it cannot be placed. */
  unread: boolean;
};

/**
 * The paths a tool call may write, with what a session driver says of it.
 * Without `call` (claude, codex), or for a kind that says nothing, the reading
 * of `writeTargetsOf`. A write kind reads the files the request names, relative
 * ones against `cwd`, and its input as an edit tool's; an `execute` reads its
 * command with the shell reading. A write it cannot place is `unread`: the
 * caller must not take it for a write inside the project.
 */
export function callWriteTargets(
  toolName: string,
  input: unknown,
  cwd: string,
  call?: SessionCall | null,
  home: string = homedir(),
): CallTargets {
  const kind = call?.kind?.trim().toLowerCase() || null;
  if (!call || !kind || !(WRITE_KINDS.has(kind) || READ_KINDS.has(kind) || kind === 'execute')) {
    return { targets: writeTargetsOf(toolName, input, cwd, home), unread: false };
  }
  if (READ_KINDS.has(kind)) return { targets: [], unread: false };
  if (kind === 'execute') {
    const commands = sessionCommandsOf(toolName, input);
    if (commands === null) return { targets: [], unread: true };
    const own = fieldOf(input, WORKDIR_FIELDS);
    const base = typeof own === 'string' && own ? resolve(cwd, expandHome(own, home) ?? cwd) : cwd;
    return { targets: [...new Set(commands.flatMap((command) => shellWriteTargets(command, base, home)))], unread: false };
  }
  const targets: string[] = [];
  for (const raw of call.paths.slice(0, 64)) {
    const text = raw.trim().replace(/^file:\/\//, '');
    const expanded = text && !text.includes('\n') ? expandHome(text, home) : null;
    if (expanded) targets.push(resolve(cwd, expanded));
  }
  // Its input read as an edit tool's, whatever its title says.
  targets.push(...writeTargetsOf('edit', input, cwd, home));
  const unique = [...new Set(targets)];
  return { targets: unique, unread: unique.length === 0 };
}

/** The tools that only change files, by the name claude or pi gives them. */
const FILE_EDIT_TOOLS = new Set(['edit', 'multiedit', 'write', 'notebookedit']);

/**
 * The files a call changes when it is a file edit and nothing else, null for
 * any other call (a shell command, a fetch, an MCP tool). A session driver's
 * call is an edit by its kind (edit, delete, move), read with the files it
 * names (`callWriteTargets`); otherwise by its tool name. What `acceptEdits`
 * lets through with no card (decision of 05/12/2026): a command never is one.
 */
export function fileEditTargets(
  toolName: string,
  input: unknown,
  cwd: string,
  call?: SessionCall | null,
  home: string = homedir(),
): CallTargets | null {
  const kind = call?.kind?.trim().toLowerCase() || null;
  if (call && kind) return WRITE_KINDS.has(kind) ? callWriteTargets(toolName, input, cwd, call, home) : null;
  if (!FILE_EDIT_TOOLS.has(toolName.trim().toLowerCase())) return null;
  const targets = writeTargetsOf(toolName, input, cwd, home);
  return { targets, unread: targets.length === 0 };
}

/* ── Projects ────────────────────────────────────────────────────────────── */

export type ProjectRoot = { slug: string; root: string };

let cachedRoots: { at: number; roots: ProjectRoot[] } | null = null;
const ROOTS_TTL_MS = 5_000;

/**
 * The folders of the registered projects, links resolved. A project rooted at
 * a disk's root or at the home folder itself is left out: it would claim every
 * file of the machine.
 */
export function projectRoots(
  projects: readonly RegisteredProject[] = registeredProjects(),
  home: string = homedir(),
  platform: Platform = process.platform,
): ProjectRoot[] {
  const homeReal = realOrResolved(home);
  const out: ProjectRoot[] = [];
  for (const p of projects) {
    if (!p.cwd || !isAbsolute(p.cwd)) continue;
    const root = realOrResolved(p.cwd);
    if (parse(root).root === root || fold(root, platform) === fold(homeReal, platform)) continue;
    out.push({ slug: p.slug, root });
  }
  return out;
}

/** `projectRoots()`, cached a few seconds: read on every tool call. */
export function knownRoots(): ProjectRoot[] {
  const now = Date.now();
  if (!cachedRoots || now - cachedRoots.at > ROOTS_TTL_MS) cachedRoots = { at: now, roots: projectRoots() };
  return cachedRoots.roots;
}

/** Forgets the cached project folders (a project was added, moved or removed; tests). */
export function forgetProjectRoots(): void {
  cachedRoots = null;
}

function deepestProject(path: string, roots: readonly ProjectRoot[], platform: Platform): ProjectRoot | null {
  let best: ProjectRoot | null = null;
  for (const r of roots) {
    if (isInside(r.root, path, platform) && (!best || r.root.length > best.root.length)) best = r;
  }
  return best;
}

/**
 * The writes among `targets` that land in another project's folder. A path in
 * the mission's working directory, in its own project, or in no known project
 * is none of them. One in a `write` extra folder is returned as `extra_dir`:
 * allowed, but still a write into that project.
 */
export function projectWrites(
  scope: WriteScope,
  targets: readonly string[],
  roots: readonly ProjectRoot[] = knownRoots(),
  platform: Platform = process.platform,
): ProjectWrite[] {
  if (!targets.length || !roots.length) return [];
  const cwd = scope.cwd ? realOrResolved(scope.cwd) : null;
  // The project whose folder holds the working directory is the mission's too,
  // whatever its agent is attached to.
  const cwdProject = cwd ? deepestProject(cwd, roots, platform)?.slug ?? null : null;
  const out = new Map<string, ProjectWrite>();
  for (const raw of targets) {
    const path = realOrResolved(raw);
    if (cwd && isInside(cwd, path, platform)) continue;
    const owner = deepestProject(path, roots, platform);
    if (!owner || scope.projects.includes(owner.slug) || owner.slug === cwdProject) continue;
    const allowed = scope.extraDirs.some((d) => d.mode === 'write' && isInside(realOrResolved(d.path), path, platform));
    out.set(`${owner.slug}\0${path}`, { project: owner.slug, path, via: allowed ? 'extra_dir' : 'foreign' });
  }
  return [...out.values()];
}

/**
 * The series (`series-ground.ts`) whose checkout is a worktree of the
 * repository of one of `slugs`: the fence opens them to a mission of those
 * projects, as `outsideProjectPaths` counts them in its ground.
 */
export function projectSeriesIds(
  slugs: readonly string[],
  roots: readonly ProjectRoot[] = knownRoots(),
  platform: Platform = process.platform,
  seriesRoot: string = seriesWorktreesRoot(),
): string[] {
  const own = roots.filter((r) => slugs.includes(r.slug)).map((r) => r.root);
  if (!own.length) return [];
  return seriesOfRepositories((repo) => {
    const real = realOrResolved(repo);
    return own.some((r) => isInside(r, real, platform) || isInside(real, r, platform));
  }, seriesRoot);
}

/** What a tool call writes into other projects, for the mission `scope`. */
export function toolCallProjectWrites(scope: WriteScope, toolName: string, input: unknown, call?: SessionCall | null): ProjectWrite[] {
  if (!scope.cwd) return [];
  return projectWrites(scope, callWriteTargets(toolName, input, scope.cwd, call).targets);
}

/**
 * The paths a tool call writes outside the mission's own ground: its working
 * directory, the folders of its projects, its `write` extra folders (the vault
 * among them, `vaultWriteDirs`), the worktree of the series it pilots or of a
 * series of its projects' repository (`series-ground.ts`), its own temporary
 * folder (`mission-tmp.ts`), and the system's
 * temporary folder (where scripts and tests make their scratch homes), save
 * another project's folder that would live there. A call for which this is
 * not empty is what claude's write-guard hook holds back in `auto` and
 * `acceptEdits`. Same reading as the guard, so the same limit: a call it cannot read
 * writes nothing it knows of.
 */
export function outsideProjectWrites(
  scope: WriteScope,
  toolName: string,
  input: unknown,
  roots: readonly ProjectRoot[] = knownRoots(),
  platform: Platform = process.platform,
  temp: string = tmpdir(),
  home: string = homedir(),
): string[] {
  // No working directory to resolve against: every write is outside a ground it does not have.
  return outsideProjectPaths(scope, writeTargetsOf(toolName, input, scope.cwd ?? home, home), roots, platform, temp);
}

/** Which of `targets` (absolute paths a call writes) lie outside the mission's own ground (`outsideProjectWrites`). */
export function outsideProjectPaths(
  scope: WriteScope,
  targets: readonly string[],
  roots: readonly ProjectRoot[] = knownRoots(),
  platform: Platform = process.platform,
  temp: string = tmpdir(),
  seriesRoot: string = seriesWorktreesRoot(),
): string[] {
  if (!targets.length) return [];
  const cwdProject = scope.cwd ? deepestProject(realOrResolved(scope.cwd), roots, platform)?.slug ?? null : null;
  // A folder is matched under both spellings: a file not created yet keeps the
  // spelling it was written with, while a folder like macOS's temp is a link.
  const spellings = (dirs: readonly string[]) => dirs.flatMap((d) => [resolve(d), realOrResolved(d)]);
  const granted = spellings([
    ...(scope.cwd ? [scope.cwd] : []),
    ...scope.extraDirs.filter((d) => d.mode === 'write').map((d) => d.path),
    ...(scope.seriesId && isFenceSegment(scope.seriesId) ? [join(seriesRoot, scope.seriesId)] : []),
    ...(scope.tmpDir ? [scope.tmpDir] : []),
  ]);
  const scratch = spellings([temp]);
  const ownRoots = roots.filter((r) => scope.projects.includes(r.slug) || r.slug === cwdProject).map((r) => r.root);
  const series = spellings([seriesRoot]);
  // Another series' checkout is the mission's when it is a worktree of one of its projects' repositories.
  const ownSeries = (path: string): boolean => {
    if (!ownRoots.length) return false;
    for (const root of series) {
      if (!isInside(root, path, platform)) continue;
      const id = relative(fold(root, platform), fold(path, platform)).split(sep)[0];
      if (!id || !isFenceSegment(id)) return false;
      const repo = seriesSlotRepository(join(root, id));
      if (!repo) return false;
      const real = realOrResolved(repo);
      return ownRoots.some((r) => isInside(r, real, platform) || isInside(real, r, platform));
    }
    return false;
  };
  return targets.filter((raw) => {
    // Read as the disk resolves it, so a link in the project cannot lead outside.
    const path = realOrResolved(raw);
    if (granted.some((g) => isInside(g, path, platform))) return false;
    if (ownSeries(path)) return false;
    // A project's folder is its project's, even under the temporary folder.
    const owner = deepestProject(path, roots, platform);
    if (owner) return !(scope.projects.includes(owner.slug) || owner.slug === cwdProject);
    return !scratch.some((t) => isInside(t, path, platform));
  });
}

/* ── Messages ────────────────────────────────────────────────────────────── */

function writesLabel(writes: readonly ProjectWrite[]): string {
  return writes.slice(0, 3).map((w) => `${w.path} (project ${w.project})`).join(', ')
    + (writes.length > 3 ? ` and ${writes.length - 3} more` : '');
}

/** The refusal an unattended mission reads. */
export function unattendedRefusalMessage(writes: readonly ProjectWrite[]): string {
  return `Refused by Timon: this would write into another project's folder: ${writesLabel(writes)}. `
    + 'A mission nobody watches never writes into another project. Do not retry it another way. '
    + 'If the change is really needed, say so in your report (or ask the agent that sent you): '
    + 'an agent of that project should make it, or a person can add the folder to this agent\'s extra folders.';
}

/** The refusal an unattended mission in `auto` reads for a write outside its project. */
export function outsideProjectRefusalMessage(paths: readonly string[]): string {
  return `Refused by Timon: this would write outside this mission's project: ${paths.slice(0, 3).join(', ')}`
    + `${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}. `
    + 'A mission nobody watches only writes in its own project, its extra folders and the temporary folder. '
    + 'Do not retry it another way. If the change is really needed, say so in your report (or ask the agent that sent you).';
}

/** Stands, in the paths of a refusal or of the thread, for the file of a write that names none. */
export const UNREAD_WRITE_PATH = '(a file the request does not name)';

/** The refusal an unattended mission in `auto` reads for a write Timon cannot place. */
export function unreadWriteRefusalMessage(): string {
  return 'Refused by Timon: this request changes files but names none Timon can read, '
    + 'so it cannot tell whether they lie in this mission\'s project. '
    + 'A mission nobody watches only writes where it can be checked. '
    + 'Retry with a tool that names the file, inside the project; if the change is really needed elsewhere, say so in your report.';
}

/** What every refusal of a mission nobody watches ends on: report it, never get around it. */
const UNATTENDED_TAIL = 'Nothing ran. Do not try to reach the same result another way (another command, tool or script). '
  + 'Go on with what you can do, and name this action and why you needed it in your report '
  + '(or ask the agent that sent you): a person can run it or allow it.';

/** The refusal an unattended mission in `auto` reads: its CLI's own judge sent the call up, and nobody can approve it. */
export function judgedUnattendedRefusalMessage(): string {
  return 'Refused by Timon: your CLI\'s permission judge found this action doubtful and asked for a person\'s approval, '
    + `but this mission runs unattended: nobody is there to give it. ${UNATTENDED_TAIL}`;
}

/** The refusal an unattended mission in `acceptEdits` reads for anything but a file edit inside its project. */
export function editsOnlyUnattendedRefusalMessage(): string {
  return 'Refused by Timon: this mission runs in acceptEdits, where only file edits inside its project go through '
    + `without a person, and it runs unattended: nobody is there to approve anything else. ${UNATTENDED_TAIL}`;
}

/** The refusal a person gave, as the agent reads it. */
export function refusedByPersonMessage(writes: readonly ProjectWrite[]): string {
  return `The person refused this write into another project's folder: ${writesLabel(writes)}. `
    + 'Do not retry it another way; ask them how to go on.';
}

/* ── Trace ───────────────────────────────────────────────────────────────── */

const upsertWriteStmt = db.prepare(`
INSERT INTO mission_project_writes (mission_id, project, writes, last_path, first_at, last_at)
VALUES (?, ?, 1, ?, ?, ?)
ON CONFLICT(mission_id, project) DO UPDATE SET
  writes = writes + 1, last_path = excluded.last_path, last_at = excluded.last_at
`);

/** Records that mission `missionId` wrote `path` in `project`. Never throws: it runs on a live stream. */
export function recordProjectWrite(missionId: string, project: string, path: string, at: number = Date.now()): void {
  try {
    upsertWriteStmt.run(missionId, project, path, at, at);
  } catch (err) {
    console.warn(`[cross-project] could not record a write of ${missionId.slice(0, 8)}: ${(err as Error).message}`);
  }
}

export type MissionProjectWrite = { project: string; writes: number; last_path: string; last_at: number };

/** The projects other than its own each of `missionIds` wrote into, by mission. */
export function projectWritesOf(missionIds: readonly string[]): Map<string, MissionProjectWrite[]> {
  const out = new Map<string, MissionProjectWrite[]>();
  if (!missionIds.length) return out;
  // SQLite caps the bound parameters; a list page is far below it, but chunk anyway.
  for (let i = 0; i < missionIds.length; i += 500) {
    const chunk = missionIds.slice(i, i + 500);
    const rows = db.prepare(
      `SELECT mission_id, project, writes, last_path, last_at FROM mission_project_writes
        WHERE mission_id IN (${chunk.map(() => '?').join(', ')}) ORDER BY last_at DESC`,
    ).all(...chunk) as Array<MissionProjectWrite & { mission_id: string }>;
    for (const { mission_id, ...row } of rows) {
      const list = out.get(mission_id) ?? [];
      list.push(row);
      out.set(mission_id, list);
    }
  }
  return out;
}

/** Ids of the missions that wrote into `project`. */
export function missionsThatWroteInto(project: string): string[] {
  return (db.prepare('SELECT mission_id FROM mission_project_writes WHERE project = ?').all(project) as Array<{ mission_id: string }>)
    .map((r) => r.mission_id);
}

/**
 * Tool calls seen in the stream, waiting for their result: a write is recorded
 * only once it went through (a refused call leaves no trace in the project).
 * Bounded: a call whose result never comes is forgotten past the cap.
 */
const awaiting = new Map<string, ProjectWrite[]>();
const MAX_AWAITING = 2_000;

const callKey = (missionId: string, toolUseId: string) => `${missionId}\0${toolUseId}`;

/** Reads the `tool_use` blocks of an `assistant` event. Never throws. */
export function noteToolCalls(missionId: string, scope: WriteScope | null, payload: unknown): void {
  if (!scope?.cwd) return;
  try {
    const content = (payload as { message?: { content?: unknown } } | null)?.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content as Array<{ type?: unknown; id?: unknown; name?: unknown; input?: unknown }>) {
      if (block?.type !== 'tool_use' || typeof block.name !== 'string' || typeof block.id !== 'string') continue;
      const writes = toolCallProjectWrites(scope, block.name, block.input);
      if (!writes.length) continue;
      if (awaiting.size >= MAX_AWAITING) awaiting.delete(awaiting.keys().next().value as string);
      awaiting.set(callKey(missionId, block.id), writes);
    }
  } catch (err) {
    console.warn(`[cross-project] could not read a tool call: ${(err as Error).message}`);
  }
}

/** Reads the `tool_result` blocks of a `user` event and records the writes that went through. Never throws. */
export function noteToolResults(missionId: string, payload: unknown): void {
  if (!awaiting.size) return;
  try {
    const content = (payload as { message?: { content?: unknown } } | null)?.message?.content;
    if (!Array.isArray(content)) return;
    for (const block of content as Array<{ type?: unknown; tool_use_id?: unknown; is_error?: unknown }>) {
      if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const key = callKey(missionId, block.tool_use_id);
      const writes = awaiting.get(key);
      if (!writes) continue;
      awaiting.delete(key);
      if (block.is_error === true) continue;
      for (const w of writes) recordProjectWrite(missionId, w.project, w.path);
    }
  } catch (err) {
    console.warn(`[cross-project] could not read a tool result: ${(err as Error).message}`);
  }
}
