/**
 * Approvals Timon remembers itself (TODO #288).
 *
 * An agent that understands a wider Allow lists it on its request (Hermes,
 * `PermissionRequest.scopes`) and keeps it on its side. The claude CLI and the
 * ACP agents do not: claude's permission tool only answers allow or deny, once,
 * and Timon answers an ACP card with `allow_once`. On their cards the card
 * offers `session` and `always` anyway, and Timon keeps the answer: the next
 * request the rule covers is allowed without a card.
 *
 * What a rule covers (decision of 05/12/2026, "Always allow must hold"):
 *  - a shell command: its program and subcommand (`npm test`, `git push`,
 *    `docker compose`, `python`), as claude's own `Bash(npm test:*)` rules do.
 *    A command line of several commands (`&&`, `;`, `|`) is covered only when
 *    each of them is. Never "any command": a shell, `sudo`, `xargs`, a command
 *    substitution or a redirection into a file keep the exact command line;
 *  - a file tool: the folder of the mission's project (any file in it), the
 *    exact file outside it;
 *  - an MCP tool: the tool, whatever its input;
 *  - a web fetch: the domain; any other tool: its exact input.
 * Until 05/12/2026 every rule was the exact call, bound besides to the
 * fingerprint of the scripts it ran: the card came back at every new test file
 * and every edit of a script. Those rules stay valid for the exact call they
 * name. The fingerprint still feeds the card's preview, and still refuses an
 * Allow given to a script rewritten between the card and the click
 * (`script-preview.ts`); it no longer binds a remembered approval.
 *
 * An ACP agent names a call after its kind or its title, so only what can be
 * told otherwise is remembered:
 *  - its shell calls (kind `execute`, read as `Bash`);
 *  - its edits (kind `edit`) and reads (kind `read`), by the files they name;
 *    an edit only inside the project, a read as the folder of the project when
 *    every file is in it, else as the exact files;
 *  - an MCP tool, when the driver matched it to a server of the session
 *    (`backends/acp/mcp-identity.ts`).
 * Anything else could be anything.
 *
 * What this never widens:
 *  - the classifier: an op it refuses never reaches the permission tool, so no
 *    rule can see it. A rule only stands in for the human click that would
 *    have followed a deferral;
 *  - the agent's red list: a tool the agent's config denies is never
 *    auto-allowed, whatever was remembered;
 *  - the people: a rule is keyed by the mission's owner and agent as the
 *    mission row records them, never by what the caller says. One user's
 *    "always" does not open another user's missions on the same agent.
 */
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join, parse, resolve } from 'node:path';
import { loadConfig } from './agent-config.js';
import { missionWriteScope } from './agent.js';
import { isFormCardTool } from './ask-mcp.js';
import { APPROVAL_SCOPES, type ApprovalScope } from './backends/types.js';
import {
  inputCommand, inputCommands, isInside, knownRoots, realOrResolved, shellSegments, writeTargetsOf,
  type ProjectRoot, type WriteScope,
} from './cross-project-writes.js';
import { dbApi, type ApprovalRuleRow } from './db.js';

/** A tool call as a permission request names it. */
export type ApprovalCall = {
  readonly tool_name: string;
  readonly input: unknown;
  /** Set for an ACP agent's request: the call's kind, the files it names and the MCP tool its driver identified. */
  readonly acp?: { readonly kind: string | null; readonly paths: readonly string[]; readonly mcpTool?: string };
};

/** One thing a rule remembers. */
export type ApprovalMotif = {
  /** As stored: `Bash` for any shell tool, `Edit` for any tool that writes a file. */
  readonly tool_name: string;
  /** As shown in the agent's permissions (`npm test:*`, `<folder>/**`), null for a whole MCP tool. */
  readonly command: string | null;
  /** What the stored rule is matched on (hashed). */
  readonly key: string;
  /** Keys of the rules that also cover it (a file of the mission's folder: each of its projects). */
  readonly matches: readonly string[];
};

/** What a remembered approval of a call covers: every motif must be. */
export type ApprovalCoverage = {
  readonly motifs: readonly ApprovalMotif[];
  /** How the card names it: `npm test …`, `Edit(<folder>/**)`, `mcp__x__y`. */
  readonly label: string;
  /** The exact call, as rules written before 05/12/2026 name it (still honoured). */
  readonly legacy: { readonly tool_name: string; readonly key: string } | null;
};

/** What a request is checked against: the mission's folder and projects. */
export type ApprovalGround = {
  readonly cwd: string | null;
  /** The mission's projects, with their folders. */
  readonly projects: readonly ProjectRoot[];
};

/** Tool names that run a shell command, across the CLIs whose cards reach
 *  `requestPermission` (claude's `Bash`, the ACP `execute` kind…). */
