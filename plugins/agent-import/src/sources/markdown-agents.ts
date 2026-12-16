/**
 * Source adapter for agent files written in Markdown: one `.md` per agent, a
 * YAML front matter (`name`, `description`, `model`…) and a body that is the
 * agent's instructions. Written from the public description of the format.
 *
 * A file is an agent when its front matter parses and holds a `name` and a
 * `description`; any other `.md` (a README, notes) is passed over without a
 * word. Tool lists, permission settings and hooks are never applied: they are
 * named in a warning. A front matter field Timon has no use for is dropped
 * with its value, so nothing it carries reaches the manifest; one whose name
 * looks like a secret is named, never its value.
 */
import { CORE_SCHEMA, load } from 'js-yaml';
import { ManifestError, MANIFEST_FORMAT, NO_AGENT_EXPORT, MANIFEST_VERSION, type ManifestAgent, type ManifestMcpServer } from '../manifest.js';
import { REDACTED, SECRETISH, redactArgs, sanitizeUrl } from '../redact.js';
import {
  decodeText, listNames, plainText, slugKey, uniqueKey,
  type AdapterManifest, type AdapterTree, type SourceAdapter, type SourceAdapterResult,
} from './adapter.js';

export const MARKDOWN_SOURCE_ID = 'markdown-agents';
/** Agents of a file source are named `import.<key>`: no product is named. */
export const FILE_SOURCE_APP = 'import';

const MAX = {
  agents: 100,
  /** A file past this is not an agent definition; the body fits `instructions` whatever its characters. */
  fileBytes: 200_000,
  frontMatterChars: 64 * 1024,
  name: 256,
  displayName: 100,
  model: 200,
  mcpServers: 64,
  mcpArgs: 100,
  mcpArg: 4096,
  url: 2048,
  secretNames: 64,
  secretName: 100,
} as const;

/** What a YAML header may hold: plain data, a bounded number of aliases, a bounded depth. */
export const YAML_OPTIONS = { schema: CORE_SCHEMA, maxAliases: 100, maxDepth: 64 } as const;

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const clip = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);
const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** Fields with no equivalent that the user should know were dropped, and why, in their words. */
const TOOL_FIELDS = ['tools', 'disallowedTools'];
const NO_EQUIVALENT = ['maxTurns', 'hooks', 'memory'];
/** Fields read, or dropped on purpose without a word (cosmetic or specific to the other tool). */
const READ = new Set(['name', 'description', 'model', 'mcpServers', 'permissionMode', 'skills', ...TOOL_FIELDS, ...NO_EQUIVALENT]);

/** `---\n<yaml>\n---\n<body>`: the header and the body, or `null` when the file has no front matter. */
export function splitFrontMatter(text: string): { header: string; body: string } | null {
  if (!text.startsWith('---\n')) return null;
  const end = /^---[ \t]*$/m;
  const rest = text.slice(4);
  const match = end.exec(rest);
  if (!match) return null;
  const header = rest.slice(0, match.index);
  const body = rest.slice(match.index + match[0].length).replace(/^\n/, '');
  return { header, body };
}

/**
 * Parses a YAML text as plain data; `undefined` only when it cannot, `null` for
 * an empty or comment-only document. The parser's message may quote a secret: never passed on.
 */
