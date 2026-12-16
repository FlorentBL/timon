// Help requested after a subcommand (`timon project-todo add --help`).
//
// Most subcommands join their leftover arguments into free text (an idea, a
// mission input, a message). Without this guard a `--help` meant to read the
// usage became that text and was written: an idea "--help", a mission started
// with "--help", a project whose slug is "--help". The guard runs once, before
// dispatch, so every subcommand gets it, including the ones added later.

const HELP_FLAGS = new Set(['--help', '-h']);

/** `--` ends the options: what follows is text, `--help` included. */
const END_OF_OPTIONS = '--';

/** The command names that share one section of the usage. */
const ALIASES = { 'todo-later': 'project-todo' };

/**
 * True when `--help` or `-h` stands as an argument of its own before any `--`.
 * An argument that merely contains it ("see --help") is text, not a request.
 */
export function helpRequested(args) {
  for (const a of args) {
    if (a === END_OF_OPTIONS) return false;
    if (HELP_FLAGS.has(a)) return true;
  }
  return false;
}

/**
 * Removes the first `--`, so `timon project-todo add -- --help` records the
 * text "--help" rather than "-- --help". Returns a new array.
 */
export function dropEndOfOptions(args) {
  const i = args.indexOf(END_OF_OPTIONS);
  return i < 0 ? args : [...args.slice(0, i), ...args.slice(i + 1)];
}

const USAGE_LINE = /^\s*timon\s+(\S+)(?:\s+(\S+))?/;

/**
 * The usage blocks of `cmd` in the full help text: each line that starts with
 * `timon <cmd>`, with the indented lines that follow it (flags, notes). When
 * `sub` names one of them (`add` in `project-todo add`), only those; otherwise
 * every block of the command. Empty when the help does not list the command.
 */
export function usageFor(helpText, cmd, sub) {
  const name = ALIASES[cmd] ?? cmd;
  const blocks = [];
  let current = null;
  for (const line of helpText.split('\n')) {
    const m = USAGE_LINE.exec(line);
    if (m) {
      current = m[1] === name ? { sub: m[2], lines: [line] } : null;
      if (current) blocks.push(current);
      continue;
    }
    // A blank line or a section title (no indentation) closes the block.
    if (!current || line.trim() === '' || !/^\s/.test(line)) {
      current = null;
      continue;
    }
    current.lines.push(line);
  }
  const chosen = sub && blocks.some((b) => b.sub === sub) ? blocks.filter((b) => b.sub === sub) : blocks;
  return chosen.map((b) => b.lines.join('\n')).join('\n');
}

/** First positional argument: the subcommand (`add`), if any. */
export function subcommandOf(args) {
  return args.find((a) => !a.startsWith('-'));
}