const SHELL_TOOLS = new Set(['Bash', 'execute', 'shell', 'exec', 'run_shell_command', 'local_shell']);
/** claude's tools that read or write ONE file, the field naming it, and the rule they share. */
const FILE_TOOLS = new Map([
  ['Edit', { field: 'file_path', rule: 'Edit' }], ['MultiEdit', { field: 'file_path', rule: 'Edit' }],
  ['Write', { field: 'file_path', rule: 'Edit' }], ['NotebookEdit', { field: 'notebook_path', rule: 'Edit' }],
  ['Read', { field: 'file_path', rule: 'Read' }],
]);
const URL_TOOLS = new Set(['WebFetch']);
const MAX_COMMAND_CHARS = 4000;
/** Past this many commands on one line, only the exact line is remembered. */
const MAX_SHELL_PARTS = 10;

/** Programs whose first word picks what they do: the rule keeps it (`git push`, not `git`). */
const SUBCOMMAND_PROGRAMS = new Set([
  'git', 'npm', 'pnpm', 'yarn', 'bun', 'deno', 'npx', 'pnpx', 'bunx', 'docker', 'podman', 'kubectl', 'helm',
  'cargo', 'go', 'rustup', 'pip', 'pip3', 'uv', 'uvx', 'poetry', 'pipenv', 'conda', 'gh', 'glab', 'make', 'gradle',
  'gradlew', 'mvn', 'mvnw', 'dotnet', 'terraform', 'brew', 'apt', 'apt-get', 'timon', 'composer', 'bundle',
  'rails', 'rake', 'mix', 'flutter', 'dart', 'swift', 'nx', 'turbo', 'vercel', 'wrangler', 'firebase', 'aws',
  'gcloud', 'az', 'heroku', 'supabase', 'prisma', 'ng', 'expo', 'systemctl', 'launchctl', 'winget', 'choco',
]);
/** Their subcommands that name a script or a package to run: the rule keeps that too (`npm run build`). */
const RUNNER_SUBCOMMANDS = new Set(['run', 'run-script', 'exec', 'x', 'dlx']);
const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** Programs that run whatever follows them: remembering one would be remembering the shell. */
const NEVER_WIDENED = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'pwsh', 'powershell', 'cmd', 'eval', 'exec', 'source',
  '.', 'sudo', 'doas', 'su', 'runuser', 'env', 'xargs', 'nohup', 'timeout', 'time', 'nice', 'ionice', 'command',
  'builtin', 'watch', 'ssh', 'parallel', 'script', 'unbuffer', 'stdbuf', 'chroot', 'setsid', 'strace', 'nsenter',
  'flock', 'start', 'start-process', 'invoke-expression', 'iex',
]);
/** `find` options that run or delete: such a `find` is not "a find". */
const FIND_ACTIONS = new Set(['-exec', '-execdir', '-ok', '-okdir', '-delete']);
/** Redirections that write no file. */
const NULL_DEVICES = new Set(['/dev/null', 'nul', '$null']);
const BARE_WORD = /^[A-Za-z0-9@][\w@.:+/-]*$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The command a shell call runs, trimmed, or null: none named, fields that
 * disagree (`inputCommand`), or out of bounds. What a grant may cover.
 */
function shellCommand(input: unknown): string | null {
  const command = inputCommand(input)?.text.trim() ?? '';
  return command && command.length <= MAX_COMMAND_CHARS ? command : null;
}

/** The command a shell tool would run, or null for any other tool. */
export function shellCommandOfTool(toolName: string, input: unknown): string | null {
  return SHELL_TOOLS.has(toolName.trim()) ? shellCommand(input) : null;
}

/**
 * Every command line a shell tool's call names, trimmed, whatever their
 * length; none for any other tool. What a refusal must look at: fields that
 * disagree are each checked.
 */
export function shellCommandsOfTool(toolName: string, input: unknown): string[] {
  return SHELL_TOOLS.has(toolName.trim()) ? inputCommands(input).map((c) => c.text.trim()) : [];
}

function programOf(word: string): string {
  const name = word.replace(/\\/g, '/').split('/').pop() ?? word;
  return name.toLowerCase().replace(/\.(exe|cmd|bat|ps1)$/, '');
}

/**
 * What a rule on one command of a line covers: its program, plus the
 * subcommand of a program that has some. Null when it cannot be told without
 * covering more than this command (a program that runs another, a leading
 * variable assignment, a flag where the subcommand goes, a redirection into a
 * file): the exact line is remembered instead.
 */