export function loadYaml(text: string): unknown {
  // The parser refuses an empty document as an error; it is no error here.
  if (!/^[ \t]*[^#\s]/m.test(text)) return null;
  try {
    return load(text, YAML_OPTIONS) ?? null;
  } catch {
    return undefined;
  }
}

/** Inline MCP servers of a front matter: an address keeps no secret, a program is shown, never run. */
function mcpServersOf(raw: unknown, owner: string, warnings: string[]): ManifestMcpServer[] {
  const entries: Array<[string, unknown]> = [];
  const byName: string[] = [];
  const items = Array.isArray(raw) ? raw : isObject(raw) ? [raw] : [];
  for (const item of items) {
    if (typeof item === 'string') byName.push(item);
    else if (isObject(item)) entries.push(...Object.entries(item));
  }
  if (byName.length > 0) warnings.push(`${owner}: MCP servers named without their settings are not imported (${listNames(byName.map((n) => clip(n, 100)))}).`);

  const servers: ManifestMcpServer[] = [];
  for (const [rawName, entry] of entries) {
    const name = clip(plainText(rawName) || 'mcp', 100);
    if (servers.length >= MAX.mcpServers) {
      warnings.push(`${owner}: more than ${MAX.mcpServers} MCP servers, ${name} and the next ones are not imported.`);
      break;
    }
    if (!isObject(entry)) {
      warnings.push(`${owner}: MCP server ${name} is not a settings block, not imported.`);
      continue;
    }
    const secrets = new Set<string>();
    for (const field of [entry.headers, entry.env]) if (isObject(field)) for (const key of Object.keys(field)) if (key.trim()) secrets.add(key);
    const names = (): string[] => [...secrets].map((s) => clip(plainText(s) || '?', MAX.secretName)).slice(0, MAX.secretNames);
    const url = str(entry.url);
    const command = str(entry.command);
    if (url) {
      const clean = sanitizeUrl(url, secrets);
      if (!clean || clean.length > MAX.url) {
        warnings.push(`${owner}: MCP server ${name} has no usable address, not imported.`);
        continue;
      }
      const secretNames = names();
      servers.push({ name, transport: 'http', url: clean, ...(secretNames.length > 0 ? { secretNames } : {}) });
    } else if (command) {
      const rawArgs = Array.isArray(entry.args) ? entry.args.filter((a): a is string => typeof a === 'string') : [];
      const args = redactArgs(rawArgs.slice(0, MAX.mcpArgs), secrets).map((a) => clip(a, MAX.mcpArg));
      const secretNames = names();
      servers.push({
        name,
        transport: 'stdio',
        command: clip(redactArgs([command], secrets)[0] ?? REDACTED, MAX.mcpArg),
        ...(args.length > 0 ? { args } : {}),
        ...(secretNames.length > 0 ? { secretNames } : {}),
      });
    } else {
      warnings.push(`${owner}: MCP server ${name} has neither an address nor a command, not imported.`);
    }
  }
  return servers;
}

/** One agent file → one agent, or `null` when the file is not an agent definition. */
function agentOf(path: string, bytes: Uint8Array, warnings: string[]): { name: string; agent: Omit<ManifestAgent, 'key'> } | null {
  if (bytes.length > MAX.fileBytes) {
    warnings.push(`${path} is too large to be an agent file, not imported.`);
    return null;
  }
  const text = decodeText(bytes);
  const parts = text === null ? null : splitFrontMatter(text);
  if (!parts) return null;
  if (parts.header.length > MAX.frontMatterChars) {
    warnings.push(`${path}: its header is too large to be read, not imported.`);
    return null;
  }
  const head = loadYaml(parts.header);
  if (head === undefined) {
    warnings.push(`${path}: its header is not valid YAML, not imported.`);
    return null;
  }
  if (!isObject(head)) return null;
  const name = typeof head.name === 'string' ? plainText(head.name) || null : null;
  const description = str(head.description);
  if (!name || !description) return null;
  if (name.length > MAX.name) {
    warnings.push(`${path}: its name is longer than ${MAX.name} characters, not imported.`);
    return null;
  }

  const displayName = clip(name, MAX.displayName);
  const owner = `Agent "${displayName}"`;
  if (TOOL_FIELDS.some((f) => head[f] !== undefined)) warnings.push(`${owner}: the tool allowlist and denylist have no equivalent and were not imported.`);
  if (head.permissionMode !== undefined) warnings.push(`${owner}: the permission mode has no equivalent and was not imported.`);
  if (head.skills !== undefined) warnings.push(`${owner}: its skills list names skills of the other tool, which are not Timon skills, and was not imported.`);
  const unmapped = NO_EQUIVALENT.filter((f) => head[f] !== undefined);
  if (unmapped.length > 0) warnings.push(`${owner}: some settings have no equivalent and were not imported: ${unmapped.join(', ')}.`);
  const secretish = Object.keys(head).filter((k) => !READ.has(k) && SECRETISH.test(k));
  if (secretish.length > 0) warnings.push(`${owner}: settings that look like secrets were left out, their values unread (${listNames(secretish.map((k) => clip(k, 100)))}). Enter them again in Timon if the agent needs them.`);

  const agent: Omit<ManifestAgent, 'key'> = {
    displayName,
    soul: description,
    instructions: parts.body.trim() || null,
    sourceRef: `markdown-agent:${name}`,
  };
  const model = str(head.model);
  if (model && model !== 'inherit') agent.hints = { model: clip(model, MAX.model) };
  const servers = mcpServersOf(head.mcpServers, owner, warnings);
  if (servers.length > 0) agent.mcpServers = servers;
  return { name, agent };
}

/** A skill file carries a name and a description too: it is never an agent. */
export function isSkillFile(path: string): boolean {
  return path.split('/').pop()!.toLowerCase() === 'skill.md';
}

/** Whether `path` is an agent file this source imports (a folder's listing says so before the preview). */
export function isMarkdownAgentFile(path: string, bytes: Uint8Array): boolean {
  return path.toLowerCase().endsWith('.md') && !isSkillFile(path) && agentOf(path, bytes, []) !== null;
}

export function markdownAgentsToManifest(tree: AdapterTree): SourceAdapterResult {
  const warnings: string[] = [];
  const agents: ManifestAgent[] = [];
  const seen = new Set<string>();
  const keys = new Set<string>();
  // Sorted, so the same folder gives the same keys at every import.
  const skillFiles: string[] = [];
  for (const path of [...tree.files.keys()].sort()) {
    if (!path.toLowerCase().endsWith('.md')) continue;
    if (isSkillFile(path)) {
      skillFiles.push(path);
      continue;
    }
    const found = agentOf(path, tree.files.get(path)!, warnings);
    if (!found) continue;
    if (seen.has(found.name)) {
      warnings.push(`${path}: another file already defines an agent named "${clip(found.name, MAX.displayName)}", not imported.`);
      continue;
    }
    if (agents.length >= MAX.agents) {
      warnings.push(`More than ${MAX.agents} agents: ${path} and the next ones are not imported.`);
      break;
    }
    seen.add(found.name);
    agents.push({ key: uniqueKey(slugKey(found.name) || 'agent', keys), ...found.agent });
  }
  if (agents.length === 0) {
    // Any archive with a `.md` lands here: the message stays the engine's, with what this source looked for.
    throw new ManifestError(`${NO_AGENT_EXPORT}, nor an agent file (a Markdown file whose header holds a name and a description).`);
  }
  if (skillFiles.length > 0) warnings.push(`Skill files are not agents and were not imported: ${listNames(skillFiles)}.`);
  const manifest: AdapterManifest = { format: MANIFEST_FORMAT, version: MANIFEST_VERSION, source: { app: FILE_SOURCE_APP }, agents };
  return { manifest, warnings: warnings.map(plainText) };
}

/** Globs are case-sensitive; the source reads `.md` in any case, as `isMarkdownAgentFile` does. */
const MARKDOWN_WANTS: readonly string[] = ['md', 'MD', 'Md', 'mD'].map((ext) => `**/*.${ext}`);

export const markdownAgentsSource: SourceAdapter = {
  id: MARKDOWN_SOURCE_ID,
  // Prefixes the adapter's errors, which the user reads.
  label: 'Agent files (Markdown)',
  accepts: ['zip', 'dir'],
  detect: MARKDOWN_WANTS,
  wants: MARKDOWN_WANTS,
  toManifest: markdownAgentsToManifest,
};
