/**
 * Splits shell text into commands and words, the way a shell would read them,
 * without running anything. Enough of the grammar to find a command in an
 * install script: quotes, comments, continuations, redirections, here-documents
 * and simple variables. Whatever needs an execution reads `UNKNOWN`.
 *
 * The text may come from anywhere: every look ahead is bounded, so that a
 * hostile script costs no more than its length.
 */

/** Stands for what only running the script would tell: `$(…)`, `$@`, an argument. */
export const UNKNOWN = '\uE000';

export type ShellCommand = {
  words: string[];
  /** What ends it: `|`, `&&`, `;`, `(`, `)`, a line end (`\n`)… */
  end: string;
};

/** The value of a variable; `undefined` when nothing sets it. */
export type ShellLookup = (name: string) => string | undefined;

const MAX_EXPANSION = 1_000;
const MAX_WORD = 8_000;
const MAX_DEPTH = 5;
const MAX_DOCUMENTS = 100;
/** `<your-key>`, left unquoted by a documentation: a value to replace, not two redirections. */
const PLACEHOLDER = /^<[A-Za-z][\w-]*(?: [\w-]+)*>/;

/** The index of what closes the group opened just before `from`, or -1. */
function closing(text: string, from: number, open: string, close: string): number {
  let depth = 1;
  const limit = Math.min(text.length, from + MAX_EXPANSION);
  for (let i = from; i < limit; i += 1) {
    const char = text[i]!;
    if (char === '\\') i += 1;
    else if (char === open) depth += 1;
    else if (char === close && (depth -= 1) === 0) return i;
  }
  return -1;
}