function commandPrefix(words: readonly string[], redirects: readonly string[]): string | null {
  if (!words.length) return null;
  if (redirects.some((r) => !NULL_DEVICES.has(r.toLowerCase()))) return null;
  const [first, ...args] = words;
  // `VAR=x cmd` changes what `cmd` does (`PATH=`, `LD_PRELOAD=`, `NODE_OPTIONS=`).
  if (!first || /^[A-Za-z_][A-Za-z0-9_]*=/.test(first) || /[$`*?[\]{}~]/.test(first)) return null;
  const program = programOf(first);
  if (!program || NEVER_WIDENED.has(program)) return null;
  if (program === 'find' && args.some((a) => FIND_ACTIONS.has(a))) return null;
  if (!SUBCOMMAND_PROGRAMS.has(program)) return first;
  const sub = args[0];
  if (sub === undefined) return first;
  if (!BARE_WORD.test(sub)) return null;
  if (RUNNERS.has(program) && RUNNER_SUBCOMMANDS.has(sub)) {
    const script = args[1];
    if (script === undefined) return `${first} ${sub}`;
    return BARE_WORD.test(script) ? `${first} ${sub} ${script}` : null;
  }
  return `${first} ${sub}`;
}

/**
 * The program-and-subcommand prefix of each command of a shell line, in
 * order, without repeats. Null when one of them has none, or when the line
 * hides a command the reading cannot see (a substitution, a here-document).
 */
export function shellCommandPrefixes(command: string): string[] | null {
  if (/`|\$\(|<\(|>\(|<<|\r/.test(command)) return null;
  const segments = shellSegments(command);
  if (!segments.length || segments.length > MAX_SHELL_PARTS) return null;
  const prefixes: string[] = [];
  for (const s of segments) {
    const prefix = commandPrefix(s.words, s.redirects);
    if (!prefix) return null;
    if (!prefixes.includes(prefix)) prefixes.push(prefix);
  }
  return prefixes;
}

function filePath(input: unknown, field: string): string | null {
  if (!isRecord(input)) return null;
  const raw = input[field];
  const path = typeof raw === 'string' ? raw.trim() : '';
  return path && path.length <= MAX_COMMAND_CHARS ? path : null;
}

/** `domain:<host>` of an http(s) address; the path and the query are left out,
 *  as in claude's own `WebFetch(domain:…)` rules. */
function fetchDomain(input: unknown): string | null {
  if (!isRecord(input) || typeof input.url !== 'string') return null;
  try {
    const url = new URL(input.url.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.hostname ? `domain:${url.hostname.toLowerCase()}` : null;
  } catch {
    return null;
  }
}

/** The same input always reads the same: keys sorted at every level. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function exactInput(input: unknown): string | null {
  const text = canonicalJson(input ?? {});
  return text.length <= MAX_COMMAND_CHARS ? text : null;
}

/** A motif matched on its exact text: how every rule read before 05/12/2026. */
function exactMotif(toolName: string, command: string): ApprovalMotif {
  return { tool_name: toolName, command, key: command, matches: [command] };
}

/** Keys of the widened motifs start with a NUL: no exact command, path or input can collide with one. */
const widenedKey = (kind: string, value: string): string => `\u0000${kind}\u0000${value}`;

/** A folder that would claim every file of the machine is never "the project". */
function isWholeDisk(dir: string): boolean {
  return parse(dir).root === dir || dir === realOrResolved(homedir());
}

/**
 * The rule that covers a file of the mission's ground: the project whose
 * folder holds it, or the mission's working folder, which works for each of
 * its projects. Null outside of them.
 */
function folderMotif(rule: string, raw: string, ground: ApprovalGround): ApprovalMotif | null {
  if (!isAbsolute(raw) && !ground.cwd) return null;
  const path = realOrResolved(ground.cwd ? resolve(ground.cwd, raw) : raw);
  const holders = ground.projects
    .filter((p) => isInside(p.root, path))
    .sort((a, b) => b.root.length - a.root.length);
  const cwd = ground.cwd ? realOrResolved(ground.cwd) : null;
  const inCwd = cwd !== null && !isWholeDisk(cwd) && isInside(cwd, path);
  const owner = holders[0] ?? (inCwd ? ground.projects.find((p) => isInside(p.root, cwd)) ?? ground.projects[0] : undefined);
  const matches = [
    ...holders.map((p) => widenedKey('project', p.slug)),
    ...(inCwd ? [...ground.projects.map((p) => widenedKey('project', p.slug)), widenedKey('folder', cwd)] : []),
  ];
  if (owner) {
    return { tool_name: rule, command: join(owner.root, '**'), key: widenedKey('project', owner.slug), matches: [...new Set(matches)] };
  }
  return inCwd ? { tool_name: rule, command: join(cwd, '**'), key: widenedKey('folder', cwd), matches: [...new Set(matches)] } : null;
}

function shellCoverage(command: string): ApprovalCoverage {
  const legacy = { tool_name: 'Bash', key: command };
  const prefixes = shellCommandPrefixes(command);
  if (!prefixes) return { motifs: [exactMotif('Bash', command)], label: `Bash(${command})`, legacy };
  const motifs = prefixes.map((p) => {
    const key = widenedKey('prefix', p);
    return { tool_name: 'Bash', command: `${p}:*`, key, matches: [key] };
  });
  return { motifs, label: prefixes.map((p) => `${p} …`).join(', '), legacy };
}

function folderCoverage(motifs: readonly ApprovalMotif[], legacy: ApprovalCoverage['legacy']): ApprovalCoverage {
  const unique = motifs.filter((m, i) => motifs.findIndex((o) => o.key === m.key && o.tool_name === m.tool_name) === i);
  return { motifs: unique, label: unique.map((m) => `${m.tool_name}(${m.command})`).join(', '), legacy };
}

function mcpCoverage(tool: string, legacy: ApprovalCoverage['legacy']): ApprovalCoverage {
  const key = widenedKey('tool', tool);
  return { motifs: [{ tool_name: tool, command: null, key, matches: [key] }], label: tool, legacy };
}

/** What a read's input may hold, lower-cased, besides its paths: none of these names a file or changes one. */
const READ_PATH_FIELDS = new Set(['path', 'file_path', 'filepath', 'absolutepath']);
const READ_OTHER_FIELDS = new Set([
  'startline', 'endline', 'offset', 'limit', 'encoding', 'toolsummary', 'toolaction', 'isskillfile', 'isartifact',
]);

/**
 * The files an ACP read names, in its input and besides it. Null when one
 * cannot be read as a file, or the input holds a field this does not know: it
 * could name another file, run a command or write.
 */
function readPaths(call: ApprovalCall): string[] | null {
  const raw: unknown[] = [...(call.acp?.paths ?? [])];
  const input = call.input ?? {};
  if (!isRecord(input)) return null;
  for (const [field, value] of Object.entries(input)) {
    const name = field.toLowerCase();
    if (READ_PATH_FIELDS.has(name)) raw.push(value);
    else if (!READ_OTHER_FIELDS.has(name)) return null;
  }
  const paths: string[] = [];
  for (const value of raw) {
    const path = typeof value === 'string' ? value.trim() : '';
    // `~` is expanded by the agent, not here, and a URI is no path: neither can be placed.
    // portability: a URI's scheme separator, not a path
    if (!path || path.length > MAX_COMMAND_CHARS || path.startsWith('~') || path.includes('\0') || path.includes('://')) return null;
    paths.push(path);
  }
  return paths.length ? [...new Set(paths)] : null;
}

/**
 * The folder of the project when every file of the read is in it, else the
 * exact files, resolved: a link pointed elsewhere later is another file.
 * `Read` rules never cover a write, nor the reverse.
 */
function acpReadCoverage(call: ApprovalCall, ground: ApprovalGround): ApprovalCoverage | null {
  const paths = readPaths(call);
  if (!paths || !ground.cwd) return null;
  const cwd = ground.cwd;
  const files = paths.map((p) => {
    const path = realOrResolved(resolve(cwd, p));
    return { path, folder: folderMotif('Read', p, ground) };
  });
  const folders = files.flatMap((f) => (f.folder ? [f.folder] : []));
  if (folders.length === files.length) return folderCoverage(folders, null);
  const motifs = files.map(({ path, folder }) => ({
    ...exactMotif('Read', path), matches: [path, ...(folder?.matches ?? [])],
  }));
  return folderCoverage(motifs, null);
}

/** An ACP call: its shell command, its files or its MCP tool, or nothing Timon can remember. */
function acpCoverage(call: ApprovalCall, ground: ApprovalGround | null): ApprovalCoverage | null {
  const tool = call.tool_name.trim();
  const mcp = call.acp?.mcpTool;
  if (mcp) {
    const kind = call.acp?.kind ?? null;
    // The driver never identifies another kind: checked again, a rule is at stake.
    return (kind === null || kind === 'other') && mcp.startsWith('mcp__') ? mcpCoverage(mcp, null) : null;
  }
  if (call.acp?.kind === 'read') {
    // A read titled like an MCP call contradicts itself.
    return ground && !/^(?:Run mcp_|mcp_|MCP Tool\b)/.test(tool) ? acpReadCoverage(call, ground) : null;
  }
  if (call.acp?.kind === 'execute' && tool === 'Bash') {
    const command = shellCommand(call.input);
    return command ? shellCoverage(command) : null;
  }
  if (call.acp?.kind !== 'edit' || !ground?.cwd) return null;
  const paths = [...new Set([
    ...call.acp.paths.map((p) => p.trim()).filter((p) => p && p.length <= MAX_COMMAND_CHARS),
    ...writeTargetsOf('edit', call.input, ground.cwd),
  ])];
  if (!paths.length) return null;
  const motifs: ApprovalMotif[] = [];
  for (const p of paths) {
    const motif = folderMotif('Edit', p, ground);
    // An ACP edit outside the project has no exact form to fall back on: its name is a title.
    if (!motif) return null;
    motifs.push(motif);
  }
  return folderCoverage(motifs, null);
}

/**
 * What a remembered approval of this call covers, or null when none can be
 * offered: a form (`ask_user`) is answered, not approved, and a call whose
 * command, file or address cannot be read would be remembered as "any".
 */
export function approvalCoverage(call: ApprovalCall, ground: ApprovalGround | null = null): ApprovalCoverage | null {
  const tool = call.tool_name.trim();
  if (!tool || tool === 'ask_user' || isFormCardTool(tool)) return null;
  if (call.acp) return acpCoverage(call, ground);
  if (SHELL_TOOLS.has(tool)) {
    const command = shellCommand(call.input);
    if (!command) return null;
    const coverage = shellCoverage(command);
    return { ...coverage, legacy: { tool_name: tool, key: command } };
  }
  const file = FILE_TOOLS.get(tool);
  if (file) {
    const path = filePath(call.input, file.field);
    if (!path) return null;
    const legacy = { tool_name: tool, key: path };
    const motif = ground ? folderMotif(file.rule, path, ground) : null;
    return motif
      ? folderCoverage([motif], legacy)
      : { motifs: [exactMotif(tool, path)], label: `${tool}(${path})`, legacy };
  }
  if (tool.startsWith('mcp__')) {
    const legacyKey = exactInput(call.input);
    return mcpCoverage(tool, legacyKey ? { tool_name: tool, key: legacyKey } : null);
  }
  const command = URL_TOOLS.has(tool) ? fetchDomain(call.input) : exactInput(call.input);
  return command ? { motifs: [exactMotif(tool, command)], label: `${tool}(${command})`, legacy: { tool_name: tool, key: command } } : null;
}

function keyHash(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** Owner and agent of a mission, from its row. No owner = nobody to remember for. */
function missionKey(missionId: string): { owner: string; agent: string } | null {
  const m = dbApi.getMission(missionId);
  return m?.owner_user_id ? { owner: m.owner_user_id, agent: m.agent_name } : null;
}

/** The mission's folder and the folders of its projects, as the write guard reads them. */
export function approvalGroundOf(scope: WriteScope | null): ApprovalGround | null {
  if (!scope) return null;
  const roots = knownRoots();
  const cwd = scope.cwd ? realOrResolved(scope.cwd) : null;
  const cwdProject = cwd
    ? roots.filter((r) => isInside(r.root, cwd)).sort((a, b) => b.root.length - a.root.length)[0]?.slug ?? null
    : null;
  const slugs = new Set([...scope.projects, ...(cwdProject ? [cwdProject] : [])]);
  return { cwd: scope.cwd, projects: roots.filter((r) => slugs.has(r.slug)) };
}

function missionGround(missionId: string): ApprovalGround | null {
  try {
    return approvalGroundOf(missionWriteScope(missionId));
  } catch {
    return null;
  }
}

/** Whether the agent's red list names one of these tools, alone or with a pattern,
 *  or an MCP tool's whole server. An unreadable config counts as a refusal: fail closed. */
function deniedByAgent(agent: string, toolNames: readonly string[]): boolean {
  try {
    const denied = loadConfig(agent).disallowed_tools ?? [];
    const mcpRules = parsedRules(denied).filter((rule) => rule.raw.startsWith('mcp__'));
    return toolNames.some((tool) => denied.some((entry) => entry === tool || entry.startsWith(`${tool}(`))
      || (tool.startsWith('mcp__') && mcpRules.some((rule) => mcpRuleCovers(rule.raw, tool))));
  } catch {
    return true;
  }
}

/* ── The agent's own grants and refusals, on an ACP call ─────────────────── */

/**
 * An agent's `allowed_tools` and `disallowed_tools`, as the spawn resolves
 * them (its config, its skills' grants, the mission's `extra_allowed_tools`).
 * claude, copilot and pi hand them to their CLI; an ACP agent knows nothing of
 * them, so Timon applies them itself to the calls such an agent asks about.
 */
export type AgentToolRules = { readonly allowed: readonly string[]; readonly disallowed: readonly string[] };

/** The rule that settles an ACP call, or null when none does. */
export type AgentRuleMatch = { readonly decision: 'allow' | 'deny'; readonly rule: string };

/** claude's shell tools: on Windows, an ACP agent runs its commands through PowerShell. */
const SHELL_RULE_TOOLS = new Set(['Bash', 'PowerShell']);
/** Bare rules that name every call of an ACP kind. With a path or a domain, they say what an ACP call cannot be matched on. */
const KIND_RULES = new Map([
  ['Edit', ['edit', 'delete', 'move']], ['Write', ['edit', 'delete', 'move']], ['MultiEdit', ['edit', 'delete', 'move']],
  ['NotebookEdit', ['edit', 'delete', 'move']], ['Read', ['read']], ['WebFetch', ['fetch']],
]);
/** ACP kinds a call of an MCP tool can never be: a title that looks like a tool's name is not one there. */
const NOT_MCP_KINDS = new Set(['execute', 'edit', 'delete', 'move']);
/** Words that run the next one as the command: a refusal looks past them. */
const RUN_PREFIXES = new Set([
  'env', 'exec', 'command', 'builtin', 'nohup', 'time', 'nice', 'sudo', 'doas', 'call', 'start', 'start-process',
  'invoke-expression', 'iex',
]);

function parseToolRule(raw: string): { tool: string; spec: string | null } | null {
  const match = /^([A-Za-z][\w-]*)(?:\(([\s\S]*)\))?$/.exec(raw.trim());
  return match?.[1] ? { tool: match[1], spec: match[2]?.trim() ?? null } : null;
}

/** A program as a grant names it: case and Windows extension left out, its path kept (`./git` is not `git`). */
function grantedProgram(word: string): string {
  return word.toLowerCase().replace(/\.(exe|cmd|bat|ps1|com)$/, '');
}

type ShellSide = 'allow' | 'deny';

/** One command of a line as a rule reads it: its words, the program normalised. */
function commandText(words: readonly string[], side: ShellSide): string {
  const [first, ...rest] = words;
  if (first === undefined) return '';
  // A refusal also catches the program reached by its path (`/bin/rm`, `C:\…\git.exe`).
  return [side === 'deny' ? programOf(first) : grantedProgram(first), ...rest].join(' ');
}

/**
 * Whether one shell rule's specifier covers one command, with claude's
 * meaning: none, `*` or `:*` is any command; `git commit:*` and
 * `git commit *` are that command followed by anything or nothing; any other
 * `*` stands for any text; anything else is that command exactly. A grant
 * holds at a word's end (`git commit:*` is not `git commitx`); a refusal is
 * wider, a mere prefix.
 */
function shellRuleCovers(spec: string | null, words: readonly string[], side: ShellSide): boolean {
  if (spec === null || spec === '*' || spec === ':*' || spec === '') return true;
  const prefix = spec.endsWith(':*') ? spec.slice(0, -2) : spec.endsWith(' *') ? spec.slice(0, -2) : null;
  const ruleSegments = shellSegments(prefix ?? spec);
  const ruleWords = ruleSegments.length === 1 ? ruleSegments[0]!.words : null;
  if (!ruleWords?.length) return false;
  // A refusal ignores case throughout: Windows reads `-Recurse` as `-recurse`.
  const text = side === 'deny' ? commandText(words, side).toLowerCase() : commandText(words, side);
  const ruleText = side === 'deny' ? commandText(ruleWords, side).toLowerCase() : commandText(ruleWords, side);
  if (ruleText.includes('*')) {
    const pattern = ruleText.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    const tail = prefix === null ? '' : side === 'allow' ? '(?: .*)?' : '.*';
    return new RegExp(`^${pattern}${tail}$`, 's').test(text);
  }
  if (prefix === null) return text === ruleText;
  return side === 'deny' ? text.startsWith(ruleText) : text === ruleText || text.startsWith(`${ruleText} `);
}

/** A command stripped of the leading assignments and launchers that run what follows. */
function strippedOfLaunchers(words: readonly string[]): string[] {
  let i = 0;
  while (i < words.length) {
    const w = words[i]!;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w) || RUN_PREFIXES.has(programOf(w)) || (i > 0 && w.startsWith('-'))) i += 1;
    else break;
  }
  return words.slice(i);
}

/**
 * The commands an ACP shell call may run: `all`, every line its input names
 * and its title (agy titles it with the command), for a refusal; `run`, the
 * one a grant may cover: its input's when it names a single one, its title
 * when it names none, null when its fields disagree or the line is out of
 * bounds.
 */
function acpShellCommands(call: ApprovalCall): { all: string[]; run: string | null } {
  const named = inputCommands(call.input).map((c) => c.text.trim());
  const title = call.tool_name.trim();
  const fromTitle = title && title !== 'Bash' && title.length <= MAX_COMMAND_CHARS ? title : null;
  const all = [...new Set([...named.filter((c) => c.length <= MAX_COMMAND_CHARS), ...(fromTitle ? [fromTitle] : [])])];
  const run = named.length ? shellCommand(call.input) : fromTitle;
  return { all, run };
}

/** Every command a line may run, substitutions included: a refusal must see each of them. */
function commandsToRefuse(command: string): string[][] {
  const opened = command.replace(/\$\(|<\(|>\(|`/g, ' ; ');
  // Read a second time with Windows separators kept: the shell reading takes `\` for an escape.
  const readings = opened.includes('\\') ? [opened, opened.replace(/\\/g, '/')] : [opened];
  return readings.flatMap((line) => shellSegments(line)).flatMap((s) => {
    const stripped = strippedOfLaunchers(s.words);
    return stripped.length && stripped.length !== s.words.length ? [s.words, stripped] : [s.words];
  }).filter((w) => w.length > 0);
}

/**
 * The commands of a line a grant may cover, null when one hides from the
 * reading (a substitution, a here-document, a redirection into a file, too
 * many commands): such a line keeps its card, whatever the grants say.
 */
function commandsToGrant(command: string): string[][] | null {
  if (/`|\$\(|<\(|>\(|<<|\r/.test(command)) return null;
  const segments = shellSegments(command);
  if (!segments.length || segments.length > MAX_SHELL_PARTS) return null;
  if (segments.some((s) => s.redirects.some((r) => !NULL_DEVICES.has(r.toLowerCase())))) return null;
  return segments.map((s) => s.words);
}

type ParsedRule = { raw: string; tool: string; spec: string | null };

function parsedRules(rules: readonly string[]): ParsedRule[] {
  return rules.flatMap((raw) => {
    if (typeof raw !== 'string') return [];
    // An MCP server's name may hold characters a tool's name does not (`.`).
    if (raw.trim().startsWith('mcp__')) return [{ raw: raw.trim(), tool: raw.trim(), spec: null }];
    const parsed = parseToolRule(raw);
    return parsed ? [{ raw: raw.trim(), ...parsed }] : [];
  });
}

/**
 * The names an MCP tool may reach Timon under, from its `mcp__<server>__<tool>`
 * rule: claude's own form, `server/tool`, `mcp_server.tool` and
 * `mcp_server_tool`, as ACP agents title such a call. A whole server
 * (`mcp__srv__*`, `mcp__srv`) is the prefixes that cannot reach another
 * server's tools (`mcp_srv_` would also cover `mcp_srv_ask_x`).
 */
function mcpRuleCovers(rule: string, name: string): boolean {
  const body = rule.slice('mcp__'.length);
  const cut = body.indexOf('__');
  const server = cut < 0 ? body : body.slice(0, cut);
  const tool = cut < 0 ? '*' : body.slice(cut + 2);
  if (!server || server.includes('*')) return rule === 'mcp__*' && /^mcp_/.test(name);
  if (tool === '*' || tool === '') {
    // portability: an MCP tool's name as an agent writes it, not a path
    return [`mcp__${server}__`, `${server}/`, `mcp_${server}.`].some((p) => name.startsWith(p) && name.length > p.length);
  }
  // portability: an MCP tool's name as an agent writes it, not a path
  return [`mcp__${server}__${tool}`, `${server}/${tool}`, `mcp_${server}.${tool}`, `mcp_${server}_${tool}`].includes(name);
}

/**
 * Whether the agent's red list refuses `mcp__<server>__<tool>`, read as the refusal of its call is: the tool by
 * its name, its whole server (`mcp__srv`, `mcp__srv__*`) or every MCP tool (`mcp__*`).
 */
export function mcpToolDenied(disallowed: readonly string[], server: string, tool: string): boolean {
  const name = `mcp__${server}__${tool}`;
  return parsedRules(disallowed).some((rule) => rule.raw.startsWith('mcp__') && mcpRuleCovers(rule.raw, name));
}

/** An MCP server's or tool's name as agy's input gives it. A `__` in a server would let it pass for another. */
const MCP_SERVER_PART = /^(?!.*__)[\w.-]+$/;
const MCP_TOOL_PART = /^[\w.-]+$/;

/** A string field of `input` by its name, whatever its case (agy says `ServerName`). */
function stringField(input: unknown, name: string): string | null {
  if (!isRecord(input)) return null;
  for (const [key, value] of Object.entries(input)) {
    if (key.toLowerCase() === name && typeof value === 'string') return value.trim();
  }
  return null;
}

/**
 * The names an ACP agent's MCP call goes by: its title, as is; agy's
 * `Run mcp_<server>_<tool>` without its verb; and for agy's
 * `MCP Tool <tool>`, claude's own `mcp__<server>__<tool>` built from the
 * `ServerName` and `ToolName` its input carries, which say where the server
 * ends (`timon` against `timon_ask`) when the title cannot.
 */
function mcpCallNames(call: ApprovalCall): string[] {
  const title = call.tool_name.trim();
  const names = [title];
  const run = /^Run (mcp_\S+)$/.exec(title);
  if (run?.[1]) names.push(run[1]);
  if (/^MCP Tool\b/.test(title)) {
    const server = stringField(call.input, 'servername');
    const tool = stringField(call.input, 'toolname');
    if (server && tool && MCP_SERVER_PART.test(server) && MCP_TOOL_PART.test(tool)) names.push(`mcp__${server}__${tool}`);
  }
  return names;
}

/** Whether one rule names every call of this ACP kind, or this MCP tool. */
function toolRuleCovers(rule: ParsedRule, call: ApprovalCall): boolean {
  const kind = call.acp?.kind ?? null;
  if (rule.raw.startsWith('mcp__')) {
    return !NOT_MCP_KINDS.has(kind ?? '') && mcpCallNames(call).some((name) => mcpRuleCovers(rule.raw, name));
  }
  const kinds = KIND_RULES.get(rule.tool);
  return kinds !== undefined && (rule.spec === null || rule.spec === '*') && kind !== null && kinds.includes(kind);
}

/**
 * What the agent's own rules say of a call its ACP agent asks about: a
 * refusal wins over any grant; a grant covers a command line only when each
 * of its commands is covered (claude's reading); null leaves the call to the
 * mode and the card, as before.
 *
 * Only the calls an ACP agent names by their kind are matched: its shell
 * commands (`Bash(...)`, `PowerShell(...)`, by the command line it gives or
 * the title it puts on it), its MCP tools (`mcp__<server>__<tool>`), and for a
 * refusal, a bare `Edit`, `Read` or `WebFetch`.
 */
export function agentRuleMatch(rules: AgentToolRules, call: ApprovalCall): AgentRuleMatch | null {
  if (!call.acp) return null;
  const denied = parsedRules(rules.disallowed);
  const allowed = parsedRules(rules.allowed);
  if (call.acp.kind === 'execute') {
    const commands = acpShellCommands(call);
    const shellDenied = denied.filter((r) => SHELL_RULE_TOOLS.has(r.tool));
    for (const rule of shellDenied) {
      if (rule.spec === null || rule.spec === '*') return { decision: 'deny', rule: rule.raw };
      if (commands.all.some((c) => commandsToRefuse(c).some((words) => shellRuleCovers(rule.spec, words, 'deny')))) {
        return { decision: 'deny', rule: rule.raw };
      }
    }
    const command = commands.run;
    const parts = command === null ? null : commandsToGrant(command);
    if (!parts) return null;
    const shellAllowed = allowed.filter((r) => SHELL_RULE_TOOLS.has(r.tool));
    const used: string[] = [];
    for (const words of parts) {
      const rule = shellAllowed.find((r) => shellRuleCovers(r.spec, words, 'allow'));
      if (!rule) return null;
      if (!used.includes(rule.raw)) used.push(rule.raw);
    }
    return { decision: 'allow', rule: used.join(', ') };
  }
  // The tool the driver identified is refused under its canonical name too, whatever the title says.
  const identified = call.acp.mcpTool;
  const refusal = denied.find((r) => toolRuleCovers(r, call)
    || (identified !== undefined && r.raw.startsWith('mcp__') && mcpRuleCovers(r.raw, identified)));
  if (refusal) return { decision: 'deny', rule: refusal.raw };
  // A grant opens an MCP tool only: an edit stays for the mode and the guards on folders.
  const grant = allowed.find((r) => r.raw.startsWith('mcp__') && toolRuleCovers(r, call));
  return grant ? { decision: 'allow', rule: grant.raw } : null;
}

/** Neither the tool asked for nor the rule it would be stored under is on the red list. */
function rememberable(agent: string, call: ApprovalCall, coverage: ApprovalCoverage): boolean {
  return !deniedByAgent(agent, [...new Set([call.tool_name.trim(), ...coverage.motifs.map((m) => m.tool_name)])]);
}

/** What the card offers and says it covers, or null when Timon cannot remember this call. */
export function rememberableCoverage(missionId: string, call: ApprovalCall): { scopes: readonly ApprovalScope[]; label: string } | null {
  const key = missionKey(missionId);
  if (!key) return null;
  const coverage = approvalCoverage(call, missionGround(missionId));
  if (!coverage || !rememberable(key.agent, call, coverage)) return null;
  return { scopes: APPROVAL_SCOPES, label: coverage.label };
}

type RuleKey = { missionId: string; ownerUserId: string; agent: string };

function ruleFor(where: RuleKey, toolName: string, keys: readonly string[]): ApprovalRuleRow | null {
  for (const k of keys) {
    const row = dbApi.findApprovalRule({ ...where, toolName, commandHash: keyHash(k) });
    if (row) return row;
  }
  return null;
}

/** The remembered approval that answers this request, if any. */
export function findApproval(missionId: string, call: ApprovalCall): ApprovalRuleRow | null {
  const key = missionKey(missionId);
  if (!key) return null;
  const coverage = approvalCoverage(call, missionGround(missionId));
  if (!coverage || !rememberable(key.agent, call, coverage)) return null;
  const where = { missionId, ownerUserId: key.owner, agent: key.agent };
  // A rule written before 05/12/2026 names the exact call: it still answers it.
  const legacy = coverage.legacy ? ruleFor(where, coverage.legacy.tool_name, [coverage.legacy.key]) : null;
  if (legacy) return legacy;
  let first: ApprovalRuleRow | null = null;
  for (const motif of coverage.motifs) {
    const row = ruleFor(where, motif.tool_name, motif.matches);
    if (!row) return null;
    first ??= row;
  }
  return first;
}

/** Keeps a wider Allow the human just gave; null when it cannot be kept. */
export function rememberApproval(missionId: string, call: ApprovalCall, scope: ApprovalScope): ApprovalRuleRow | null {
  const key = missionKey(missionId);
  if (!key) return null;
  const coverage = approvalCoverage(call, missionGround(missionId));
  if (!coverage) return null;
  const where = { missionId, ownerUserId: key.owner, agent: key.agent };
  let first: ApprovalRuleRow | null = null;
  for (const motif of coverage.motifs) {
    const existing = ruleFor(where, motif.tool_name, motif.matches);
    // Already covered at least as widely: a second row would only be a duplicate to revoke.
    const row = existing && (existing.scope === 'always' || scope === 'session')
      ? existing
      : dbApi.insertApprovalRule({
        id: randomUUID(),
        scope,
        owner_user_id: key.owner,
        agent: key.agent,
        mission_id: scope === 'session' ? missionId : null,
        tool_name: motif.tool_name,
        command: motif.command,
        command_hash: keyHash(motif.key),
        content_state: null,
      });
    first ??= row;
  }
  return first;
}

export type AlwaysApproval = {
  id: string;
  tool_name: string;
  command: string | null;
  owner_user_id: string;
  created_at: number;
};

/** The `always` approvals of an agent, as the permissions tab shows them. */
export function listAlwaysApprovals(agent: string, ownerUserId: string | null): AlwaysApproval[] {
  return dbApi.listAlwaysApprovalRules(agent, ownerUserId).map((r) => ({
    id: r.id, tool_name: r.tool_name, command: r.command, owner_user_id: r.owner_user_id, created_at: r.created_at,
  }));
}

export function revokeApproval(id: string, agent: string, ownerUserId: string | null): boolean {
  return dbApi.deleteApprovalRule(id, agent, ownerUserId);
}
