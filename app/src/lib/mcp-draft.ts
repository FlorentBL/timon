/**
 * A server being added or changed in the window, and what it becomes on the
 * wire. Pure: the paste reader fills it, the forms edit it, the check and the
 * save read it.
 */

export type McpPair = {
  name: string;
  /** Sent before the value and not typed again: `Bearer `. */
  prefix: string;
  value: string;
  secret: boolean;
  /** Asked for in the window, above the advanced settings. */
  ask: boolean;
  /** How the documentation describes the value, when it does (`inputs`). */
  label?: string;
  /** The daemon holds a value: left empty, the mask is sent back and it stays. */
  kept?: boolean;
};

/** A value to type inside the address or an argument, where `token` stands. */
export type McpBlank = {
  token: string;
  label: string;
  /** A folder or a file, asked in words of its own. */
  path?: boolean;
  secret: boolean;
  /** The daemon keeps it in the vault: an argument a flag or a header names. */
  sealed: boolean;
  value: string;
  kept?: boolean;
};

export type McpDraft = {
  name: string;
  type: 'http' | 'stdio';
  url: string;
  command: string;
  args: string[];
  /** Headers of an address, variables of a program. */
  pairs: McpPair[];
  blanks: McpBlank[];
};

export type McpTransportBody =
  | { type: 'http'; url: string; headers: Record<string, string> }
  | { type: 'stdio'; command: string; args: string[]; env: Record<string, string> };

/** What the daemon reads as "keep the stored value". */
export const STORED_MASK = '***';

export const emptyDraft = (type: McpDraft['type'] = 'http'): McpDraft =>
  ({ name: '', type, url: '', command: '', args: [], pairs: [], blanks: [] });

export const emptyPair = (): McpPair => ({ name: '', prefix: '', value: '', secret: false, ask: false });

function fill(text: string, blanks: readonly McpBlank[]): string {
  // Longest first: one token may begin another (`••••` and `••••2`).
  return [...blanks]
    .sort((a, b) => b.token.length - a.token.length)
    .reduce((out, blank) => out.split(blank.token).join(blank.value || (blank.kept ? STORED_MASK : '')), text);
}

export function pairValue(pair: McpPair): string {
  if (!pair.value && pair.kept) return STORED_MASK;
  if (!pair.value) return pair.prefix.trim();
  // A key is often copied along with its scheme (`Bearer sk-…`): never send it twice.
  return pair.value.toLowerCase().startsWith(pair.prefix.toLowerCase()) ? pair.value : pair.prefix + pair.value;
}

export function transportOf(draft: McpDraft): McpTransportBody {
  const pairs = Object.fromEntries(
    draft.pairs.filter((pair) => pair.name.trim()).map((pair) => [pair.name.trim(), pairValue(pair)]),
  );
  if (draft.type === 'http') return { type: 'http', url: fill(draft.url.trim(), draft.blanks), headers: pairs };
  return {
    type: 'stdio',
    command: fill(draft.command.trim(), draft.blanks),
    args: draft.args.map((arg) => fill(arg, draft.blanks)),
    env: pairs,
  };
}

/** The blanks the address or the command still holds: one edited away is not asked any more. */
export function liveBlanks(draft: McpDraft): McpBlank[] {
  const texts = draft.type === 'http' ? [draft.url] : [draft.command, ...draft.args];
  return draft.blanks.filter((blank) => texts.some((text) => text.includes(blank.token)));
}

/** Whether something is still to type before the server can be tried. */
export function isIncomplete(draft: McpDraft): boolean {
  if (draft.type === 'http' ? !draft.url.trim() : !draft.command.trim()) return true;
  return draft.pairs.some((pair) => pair.ask && !pair.value && !pair.kept)
    || liveBlanks(draft).some((blank) => !blank.value && !blank.kept);
}

/** A declaration as the daemon gives it back: secret values read `***`. */
export type StoredTransport =
  | { type: 'http'; url: string; headers?: Record<string, string> }
  | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> };

/**
 * A server the daemon holds, as the window edits it: a masked header or
 * variable is a field left empty that keeps the stored value, and a masked
 * argument a value to type where it stood.
 */
export function draftOfStored(name: string, transport: StoredTransport): McpDraft {
  const map = (transport.type === 'http' ? transport.headers : transport.env) ?? {};
  const pairs = Object.entries(map).map(([key, value]): McpPair => (value === STORED_MASK
    ? { name: key, prefix: '', value: '', secret: true, ask: true, kept: true }
    : { name: key, prefix: '', value, secret: false, ask: false }));
  if (transport.type === 'http') return { ...emptyDraft('http'), name, url: transport.url, pairs };
  const blanks: McpBlank[] = [];
  const stored = transport.args ?? [];
  const args = stored.map((arg, index) => {
    if (!arg.endsWith(STORED_MASK)) return arg;
    const prefix = arg.slice(0, -STORED_MASK.length);
    const named = prefix.replace(/[=:]\s*$/, '') || stored[index - 1] || '';
    const token = blanks.length === 0 ? '••••' : `••••${blanks.length + 1}`;
    blanks.push({ token, label: named.replace(/^-+/, ''), secret: true, sealed: true, value: '', kept: true });
    return prefix + token;
  });
  return { ...emptyDraft('stdio'), name, command: transport.command, args, pairs, blanks };
}

export const ID_PATTERN = /^[a-z0-9._-]+$/;

export function slugOf(name: string): string {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9._]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 64);
}

/** An identifier worked out from the name that no server holds. */
export function freeId(name: string, taken: ReadonlySet<string>): string {
  const base = slugOf(name) || 'server';
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/**
 * A command line as one field shows it, and back. Only what would change the
 * reading is quoted; a backslash stays a backslash, for Windows paths.
 */
export function joinCommandLine(parts: readonly string[]): string {
  return parts.map((part) => {
    if (part !== '' && !/[\s"']/.test(part)) return part;
    if (!part.includes('"')) return `"${part}"`;
    if (!part.includes("'")) return `'${part}'`;
    return `"${part.replace(/"/g, '\\"')}"`;
  }).join(' ');
}

export function splitCommandLine(text: string): string[] {
  const out: string[] = [];
  let word = '';
  let open = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    const next = text[i + 1];
    if (quote) {
      if (char === quote) quote = null;
      else if (quote === '"' && char === '\\' && next === '"' && i + 2 < text.length && !/\s/.test(text[i + 2]!)) {
        word += '"';
        i += 1;
      } else word += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      open = true;
    } else if (/\s/.test(char)) {
      if (open) out.push(word);
      word = '';
      open = false;
    } else if (char === '\\' && (next === '"' || next === "'" || next === ' ') && !/^[A-Za-z]:\\|^\\\\/.test(word)) {
      word += next;
      open = true;
      i += 1;
    } else {
      word += char;
      open = true;
    }
  }
  if (open) out.push(word);
  return out;
}