/** `${NAME…}`: the defaults and the cut suffix; any other operator is not worked out. */
function parameter(body: string, lookup: ShellLookup, depth: number): string {
  const found = /^([A-Za-z_][A-Za-z0-9_]*|[0-9@*#])([\s\S]*)$/.exec(body);
  if (!found) return UNKNOWN;
  const [, name, rest] = found as unknown as [string, string, string];
  const value = lookup(name);
  const open = /^[0-9@*#]$/.test(name) ? UNKNOWN : `\${${name}}`;
  if (rest === '') return value ?? open;
  const other = /^:?([-=+])([\s\S]*)$/.exec(rest);
  if (other) {
    const fallback = (): string => expand(other[2]!.replace(/^(["'])([\s\S]*)\1$/, '$2'), lookup, depth + 1);
    if (other[1] === '+') return value ? fallback() : '';
    // An empty default says nothing: the variable stays open, to be asked for.
    return value || fallback() || open;
  }
  const suffix = /^%%?([^*?[\]$`]+)$/.exec(rest)?.[1];
  if (value !== undefined && suffix) return value.endsWith(suffix) ? value.slice(0, -suffix.length) : value;
  return UNKNOWN;
}

/** What the `$` at `at` stands for, and where the text goes on. */
function dollar(text: string, at: number, lookup: ShellLookup, depth: number): { value: string; next: number } {
  const after = text[at + 1] ?? '';
  if (depth < MAX_DEPTH && (after === '{' || after === '(')) {
    const end = closing(text, at + 2, after, after === '{' ? '}' : ')');
    if (end !== -1) return { value: after === '(' ? UNKNOWN : parameter(text.slice(at + 2, end), lookup, depth), next: end + 1 };
  }
  const name = /^[A-Za-z_][A-Za-z0-9_]{0,99}|^[0-9@*#?!$]/.exec(text.slice(at + 1, at + 101))?.[0];
  if (!name) return { value: '$', next: at + 1 };
  return { value: lookup(name) ?? (/^\w/.test(name) && !/^\d/.test(name) ? `\${${name}}` : UNKNOWN), next: at + 1 + name.length };
}

/** The variables of a text that is not a command, such as a JSON block. */
export function expand(text: string, lookup: ShellLookup, depth = 0): string {
  let out = '';
  for (let i = 0; i < text.length && out.length < 64_000;) {
    if (text[i] !== '$') {
      out += text[i];
      i += 1;
      continue;
    }
    const { value, next } = dollar(text, i, lookup, depth);
    out += value;
    i = next;
  }
  return out;
}

/** The end of a double-quoted string, its text unescaped and expanded; `null` when it never closes. */
function doubleQuoted(text: string, from: number, lookup: ShellLookup): { value: string; next: number } | null {
  let value = '';
  for (let i = from; i < text.length;) {
    const char = text[i]!;
    if (char === '"') return { value, next: i + 1 };
    if (char === '\\' && /["\\$`\n]/.test(text[i + 1] ?? '')) {
      if (text[i + 1] !== '\n') value += text[i + 1];
      i += 2;
    } else if (char === '$') {
      const read = dollar(text, i, lookup, 0);
      if (value.length < MAX_WORD) value += read.value;
      i = read.next;
    } else if (char === '`') {
      const end = closing(text, i + 1, '\0', '`');
      value += end === -1 ? char : UNKNOWN;
      i = end === -1 ? i + 1 : end + 1;
    } else {
      value += char;
      i += 1;
    }
  }
  return null;
}

/**
 * The commands of `text`, one after the other: `lookup` is asked as the reading
 * goes, so that a caller can take the assignments into account on the way.
 * `onHereDocument` receives the body of each here-document, not expanded.
 */
export function* shellCommands(
  text: string, lookup: ShellLookup, onHereDocument?: (body: string) => void,
): Generator<ShellCommand> {
  let words: string[] = [];
  let word = '';
  /** A word is being read, even an empty one (`""`). */
  let open = false;
  /** The next word is where a redirection goes. */
  let redirect: 'file' | 'heredoc' | null = null;
  const heredocs: string[] = [];
  let documents = 0;

  const endWord = (): void => {
    if (open) {
      if (redirect === 'heredoc') {
        if ((documents += 1) <= MAX_DOCUMENTS) heredocs.push(word);
      }
      else if (redirect === null) words.push(word.slice(0, MAX_WORD));
      redirect = null;
    }
    word = '';
    open = false;
  };
  const endCommand = (end: string): ShellCommand => {
    endWord();
    redirect = null;
    const command = { words, end };
    words = [];
    return command;
  };

  for (let i = 0; i < text.length;) {
    const char = text[i]!;
    const next = text[i + 1] ?? '';
    if (char === '\\') {
      if (next === '\n') i += 2;
      else if (next === '\r' && text[i + 2] === '\n') i += 3;
      else {
        word += next;
        open = true;
        i += 2;
      }
    } else if (char === "'") {
      const end = text.indexOf("'", i + 1);
      word += end === -1 ? char : text.slice(i + 1, end);
      open = true;
      i = end === -1 ? i + 1 : end + 1;
    } else if (char === '"') {
      const read = doubleQuoted(text, i + 1, lookup);
      word += read ? read.value : char;
      open = true;
      i = read ? read.next : i + 1;
    } else if (char === '$') {
      const read = dollar(text, i, lookup, 0);
      if (word.length < MAX_WORD) word += read.value;
      // An unquoted variable that is empty leaves no word behind.
      open ||= read.value !== '';
      i = read.next;
    } else if (char === '`') {
      const end = closing(text, i + 1, '\0', '`');
      word += end === -1 ? char : UNKNOWN;
      open = true;
      i = end === -1 ? i + 1 : end + 1;
    } else if (char === '#' && !open) {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end;
    } else if (char === '\n') {
      yield endCommand('\n');
      i += 1;
      for (const mark of heredocs.splice(0)) {
        let at = i;
        while (at < text.length) {
          const end = text.indexOf('\n', at);
          const line = text.slice(at, end === -1 ? text.length : end);
          const past = end === -1 ? text.length : end + 1;
          if (line.trim() === mark) {
            onHereDocument?.(text.slice(i, at));
            i = past;
            break;
          }
          at = past;
        }
      }
    } else if (/\s/.test(char)) {
      endWord();
      i += 1;
    } else if (char === '<' && /[A-Za-z]/.test(next) && PLACEHOLDER.test(text.slice(i, i + 80))) {
      const [left] = PLACEHOLDER.exec(text.slice(i, i + 80))!;
      word += left;
      open = true;
      i += left.length;
    } else if (char === '>' || (char === '<' && next !== '(')) {
      // `2>` names a descriptor, not a word.
      if (open && /^\d$/.test(word)) {
        word = '';
        open = false;
      }
      endWord();
      const sign = /^(?:<<<|<<-?|>>|[<>]&|>\||[<>])/.exec(text.slice(i, i + 3))![0];
      redirect = /^<<-?$/.test(sign) ? 'heredoc' : 'file';
      i += sign.length;
    } else if (char === '&' && next === '>') {
      endWord();
      i += 1;
    } else if (/[|&;()]/.test(char) || char === '<') {
      const sign = /^(?:\|\||&&|;;|<\(|.)/.exec(text.slice(i, i + 2))![0];
      yield endCommand(sign);
      i += sign.length;
    } else {
      word += char;
      open = true;
      i += 1;
    }
  }
  yield endCommand('\n');
}
