/**
 * Reads what a service's documentation hands out — an address, a command line,
 * `claude mcp add` / `codex mcp add`, a `curl` call, or a JSON block — into the
 * servers it describes. A plain text reader: nothing is sent, run or fetched.
 * `curl … | sh` describes no server by itself: `readInstallScript` says which
 * script to read, `mcp-script.ts` reads it.
 */
import { splitCommandLine, type McpBlank, type McpDraft, type McpPair } from './mcp-draft';
import { shellCommands, UNKNOWN } from './shell-words';

// ── Credentials ────────────────────────────────────────────────────────

/*
 * The daemon's own reading of which flag or header names a credential
 * (`orchestrator/src/mcp-arg-secrets.ts`): what it recognises goes to the vault.
 */
const SECRET_WORDS = new Set([
  'key', 'apikey', 'token', 'secret', 'password', 'passwd', 'pwd', 'passphrase',
  'credential', 'credentials', 'bearer', 'auth', 'authorization', 'cookie', 'pat',
]);
const SECRET_ENDING = /(?:token|secret|password|apikey)$/;
const NOT_SECRET_LAST = new Set([
  'file', 'path', 'dir', 'type', 'mode', 'url', 'uri', 'endpoint', 'name', 'id',
  'env', 'var', 'header', 'length', 'ttl', 'expiry', 'expires', 'store', 'cmd', 'command',
]);

export function namesSecret(name: string): boolean {
  const words = name.replace(/^-+/, '').toLowerCase().split(/[-_.]/).filter(Boolean);
  if (!words.length || words[0] === 'no') return false;
  if (NOT_SECRET_LAST.has(words[words.length - 1]!)) return false;
  return words.some((word) => SECRET_WORDS.has(word) || SECRET_ENDING.test(word));
}

const KEY_SHAPE = /^(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}|^gh[pousr]_[A-Za-z0-9]{8,}|^github_pat_|^xox[abposr]-|^AIza[A-Za-z0-9_-]{16,}|^eyJ[A-Za-z0-9_-]{8,}\.|^[a-z]{2,5}_(?:live|test)_[A-Za-z0-9]{8,}/;
/** A long run of mixed letters and digits: what an opaque key looks like, not a word or a path. */
const OPAQUE = /^(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}$/;
const URL_CREDENTIALS = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]*:([^/\s@]+)@/i;

function looksLikeKey(value: string): boolean {
  return KEY_SHAPE.test(value) || OPAQUE.test(value) || URL_CREDENTIALS.test(value);
}

const WHOLE_PLACEHOLDER = /^(?:<[^<>]*>|\[[^\]]*\]|\{\{?[^{}]*\}?\}|\$\{[^}]*\}|\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%|\.{3,}|…|[x*•X]{3,})$/;
const PLACEHOLDER_WORD = /^your|(?:^|[^a-z])(?:your|votre|changeme|change[_-]me|replace[_-]?(?:me|with)|insert|paste|placeholder)(?:[^a-z]|$)|^my[_-](?:api|key|token|secret)|[_-]here$|x{4,}|\.{3}$|…|<[^<>]+>/i;

/** A value the documentation left for the reader to replace. */
export function isPlaceholder(value: string): boolean {
  const text = value.trim();
  return text === '' || WHOLE_PLACEHOLDER.test(text) || PLACEHOLDER_WORD.test(text);
}

