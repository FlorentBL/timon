/**
 * Looks for the MCP server an install script declares, in its text: `claude mcp
 * add`, `codex mcp add`, a `mcpServers` block, or a server started with `npx`.
 * Nothing is run: the simple variables of the script are worked out by reading,
 * from its assignments and from what the person pasted after it (`--key …`).
 * What is left open is asked for, as with any other paste.
 */
import type { McpDraft } from './mcp-draft';
import { flagValues, readCommand, readJson, unprefixed, type InstallScript } from './mcp-paste';
import { expand, shellCommands, UNKNOWN, type ShellCommand, type ShellLookup } from './shell-words';

const MAX_VALUE = 1_000;
const MAX_FOUND = 20;

const ASSIGNED = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/;
const DECLARES = new Set(['export', 'local', 'readonly', 'declare', 'typeset']);
/** What opens and closes a block: an assignment inside one may not be made. */
const OPENS = new Set(['if', 'case', 'for', 'while', 'until', 'select', '{']);
const CLOSES = new Set(['fi', 'esac', 'done', '}']);
const LEADS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '}', 'fi', 'done', 'esac']);

/** `--key) KEY="$2"` and `--key=*) KEY="${1#*=}"`: which variable an option fills. */
const OPTION_ARM = /(?:^|[\s;(|])((?:["']?-[\w-]+(?:=\*)?["']?[ \t]*\|[ \t]*){0,6}["']?-[\w-]+["']?(?:=\*)?["']?)\)\s*(?:shift\s*;?\s*)?([A-Za-z_]\w*)=["']?\$(?:[12]\b|\{[12][^}\n]{0,40}\})/g;

/** The values the pasted line gives: by the script's own options, else by the option's name. */
function givenValues(script: string, install: InstallScript): Map<string, string> {
  const flags = flagValues(install.args).filter(([, value]) => value.length <= MAX_VALUE);
  const given = new Map(Object.entries(install.env));
  for (const [flag, value] of flags) {
    const name = flag.replace(/^-+/, '').replace(/[-.]/g, '_');
    if (name.length > 1) given.set(name.toUpperCase(), value).set(name, value);
  }
  for (const [, arm, variable] of script.matchAll(OPTION_ARM)) {
    const options = arm!.split('|').map((option) => option.replace(/["'\s]|=\*/g, ''));
    const value = flags.find(([flag]) => options.includes(flag))?.[1];
    if (value !== undefined) given.set(variable!, value);
  }
  return given;
}

type Reading = { commands: ShellCommand[]; documents: string[]; variables: Map<string, string> };

/**
 * One pass over the script. `later` holds what a former pass found: a function
 * is often written above the variables it uses.
 */
function readThrough(script: string, install: InstallScript, given: ReadonlyMap<string, string>, later: ReadonlyMap<string, string>): Reading {
  const variables = new Map<string, string>();
  const commands: ShellCommand[] = [];
  const documents: string[] = [];
  let depth = 0;
  const lookup: ShellLookup = (name) => {
    if (/^[1-9]$/.test(name)) {
      const arg = depth === 0 ? install.args[Number(name) - 1] : undefined;
      return arg?.startsWith('-') ? undefined : arg;
    }
    return given.get(name) ?? variables.get(name) ?? later.get(name) ?? (name === 'HOME' ? '~' : undefined);
  };
  for (const { words: typed, end } of shellCommands(script, lookup, (body) => documents.push(body))) {
    let words = typed;
    while (LEADS.has(words[0] ?? '') || OPENS.has(words[0] ?? '')) {
      if (OPENS.has(words[0]!)) depth += 1;
      if (CLOSES.has(words[0]!)) depth = Math.max(0, depth - 1);
      // `for x in …`, `case … in`: the rest is not a command.
      words = words[0] === 'for' || words[0] === 'case' || words[0] === 'select' ? [] : words.slice(1);
    }
    if (words.length === 0) continue;
    const pairs = (DECLARES.has(words[0]!) ? words.slice(1).filter((word) => !word.startsWith('-')) : words).map((word) => ASSIGNED.exec(word));
    if (pairs.length > 0 && pairs.every((pair) => pair !== null)) {
      for (const [, name, value] of pairs as RegExpExecArray[]) {
        if (value!.includes(UNKNOWN) || value!.length > MAX_VALUE) continue;
        // Inside a block, only what nothing set yet: the plain case comes first.
        if (depth === 0 || !variables.get(name!)) variables.set(name!, value!);
      }
      continue;
    }
    commands.push({ words, end });
  }
  return { commands, documents, variables };
}

/** The JSON object that starts at `from`, or `null`. */
function objectAt(text: string, from: number): string | null {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < Math.min(text.length, from + 20_000); i += 1) {
    const char = text[i];
    if (char === '\\') i += 1;
    else if (char === '"') quoted = !quoted;
    else if (!quoted && char === '{') depth += 1;
    else if (!quoted && char === '}' && (depth -= 1) === 0) return text.slice(from, i + 1);
  }
  return null;
}

/** The `mcpServers` blocks a script writes, in a here-document or a string. */
function blocks(script: string, lookup: ShellLookup): McpDraft[] {
  return [...script.matchAll(/(\\?)"mcpServers\\?"\s{0,20}:\s{0,20}(?=\{)/g)].slice(0, MAX_FOUND).flatMap((found) => {
    const from = found.index + found[0].length;
    const escaped = found[1] === '\\';
    // Inside a double-quoted string every quote is escaped once more.
    const map = objectAt(escaped ? script.slice(from, from + 20_000).replace(/\\(["\\$`])/g, '$1') : script, escaped ? 0 : from);
    if (!map) return [];
    const inJson: ShellLookup = (name) => {
      const value = lookup(name);
      return value === undefined ? undefined : JSON.stringify(value).slice(1, -1);
    };
    return readJson(`{"mcpServers":${expand(map, inJson).split(UNKNOWN).join('<value>')}}`);
  });
}

const base = (word: string): string => word.split('/').pop()!;

/** `claude mcp add …`, wherever the program is; its output does not matter. */
function declaration(words: readonly string[]): McpDraft[] {
  const program = base(words[0] ?? '');
  if ((program !== 'claude' && program !== 'codex') || words[1] !== 'mcp') return [];
  return readCommand([program, ...words.slice(1)]);
}

const INSTALLS = /^(?:install|add|setup|init|login|configure|uninstall|remove)$|(?:^|[/-])(?:add|install|installer|setup)(?:[-@]|$)/;

/** A server started with `npx`, told from a tool the script merely uses. */
function npxServer(words: readonly string[]): McpDraft[] {
  if (words[0] !== 'npx' || !words.some((word) => /(?:^|[^a-z])mcp(?:[^a-z]|$)/i.test(word))) return [];
  return words.slice(1).some((word) => INSTALLS.test(word)) ? [] : readCommand(words);
}

/** A server that hands its work to a shell is not offered: its text would be the script again. */
const usable = (draft: McpDraft): boolean => draft.type === 'http'
  ? URL.canParse(draft.url) && !draft.url.includes(UNKNOWN)
  : !/[$<\uE000]/.test(draft.command) && !/^(?:.*[\\/])?(?:sh|bash|zsh|dash|ksh|ash|cmd|powershell|pwsh)(?:\.exe)?$/i.test(draft.command);

const same = (draft: McpDraft): string => JSON.stringify([draft.type, draft.url.replace(/\/$/, ''), draft.command, draft.args]);
const filled = (draft: McpDraft): number => [...draft.pairs, ...draft.blanks].filter((field) => field.value).length;

/** One server is often declared for several tools: kept once, where it is the most complete. */
function distinct(drafts: readonly McpDraft[]): McpDraft[] {
  const kept = new Map<string, McpDraft>();
  for (const draft of drafts) {
    const other = kept.get(same(draft));
    if (!other || filled(draft) > filled(other)) kept.set(same(draft), draft);
  }
  return [...kept.values()].slice(0, MAX_FOUND);
}

/** The only key pasted goes to the only one asked for, whatever the script calls it. */
function withPastedKey(draft: McpDraft, install: InstallScript): McpDraft {
  const [key, ...others] = new Set(install.secrets);
  const asked = [...draft.pairs, ...draft.blanks].filter((field) => field.secret && !field.value);
  if (key === undefined || others.length > 0 || asked.length !== 1) return draft;
  const fill = <T extends object>(field: T): T => (field === asked[0] ? { ...field, value: key } : field);
  return { ...draft, pairs: draft.pairs.map(fill), blanks: draft.blanks.map(fill) };
}

/** The servers `script` declares, once started as the person pasted it; none when it is not readable. */
export function readMcpScript(text: string, install: InstallScript): McpDraft[] {
  const script = text.replace(/\r\n?/g, '\n');
  const given = givenValues(script, install);
  const first = readThrough(script, install, given, new Map());
  const { commands, documents, variables } = readThrough(script, install, given, first.variables);
  const lookup: ShellLookup = (name) => given.get(name) ?? variables.get(name);

  /** Commands as words, what only a run would tell left to be asked for. */
  const lines = (list: readonly ShellCommand[]): string[][] => list
    .map(({ words }) => unprefixed(words.filter((word) => word !== UNKNOWN).map((word) => word.split(UNKNOWN).join('<value>'))));
  /** What the script tells the person to run, when it does not run it itself. */
  const told = (): string[][] => [
    ...lines(commands).filter((words) => words[0] === 'echo' || words[0] === 'printf').map((words) => words.slice(1).join(' ')),
    ...documents,
  ].filter((said) => /\bmcp add/.test(said)).slice(0, MAX_FOUND)
    .flatMap((said) => lines([...shellCommands(said.replace(/\\n/g, '\n'), lookup)]));

  const run = lines(commands);
  const finders: (() => McpDraft[])[] = [
    () => [...run.flatMap(declaration), ...blocks(script, lookup)],
    () => told().flatMap(declaration),
    () => run.flatMap(npxServer),
  ];
  for (const find of finders) {
    const drafts = distinct(find().filter(usable));
    if (drafts.length > 0) return drafts.map((draft) => withPastedKey(draft, install));
  }
  return [];
}