/** Placeholders standing inside an address or an argument. */
const INSIDE = /<[^<>\s]+(?: [^<>\s]+)*>|\$\{[^}]*\}|\{\{[^{}]*\}\}|\{[A-Za-z_][A-Za-z0-9_-]*\}|(?<![A-Za-z0-9])(?:YOUR|MY)[_-][A-Z0-9_-]*[A-Z0-9]|(?<![A-Za-z0-9])your[_-](?:[a-z]+[_-])*(?:key|token|secret|id)(?![A-Za-z0-9])|\/path\/to(?:\/[^\s"',:]*)?|[A-Za-z]:\\path\\to(?:\\[^\s"',:]*)?|\/Users\/(?:username|you|your[_-]?name)(?:\/[^\s"',:]*)?|[A-Za-z]:\\Users\\(?:username|you|YourName|your[_-]?name)(?:\\[^\s"',:]*)?/g;

const ACRONYMS: Record<string, string> = { api: 'API', url: 'URL', id: 'ID', uri: 'URI' };

/** `METEO_API_KEY` or `<your-api-key>` in words a person reads. */
export function humanLabel(name: string): string {
  const words = name.replace(/[<>{}$%[\]]/g, ' ').replace(/^input:/, '')
    .split(/[\s_\-.:]+/).filter(Boolean)
    .filter((word, index) => !(index === 0 && /^(your|my|votre|insert|paste)$/i.test(word)))
    .map((word) => ACRONYMS[word.toLowerCase()] ?? word.toLowerCase());
  if (words.length === 0) return '';
  const label = words.join(' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

// ── Names ──────────────────────────────────────────────────────────────

/** A name a person reads, from a package, an image, a host or a key. */
export function niceName(raw: string): string {
  const text = raw.replace(/^@[^/]+\//, '').replace(/(.)@[\w.^~*-]+$/, '$1')
    .replace(/^(?:mcp[-_]server[-_]|server[-_]|mcp[-_])/i, '')
    .replace(/(?:[-_]mcp[-_]server|[-_]mcp|[-_]server)$/i, '')
    .replace(/[-_.]+/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

function nameOfUrl(url: string): string {
  try {
    const { hostname } = new URL(url.replace(INSIDE, 'x'));
    if (/^(localhost|[\d.]+|\[.*\])$/.test(hostname)) return 'Local';
    const labels = hostname.split('.').filter((label) => !/^(mcp|api|www|sse|server)$/.test(label));
    return niceName(labels[0] ?? hostname);
  } catch {
    return '';
  }
}

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const programName = (command: string): string => baseName(command).replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();

/** The command a shell wrapper runs: `cmd /c npx …` runs `npx`. */
function unwrap(command: string, args: readonly string[]): { program: string; rest: string[] } {
  if (programName(command) === 'cmd' && /^\/[ck]$/i.test(args[0] ?? '') && args[1]) {
    return { program: programName(args[1]), rest: args.slice(2) };
  }
  return { program: programName(command), rest: [...args] };
}

/** `docker run`'s options that take the next argument. */
const DOCKER_VALUED = new Set([
  '-e', '--env', '-v', '--volume', '-p', '--publish', '--name', '--network', '--mount', '--env-file', '-w', '--workdir', '-u', '--user', '--entrypoint', '--platform',
]);

function nameOfProgram(command: string, args: readonly string[]): string {
  const { program, rest } = unwrap(command, args);
  if (program === 'docker' || program === 'podman') {
    for (let i = rest.indexOf('run') + 1; i < rest.length; i += 1) {
      const arg = rest[i]!;
      if (DOCKER_VALUED.has(arg)) i += 1;
      else if (!arg.startsWith('-')) return niceName(baseName(arg).replace(/:[\w.-]+$/, ''));
    }
    return '';
  }
  if (program === 'node' || program === 'deno' || program === 'bun') {
    const script = rest.find((arg) => !arg.startsWith('-') && arg !== 'run');
    if (script && /[\\/]/.test(script) && !script.startsWith('npm:') && !script.startsWith('@')) {
      const parts = script.split(/[\\/]/).filter((part) => part && !/^(dist|build|src|lib|bin|out|index\.\w+|main\.\w+|server\.\w+)$/i.test(part));
      return niceName((parts.pop() ?? '').replace(/\.\w+$/, ''));
    }
    return niceName((script ?? program).replace(/^npm:/, ''));
  }
  const python = program.startsWith('python');
  if (python && rest.includes('-m')) return niceName((rest[rest.indexOf('-m') + 1] ?? '').split('.')[0]!);
  if (program === 'uv') {
    const run = rest.indexOf('run');
    return niceName(rest.slice(run + 1).filter((arg) => !arg.startsWith('-')).pop() ?? '');
  }
  if (['npx', 'bunx', 'pnpm', 'yarn', 'uvx', 'pipx'].includes(program)) {
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!;
      if (arg === '--from' || arg === '--with' || arg === '--python') i += 1;
      else if (!arg.startsWith('-') && arg !== 'dlx' && arg !== 'exec' && arg !== 'run') {
        // A bridge to an address is named after the address.
        const address = arg === 'mcp-remote' ? rest.slice(i + 1).find((next) => /^https?:\/\//.test(next)) : undefined;
        return address ? nameOfUrl(address) : niceName(baseName(arg));
      }
    }
    return '';
  }
  return niceName(program);
}

// ── A server from its parts ────────────────────────────────────────────

/** Tokens stand for values typed apart; numbered so each is its own. */
function tokens(): () => string {
  let n = 0;
  return () => {
    n += 1;
    return n === 1 ? '••••' : `••••${n}`;
  };
}

const AUTH_SCHEME = /^(Bearer|Basic|Token|ApiKey|Api-Key)\s+/i;

/** A header or a variable: asked for when left open, hidden when a real key was pasted. */
function pairOf(name: string, raw: string, inputs: ReadonlyMap<string, string>): McpPair {
  const scheme = AUTH_SCHEME.exec(raw);
  // `Bearer` alone, or `Bearer <token>`: the scheme stays, the rest is the value.
  const prefix = scheme ? `${scheme[1]} ` : /^(Bearer|Basic|Token)$/i.test(raw.trim()) ? `${raw.trim()} ` : '';
  const value = scheme ? raw.slice(scheme[0].length) : prefix ? '' : raw;
  const described = /^\$\{input:([^}]+)\}$/.exec(value.trim());
  if (isPlaceholder(value)) {
    const label = described ? inputs.get(described[1]!) : undefined;
    // An identifier or a folder left to fill is typed in clear; anything else may be a key.
    const secret = !/(?:^|[_-])(id|url|uri|path|dir|directory|host|region|org|team|workspace|name)$/i.test(name);
    return { name, prefix, value: '', secret, ask: true, ...(label ? { label } : {}) };
  }
  const secret = namesSecret(name) || looksLikeKey(value);
  return { name, prefix, value, secret, ask: secret };
}

type Raw =
  | { type: 'http'; url: string; headers: [string, string][]; name?: string }
  | { type: 'stdio'; command: string; args: string[]; env: [string, string][]; name?: string };

function httpDraft(raw: Extract<Raw, { type: 'http' }>, inputs: ReadonlyMap<string, string>): McpDraft {
  const next = tokens();
  const blanks: McpBlank[] = [];
  let url = raw.url.trim().replace(INSIDE, (found) => {
    const token = next();
    blanks.push({ token, label: humanLabel(found), secret: namesSecret(found.replace(/[<>{}$]/g, '')), sealed: false, value: '' });
    return token;
  });
  // A key pasted into the query or the user info of the address.
  url = url.replace(/([?&]([A-Za-z0-9_.-]+)=)([^&#•]+)/g, (whole, head: string, key: string, value: string) => {
    if (!namesSecret(key) && !looksLikeKey(value)) return whole;
    const token = next();
    blanks.push({ token, label: humanLabel(key), secret: true, sealed: false, value: isPlaceholder(value) ? '' : value });
    return head + token;
  });
  const password = URL_CREDENTIALS.exec(url);
  if (password && !password[1]!.startsWith('••••')) {
    const token = next();
    blanks.push({ token, label: 'Password', secret: true, sealed: false, value: isPlaceholder(password[1]!) ? '' : password[1]! });
    url = url.replace(`:${password[1]}@`, `:${token}@`);
  }
  return {
    name: niceName(raw.name ?? '') || nameOfUrl(raw.url),
    type: 'http',
    url,
    command: '',
    args: [],
    pairs: raw.headers.map(([name, value]) => pairOf(name, value, inputs)),
    blanks,
  };
}

const ARG_FLAG = /^--?[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** Where a flag or a header says the argument carries a credential, as the daemon reads it. */
function argSpot(args: readonly string[], i: number): { prefix: string; label: string } | null {
  const arg = args[i]!;
  const joined = /^(--?[A-Za-z0-9][A-Za-z0-9_.-]*=)([\s\S]*)$/.exec(arg);
  if (joined) return namesSecret(joined[1]!.slice(0, -1)) ? { prefix: joined[1]!, label: joined[1]!.slice(0, -1) } : null;
  const header = /^([A-Za-z][A-Za-z0-9-]*):([ \t]*(?:(?:Bearer|Basic|Token)[ \t]+)?)([\s\S]*)$/.exec(arg);
  if (header && !arg.startsWith('-') && namesSecret(header[1]!)) return { prefix: `${header[1]}:${header[2]}`, label: header[1]! };
  const flag = i > 0 ? args[i - 1]! : '';
  if (ARG_FLAG.test(flag) && namesSecret(flag) && !arg.startsWith('-')) return { prefix: '', label: flag };
  return null;
}

function stdioDraft(raw: Extract<Raw, { type: 'stdio' }>, inputs: ReadonlyMap<string, string>): McpDraft {
  const next = tokens();
  const blanks: McpBlank[] = [];
  const env = new Map(raw.env);
  const args = [...raw.args];
  const { program } = unwrap(raw.command, raw.args);

  if (program === 'docker' || program === 'podman') {
    // `-e NAME=value` is moved to the variables, where the value is sealed.
    for (let i = 0; i < args.length - 1; i += 1) {
      if (args[i] !== '-e' && args[i] !== '--env') continue;
      const passed = /^([A-Za-z_][A-Za-z0-9_]*)(?:=([\s\S]*))?$/.exec(args[i + 1]!);
      if (!passed) continue;
      const [, name, value] = passed;
      if (value !== undefined) {
        if (!env.has(name!) || isPlaceholder(env.get(name!)!)) env.set(name!, value);
        args[i + 1] = name!;
      } else if (!env.has(name!)) env.set(name!, '');
    }
  }

  const shown = args.map((arg, i) => {
    const spot = argSpot(args, i);
    if (spot) {
      const value = arg.slice(spot.prefix.length);
      const token = next();
      blanks.push({ token, label: humanLabel(spot.label), secret: true, sealed: true, value: isPlaceholder(value) ? '' : value });
      return spot.prefix + token;
    }
    const password = URL_CREDENTIALS.exec(arg);
    if (password) {
      const token = next();
      blanks.push({ token, label: 'Password', secret: true, sealed: false, value: isPlaceholder(password[1]!) ? '' : password[1]! });
      return arg.replace(`:${password[1]}@`, `:${token}@`);
    }
    return arg.replace(INSIDE, (found) => {
      const token = next();
      const path = /[\\/]/.test(found);
      blanks.push({ token, label: path ? '' : humanLabel(found), ...(path ? { path: true } : {}), secret: !path && namesSecret(found.replace(/[<>{}$]/g, '')), sealed: false, value: '' });
      return token;
    });
  });

  return {
    name: niceName(raw.name ?? '') || nameOfProgram(raw.command, raw.args),
    type: 'stdio',
    url: '',
    command: raw.command,
    args: shown,
    pairs: [...env].map(([name, value]) => pairOf(name, value, inputs)),
    blanks,
  };
}

const draftOf = (raw: Raw, inputs: ReadonlyMap<string, string> = new Map()): McpDraft =>
  raw.type === 'http' ? httpDraft(raw, inputs) : stdioDraft(raw, inputs);

// ── JSON ───────────────────────────────────────────────────────────────

/** Comments and trailing commas, which documentation snippets often carry. */
function relaxJson(text: string): string {
  return text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, string: string | undefined) => string ?? '')
    .replace(/("(?:\\.|[^"\\])*")|,(\s*[}\]])/g, (_, string: string | undefined, end: string | undefined) => string ?? end ?? '');
}

function parseJson(text: string): unknown {
  const body = relaxJson(text).trim().replace(/,\s*$/, '');
  for (const candidate of [body, `{${body}}`]) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch { /* the next shape */ }
  }
  return undefined;
}

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): [string, string][] => isObj(value)
  ? Object.entries(value).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v)).map(([k, v]) => [k, String(v)])
  : [];
const urlOf = (entry: Obj): string | null => {
  const url = entry.url ?? entry.serverUrl ?? entry.httpUrl;
  return typeof url === 'string' ? url : null;
};
// Not a type guard: a refused object is still an object, read as a map of servers.
const isEntry = (value: Obj): boolean => urlOf(value) !== null || typeof value.command === 'string';

function rawOfEntry(entry: Obj, name?: string): Raw | null {
  const url = urlOf(entry);
  if (url !== null) {
    return /^https?:\/\//i.test(url) ? { type: 'http', url, headers: strings(entry.headers), name } : null;
  }
  if (typeof entry.command !== 'string' || !entry.command.trim()) return null;
  let command = entry.command.trim();
  let args = Array.isArray(entry.args) ? entry.args.filter((a): a is string | number => typeof a === 'string' || typeof a === 'number').map(String) : [];
  // Some snippets write the whole line in `command`.
  if (args.length === 0 && /\s/.test(command) && !/^([A-Za-z]:\\|\/)[^"]*\.\w+$/.test(command)) {
    [command, ...args] = splitCommandLine(command) as [string, ...string[]];
  }
  return { type: 'stdio', command, args, env: strings(entry.env), name };
}

export function readJson(text: string): McpDraft[] {
  const parsed = parseJson(text);
  if (!isObj(parsed)) return [];
  const nested = isObj(parsed.mcp) ? parsed.mcp : parsed;
  const declared = Array.isArray(nested.inputs) ? nested.inputs : Array.isArray(parsed.inputs) ? parsed.inputs : [];
  const inputs = new Map<string, string>();
  for (const input of declared) {
    if (isObj(input) && typeof input.id === 'string' && typeof input.description === 'string') inputs.set(input.id, input.description.slice(0, 80));
  }
  if (isEntry(nested)) {
    const raw = rawOfEntry(nested, typeof nested.name === 'string' ? nested.name : undefined);
    return raw ? [draftOf(raw, inputs)] : [];
  }
  const map = [nested.mcpServers, nested.servers, parsed.mcpServers, nested].find(isObj) ?? {};
  return Object.entries(map).flatMap(([name, entry]) => {
    const raw = isObj(entry) && isEntry(entry) ? rawOfEntry(entry, name) : null;
    return raw ? [draftOf(raw, inputs)] : [];
  });
}

// ── Command lines ──────────────────────────────────────────────────────

const RUNNERS = new Set([
  'npx', 'bunx', 'bun', 'pnpm', 'yarn', 'uvx', 'uv', 'pipx', 'node', 'deno', 'python', 'python3', 'py',
  'docker', 'podman', 'cmd', 'dotnet', 'java', 'go',
]);

function looksLikeProgram(command: string): boolean {
  if (RUNNERS.has(programName(command))) return true;
  if (/^(\.{0,2}\/|~\/|[A-Za-z]:\\|%[A-Za-z_]+%\\)/.test(command)) return true;
  return /(^|[-_])mcp([-_]|$)/i.test(command);
}

const OPTION_VALUED = new Set([
  '-s', '--scope', '-t', '--transport', '-e', '--env', '-H', '--header', '--url',
  '--callback-port', '--client-id', '--bearer-token-env-var', '--timeout', '--startup-timeout-sec', '--trust',
]);
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/;

function headerPair(text: string): [string, string] | null {
  const found = /^([^:\s]+)\s*:\s*([\s\S]*)$/.exec(text);
  return found ? [found[1]!, found[2]!] : null;
}

/** `claude mcp add …`, `claude mcp add-json …`, `codex mcp add …`. */
function readMcpAdd(words: string[]): Raw | McpDraft[] | null {
  if (words[2] === 'add-json') {
    const rest = words.slice(3).filter((word, i, all) => !word.startsWith('-') && !OPTION_VALUED.has(all[i - 1] ?? ''));
    const entry = rest[1] ? parseJson(rest[1]) : undefined;
    const raw = isObj(entry) && isEntry(entry) ? rawOfEntry(entry, rest[0]) : null;
    return raw;
  }
  if (words[2] !== 'add') return null;
  const env: [string, string][] = [];
  const headers: [string, string][] = [];
  let name: string | null = null;
  let url: string | null = null;
  let program: string[] = [];
  const rest = words.slice(3);
  for (let i = 0; i < rest.length; i += 1) {
    const word = rest[i]!;
    if (word === '--') {
      program = rest.slice(i + 1);
      break;
    }
    if (word.startsWith('-')) {
      const joined = /^(--[a-z-]+)=([\s\S]*)$/.exec(word);
      const flag = joined ? joined[1]! : word;
      if (!OPTION_VALUED.has(flag)) continue;
      const value = joined ? joined[2]! : rest[++i] ?? '';
      if (flag === '-e' || flag === '--env') {
        const pair = ASSIGNMENT.exec(value);
        if (pair) env.push([pair[1]!, pair[2]!]);
        // `-e A=1 B=2`: the option takes every assignment that follows.
        while (!joined && ASSIGNMENT.test(rest[i + 1] ?? '')) {
          const more = ASSIGNMENT.exec(rest[++i]!)!;
          env.push([more[1]!, more[2]!]);
        }
      } else if (flag === '-H' || flag === '--header') {
        const header = headerPair(value);
        if (header) headers.push(header);
      } else if (flag === '--url') url = value;
      else if (flag === '--bearer-token-env-var') headers.push(['Authorization', `Bearer <${value}>`]);
      continue;
    }
    if (name === null) name = word;
    else if (/^https?:\/\//i.test(word) && url === null) url = word;
    else {
      program = rest.slice(i);
      break;
    }
  }
  if (name === null) return null;
  if (url !== null) return { type: 'http', url, headers, name };
  if (program.length === 0) return null;
  return { type: 'stdio', command: program[0]!, args: program.slice(1), env, name };
}

/** The server a command declares or starts, from its words. */
export function readCommand(typed: readonly string[]): McpDraft[] {
  let words = [...typed];
  if ((words[0] === 'claude' || words[0] === 'codex') && words[1] === 'mcp') {
    const read = readMcpAdd(words);
    if (Array.isArray(read)) return read;
    return read ? [draftOf(read)] : [];
  }
  if (words.length === 1 && /^https?:\/\//i.test(words[0]!)) return [draftOf({ type: 'http', url: words[0]!, headers: [] })];
  const env: [string, string][] = [];
  if (words[0] === 'env') words = words.slice(1);
  while (ASSIGNMENT.test(words[0] ?? '')) {
    const pair = ASSIGNMENT.exec(words.shift()!)!;
    env.push([pair[1]!, pair[2]!]);
  }
  const command = words[0];
  if (!command || !looksLikeProgram(command)) return [];
  return [draftOf({ type: 'stdio', command, args: words.slice(1), env })];
}

/** The lines of a shell snippet, continuations joined, prompts and comments gone. */
function commandLines(text: string): string[] {
  const joined = text.replace(/[ \t]*(?:\\|\^|`)\r?\n[ \t]*/g, ' ');
  const lines: string[] = [];
  for (const raw of joined.split(/\r?\n/)) {
    const line = raw.trim().replace(/^(?:\$|>|PS>)\s+/, '');
    if (!line || line.startsWith('#') || line.startsWith('```')) continue;
    // An option or an indented word goes on with the line above.
    if (lines.length && (line.startsWith('-') || /^\s{2,}/.test(raw))) lines[lines.length - 1] += ` ${line}`;
    else lines.push(line);
  }
  return lines;
}

// ── curl ───────────────────────────────────────────────────────────────

const nothingSet = (): undefined => undefined;

/** The options that take the next word: a `curl` or `wget` letter, or a long name. */
const CURL_LETTERS = 'AbcCdDeEFHKmoPQrtTuUwxXyYz';
const WGET_LETTERS = 'aeioOPQtTUw';
const FETCH_VALUED = new Set([
  'header', 'url', 'request', 'data', 'data-raw', 'data-binary', 'data-ascii', 'data-urlencode', 'json', 'form', 'form-string',
  'user', 'oauth2-bearer', 'cookie', 'cookie-jar', 'user-agent', 'referer', 'output', 'output-dir', 'output-document', 'output-file',
  'write-out', 'config', 'max-time', 'connect-timeout', 'retry', 'retry-delay', 'retry-max-time', 'max-redirs', 'limit-rate',
  'proxy', 'proxy-user', 'noproxy', 'cacert', 'capath', 'cert', 'cert-type', 'key', 'key-type', 'pass', 'pinnedpubkey', 'ciphers',
  'tls-max', 'proto', 'proto-default', 'proto-redir', 'resolve', 'connect-to', 'interface', 'dns-servers', 'doh-url', 'unix-socket',
  'range', 'upload-file', 'timeout', 'tries', 'http-user', 'http-password', 'post-data',
]);
/** What the MCP client writes itself. */
const PROTOCOL_HEADER = /^(?:content-type|content-length|accept|accept-encoding|connection|host|user-agent|mcp-.*)$/i;

type Fetched = {
  url: string | null;
  /** An address written without its scheme, as many install lines do. */
  bare: string | null;
  headers: [string, string][];
  /** A body is sent: the address is an API, not a file. */
  body: boolean;
  /** The password of `-u`, which only travels encoded. */
  secrets: string[];
};

const basic = (user: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(user)));

function readFetch(words: readonly string[]): Fetched {
  const letters = programName(words[0] ?? '') === 'wget' ? WGET_LETTERS : CURL_LETTERS;
  const out: Fetched = { url: null, bare: null, headers: [], body: false, secrets: [] };
  const address = (word: string): void => {
    if (/^https?:\/\//i.test(word)) out.url ??= word;
    else if (/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/\S*)?$/.test(word)) out.bare ??= `https://${word}`;
  };
  const take = (option: string, value: string): void => {
    if (option === 'url') address(value);
    else if (option === 'H' || option === 'header') {
      const header = headerPair(value);
      if (header && !PROTOCOL_HEADER.test(header[0])) out.headers.push(header);
    } else if (option === 'u' || option === 'user') {
      const password = value.slice(value.indexOf(':') + 1);
      const open = isPlaceholder(password) || isPlaceholder(value);
      if (!open) out.secrets.push(password);
      out.headers.push(['Authorization', `Basic ${open ? '' : basic(value)}`]);
    } else if (option === 'oauth2-bearer') out.headers.push(['Authorization', `Bearer ${value}`]);
    else if ((option === 'b' || option === 'cookie') && value.includes('=')) out.headers.push(['Cookie', value]);
    else if (/^(?:d|F|data.*|json|form.*|post-data)$/.test(option)) out.body = true;
  };
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i]!;
    const long = /^--([A-Za-z0-9][A-Za-z0-9-]*)(?:=([\s\S]*))?$/.exec(word);
    if (long) {
      if (FETCH_VALUED.has(long[1]!)) take(long[1]!, long[2] ?? words[i += 1] ?? '');
    } else if (/^-[^-]/.test(word)) {
      // `-fsSLo file`, `-XPOST`: letters run together, the first that takes a value takes the rest.
      const at = [...word].findIndex((letter, index) => index > 0 && letters.includes(letter));
      if (at !== -1) take(word[at]!, word.slice(at + 1) || (words[i += 1] ?? ''));
    } else address(word);
  }
  return out;
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash']);
const isShell = (word: string | undefined): boolean => SHELLS.has(programName(word ?? ''));
const isFetch = (word: string | undefined): boolean => ['curl', 'wget'].includes(programName(word ?? ''));

/** A pasted command as one shell text: continuations joined, cmd and PowerShell ones included, prompts gone. */
const pastedShell = (body: string): string => body
  .replace(/[ \t]*(?:\\|\^|`)\r?\n[ \t]*/g, ' ')
  .replace(/\r?\n[ \t]*(?=--?[A-Za-z])/g, ' ')
  .replace(/^[ \t]*(?:\$|>|PS>)[ \t]+/gm, '');

const known = (word: string): string => word.split(UNKNOWN).join('<value>');

/** `curl https://…/mcp -H "…"`, one or several; what follows a pipe only reads the answer. */
function readCurls(body: string): { drafts: McpDraft[]; secrets: string[] } {
  const drafts: McpDraft[] = [];
  const secrets: string[] = [];
  let piped = false;
  for (const { words, end } of shellCommands(pastedShell(body), nothingSet)) {
    if (words.length > 0) {
      const { url, headers, secrets: typed } = readFetch(words.map(known));
      // An answer handed to an interpreter is a program, not a server.
      if (piped ? /^(?:node|deno|bun|python\d?|perl|ruby|php|tar|pwsh)$/.test(programName(words[0]!)) : !isFetch(words[0]) || !url) {
        return { drafts: [], secrets };
      }
      if (!piped && url) {
        drafts.push(draftOf({ type: 'http', url, headers }));
        secrets.push(...typed);
      }
    }
    piped = end === '|';
  }
  return { drafts, secrets };
}

// ── Install scripts ────────────────────────────────────────────────────

/** `curl … | sh`: a script to read, which may declare a server. */
export type InstallScript = {
  /** All the daemon is given: never the arguments, never a key. */
  url: string;
  host: string;
  /** What the script is started with, for its variables. */
  args: string[];
  env: Record<string, string>;
  /** The keys pasted along with it, to mask. */
  secrets: string[];
  /** Why the address is not to be downloaded: not https, or a key stands in it. */
  blocked: 'plain' | 'key' | null;
};

/** `sudo -E`, `env`, `A=1`: what stands before the program, its variables kept. */
export function unprefixed(typed: readonly string[], env: Record<string, string> = {}): string[] {
  const words = [...typed];
  while (words.length > 0) {
    const pair = ASSIGNMENT.exec(words[0]!);
    if (pair) env[pair[1]!] = pair[2]!;
    else if (words[0] === 'sudo') while (words[1]?.startsWith('-')) words.splice(1, 1);
    else if (!['env', 'export', 'command', 'exec', 'time'].includes(words[0]!)) break;
    words.shift();
  }
  return words;
}

/** The arguments of a script read from the standard input: `sh -s -- --key …`. */
function pipedArgs(words: readonly string[]): string[] {
  let i = 1;
  while (i < words.length && /^-[A-Za-z]*$/.test(words[i]!)) {
    i += 1;
    if (words[i - 1]!.includes('s')) break;
  }
  return words.slice(words[i] === '--' ? i + 1 : i);
}

/** The arguments of a script given as a file: `sh install.sh --key …`. */
function fileArgs(words: readonly string[]): string[] {
  const file = words.findIndex((word, index) => index > 0 && !word.startsWith('-'));
  return file === -1 ? [] : words.slice(file + 1);
}

function urlSecrets(address: string): string[] {
  const secrets: string[] = [];
  const authority = /^https?:\/\/([^/@?#]+)@/i.exec(address)?.[1];
  if (authority) secrets.push(authority);
  for (const [, key, value] of address.matchAll(/[?&]([^=&#]+)=([^&#]+)/g)) {
    if (namesSecret(key!) || looksLikeKey(value!)) secrets.push(value!);
  }
  // Not any long run of letters and digits: a commit in a path is one.
  return [...secrets, ...address.split(/[/?#]/).filter((part) => KEY_SHAPE.test(part))];
}

/** The flags of a command and the value each was given. */
export function flagValues(args: readonly string[]): [string, string][] {
  return args.flatMap((arg, i): [string, string][] => {
    const joined = /^(--?[A-Za-z][\w.-]*)=([\s\S]*)$/.exec(arg);
    if (joined) return [[joined[1]!, joined[2]!]];
    const value = args[i + 1];
    return ARG_FLAG.test(arg) && value !== undefined && !value.startsWith('-') ? [[arg, value]] : [];
  });
}

/** The script a pasted line downloads and runs; `null` when it does not. */
export function readInstallScript(text: string): InstallScript | null {
  const body = bodyOf(text);
  if (!body || body.length > 64_000 || !/(?:^|[^\w-])(?:curl|wget)(?:\.exe)?\s/i.test(body)) return null;
  const source = pastedShell(body);
  const env: Record<string, string> = {};
  let fetched: Fetched | null = null;
  let args: string[] | null = null;

  // `sh -c "$(curl …)" "" --key …` and `eval "$(curl …)"`: the first word after the script is its name.
  const inline = /^(?:sudo\s+(?:-\w+\s+)*)?(?:(?:\S*\/)?(?:ba|z|da|k|a)?sh\s+(?:-[a-z]+\s+)*-[a-z]*c|eval)\s+["']?(?:\$\(|`)\s*((?:curl|wget)\s[^()`]*)[)`]["']?([^\n;|&]*)/.exec(source);
  if (inline) {
    const [first] = shellCommands(inline[1]!, nothingSet);
    const [rest] = shellCommands(inline[2]!, nothingSet);
    fetched = readFetch(first!.words.map(known));
    args = rest!.words[0] !== undefined && /^(?:--$|[^-]|$)/.test(rest!.words[0]) ? rest!.words.slice(1) : rest!.words;
  } else {
    const commands = [...shellCommands(source, nothingSet)];
    let before = '';
    for (const [i, { words: typed, end }] of commands.entries()) {
      const words = unprefixed(typed, env);
      if (!fetched) {
        if (isFetch(words[0])) {
          fetched = readFetch(words.map(known));
          // `bash <(curl …) --key …`
          if (before === '<(') args = commands[i + 1]?.words ?? [];
        } else if (words.length > 0 && !(end === '<(' && (isShell(words[0]) || words[0] === '.' || words[0] === 'source'))
          && !/^(?:cd|mkdir|set)$/.test(words[0]!)) return null;
      } else if (!args && isShell(words[0])) {
        args = before === '|' ? pipedArgs(words) : fileArgs(words);
      } else if (!args && words[0]?.startsWith('./')) {
        args = words.slice(1);
      }
      if (args) break;
      before = end;
    }
    // Downloaded and not run on the same line, but a script all the same.
    if (fetched && !args && !fetched.body && fetched.headers.length === 0 && /^https?:\/\/[^?#]+\.sh(?:[?#]|$)/i.test(fetched.url ?? '')) args = [];
  }
  const address = (fetched?.url ?? fetched?.bare)?.replace(/#.*$/, '');
  if (!fetched || !args || !address || /[<>{}$]/.test(address) || !URL.canParse(address)) return null;

  const inAddress = urlSecrets(address);
  const secrets = [
    ...inAddress,
    ...fetched.secrets,
    ...fetched.headers.map(([name, value]) => pairOf(name, value, new Map())).filter((pair) => pair.secret).map((pair) => pair.value),
    ...flagValues(args).filter(([flag, value]) => namesSecret(flag) || looksLikeKey(value)).map(([, value]) => value),
    ...args.filter((arg) => !arg.startsWith('-') && looksLikeKey(arg)),
    ...Object.entries(env).filter(([name, value]) => namesSecret(name) || looksLikeKey(value)).map(([, value]) => value),
  ].filter((value) => !isPlaceholder(value) && !value.includes(UNKNOWN));
  const { host, protocol } = new URL(address);
  return { url: address, host, args, env, secrets, blocked: protocol !== 'https:' ? 'plain' : inAddress.length > 0 ? 'key' : null };
}

// ── The pasted text ────────────────────────────────────────────────────

const bodyOf = (text: string): string => text.trim().replace(/^```[\w-]*\s*\n?/, '').replace(/\n?```$/, '').trim();

/** The servers the text describes; none when it is not recognised. */
export function readMcpPaste(text: string): McpDraft[] {
  const body = bodyOf(text);
  if (!body || body.length > 64_000) return [];
  if (body.startsWith('{') || /^"[^"\n]+"\s*:\s*\{/.test(body)) return readJson(body);
  if (readInstallScript(body)) return [];
  if (CURL.test(body)) return readCurls(body).drafts;
  const drafts = commandLines(body).map((line) => readCommand(splitCommandLine(line)));
  // One line not understood: the whole text is not, rather than half of it.
  return drafts.every((found) => found.length > 0) ? drafts.flat() : [];
}

const CURL = /^(?:(?:\$|>|PS>)\s+)?curl(?:\.exe)?\s/i;

/** Every key the text carries in clear, an install script's own arguments included. */
function secretsOfPaste(text: string): string[] {
  const body = bodyOf(text);
  const install = readInstallScript(body);
  if (install) return install.secrets;
  return [...secretsOf(readMcpPaste(body)), ...(CURL.test(body) ? readCurls(body).secrets : [])];
}

// ── Keys pasted in clear ───────────────────────────────────────────────

const MARK = '••••••';
/** The i-th hidden value, told apart by an invisible tail. */
const maskOf = (i: number): string => MARK + '\u2063'.repeat(i);

export function restorePaste(shown: string, kept: readonly string[]): string {
  let out = shown;
  for (let i = kept.length - 1; i >= 0; i -= 1) out = out.split(maskOf(i)).join(kept[i]!);
  return out;
}

export function secretsOf(drafts: readonly McpDraft[]): string[] {
  return drafts.flatMap((draft) => [
    ...draft.pairs.filter((pair) => pair.secret && pair.value).map((pair) => pair.value),
    ...draft.blanks.filter((blank) => blank.secret && blank.value).map((blank) => blank.value),
  ]);
}

/**
 * The text as the field shows it, every real key taken out, and what was taken,
 * so the next reading of the shown text still finds it.
 */
export function redactPaste(shown: string, kept: readonly string[]): { shown: string; kept: string[] } {
  const full = restorePaste(shown, kept);
  const next = [...kept];
  for (const secret of secretsOfPaste(full)) {
    // Too short to be told apart from the text around it.
    if (secret.length >= 4 && !next.includes(secret)) next.push(secret);
  }
  let out = full;
  // Longest first: a key may contain another.
  for (const { value, i } of next.map((value, i) => ({ value, i })).sort((a, b) => b.value.length - a.value.length)) {
    out = out.split(value).join(maskOf(i)).split(JSON.stringify(value).slice(1, -1)).join(maskOf(i));
  }
  return { shown: out, kept: next };
}
