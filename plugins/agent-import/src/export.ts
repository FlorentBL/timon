/**
 * Export: Timon agents chosen by the caller → a `timon-agent-import` v1
 * archive (`source.app = "timon"`), which another Timon imports through the
 * same engine (SUG-0084). Nothing here reads past the facades: the agent's
 * definition comes from `ctx.agents.export` (any agent the account may read),
 * its rules from `ctx.memory`, its skills and MCP servers from their facades.
 *
 * What never leaves: a secret value (MCP headers, environment, OAuth state, a
 * token in an address), a log, a transcript, a memory file. A secret travels
 * by NAME, so the user knows what to enter again on the other side.
 *
 * A **team pack** (`buildPackExport`) is the same document shared with
 * strangers, so it carries less: no working folder, project or main seat, no
 * absolute path, email address or credential-shaped token in any text
 * (`scrubText`), no MCP server that runs a program; memories, identity
 * documents other than `SOUL.md` and secret names only when the user asks.
 * Around the document: the `package.json` of a pure `kind: team` plugin and a
 * README. `previewPackExport` builds the same thing and says what it holds.
 */
import { randomBytes } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import type { PluginContext } from '@timon-ai/sdk';
import type { PackExportAgent, PackExportInclude, PackExportPreview, PackExportRequest } from './contract.js';
import { MANIFEST_MAX_BYTES } from './engine.js';
import {
  MANIFEST_FILE, MANIFEST_FORMAT, MANIFEST_VERSION, PIPELINES_MAX, SKILL_ID_RE, SOURCE_KEY_RE, DOC_NAME_RE, TASK_ROLES,
  parseManifest, type AgentImportManifest, type ManifestAgent, type ManifestGroup, type ManifestMcpServer,
  type ManifestPipeline, type ManifestRoutine, type ManifestSkill, type TaskRole,
} from './manifest.js';
import { createInstallations } from './pack.js';
import { createRecords } from './records.js';
import { looksLikePath, sanitizeUrl, scrubText, type ScrubCounts } from './redact.js';
import { EXPORT_SOURCE_APP, exportSourceRef, packSourceRef } from './source-ref.js';

export { EXPORT_SOURCE_APP };
/** What one manifest holds (`agents` of the schema). */
export const EXPORT_MAX_AGENTS = 100;
/** The contract wave that knows `kind: team`. */
export const PACK_API_VERSION = 21;
/** The team document inside an exported pack (`timon.team.manifest`). */
export const PACK_TEAM_FILE = 'team.json';
export const PACK_ID_RE = /^[a-z0-9-]{3,40}$/;
export const PACK_VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/;

/** The facades the export reads, nothing more. */
export type ExportContext = Pick<PluginContext, 'agents' | 'skills' | 'mcpServers' | 'memory' | 'storage' | 'log'>;
/** A team pack also reads the project roles and its own installations' pipelines. */
export type PackExportContext = ExportContext & Pick<PluginContext, 'projects' | 'pipelines' | 'user'>;

export type ExportErrorCode = 'not_found' | 'too_many' | 'too_large' | 'invalid';

export class ExportError extends Error {
  constructor(readonly code: ExportErrorCode, message: string) {
    super(message);
    this.name = 'ExportError';
  }
}

/** Which agents: some by name, or every one the account sees. */
export type ExportRequest = { agents: string[] } | { all: true };

export type ExportResult = {
  manifest: AgentImportManifest;
  /** The zip, `timon-agent-import.json` at its root. */
  archive: Uint8Array;
  fileName: string;
};

const INSTANCE_KEY = 'export:instance';
const WARNINGS_MAX = 200;
const WARNING_CHARS = 500;
const TEXT_MAX = 200_000;
const ROUTINE_NAME_MAX = 80;
const ROUTINE_PROMPT_MAX = 100_000;
const SKILL_MAX = 1_048_576;
const AVATAR_CHARS_MAX = 2_800_000;
const RULE_KINDS = new Set(['preference', 'decision', 'pitfall']);

/**
 * A random id of this Timon, kept in the plugin's store: the `sourceRef` of
 * an exported agent names its instance, so two machines exporting a `coder`
 * each never update one another's copy on the importing side. The agent part
 * of it is the stable id its daemon keeps across a rename (`source-ref.ts`).
 */
async function instanceId(ctx: ExportContext): Promise<string> {
  const stored = await ctx.storage.kv.get(INSTANCE_KEY);
  if (typeof stored === 'string' && /^[a-f0-9]{16}$/.test(stored)) return stored;
  const fresh = randomBytes(8).toString('hex');
  await ctx.storage.kv.set(INSTANCE_KEY, fresh);
  return fresh;
}

/** `Research.Bot_2` → `research-bot-2`, unique among `taken`. */
export function keyOf(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '') || 'agent';
  for (let n = 1; ; n += 1) {
    const tail = n === 1 ? '' : `-${n}`;
    const key = `${base.slice(0, 64 - tail.length).replace(/-+$/, '')}${tail}`;
    if (SOURCE_KEY_RE.test(key) && !taken.has(key)) {
      taken.add(key);
      return key;
    }
  }
}

/** An address without what could be a credential: user info, query, fragment. */
function publicUrl(raw: string): { url: string; stripped: boolean } | null {
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  const stripped = url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '';
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return { url: url.href, stripped };
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function stamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

/** A plain export carries everything it reads; a pack what `include` allows, scrubbed. */
type Policy = { pack: false } | { pack: true; id: string; include: PackExportInclude; scrubbed: ScrubCounts };
type LeftOut = PackExportAgent['leftOut'];

type Collected = {
  draft: { format: string; version: number; source: { app: string; exportedAt: string }; agents: ManifestAgent[]; groups?: ManifestGroup[]; warnings?: string[]; roles?: Partial<Record<TaskRole, string>>; pipelines?: ManifestPipeline[] };
  warnings: string[];
  /** Per agent, in the order of `draft.agents`: its name here and what it left behind. */
  agents: Array<{ name: string; project: string | null; leftOut: LeftOut }>;
};

type Selection = ExportRequest | { team: string };

async function collect(ctx: ExportContext, request: Selection, policy: Policy, now: Date): Promise<Collected> {
  const visible = await ctx.agents.list();
  const byLower = new Map(visible.map((a) => [a.name.toLowerCase(), a.name]));
  let names: string[];
  if ('all' in request || 'team' in request) {
    names = visible.map((a) => a.name);
  } else {
    names = [];
    for (const asked of request.agents) {
      const name = byLower.get(asked.toLowerCase());
      if (!name) throw new ExportError('not_found', `No agent named ${clip(asked, 100)}.`);
      if (!names.includes(name)) names.push(name);
    }
  }
  if ('team' in request) {
    if (!(await ctx.agents.teams.list()).some((t) => t.id === request.team)) throw new ExportError('not_found', 'No team of that id.');
  } else {
    if (names.length === 0) throw new ExportError('invalid', 'There is no agent to export.');
    if (names.length > EXPORT_MAX_AGENTS) {
      throw new ExportError('too_many', `An archive holds ${EXPORT_MAX_AGENTS} agents at most: export them in several parts.`);
    }
  }

  const instance = await instanceId(ctx);
  const records = createRecords(ctx.storage.kv);
  const warnings: string[] = [];
  const warn = (text: string) => { if (warnings.length < WARNINGS_MAX) warnings.push(clip(text, WARNING_CHARS)); };
  // What a pack shares is scrubbed; a plain export is the user's own copy, kept as it is.
  const text = (value: string): string => (policy.pack ? scrubText(value, policy.scrubbed) : value);
  const keys = new Set<string>();
  const agents: ManifestAgent[] = [];
  const summaries: Collected['agents'] = [];
  const teams = new Map<string, { group: ManifestGroup; members: string[] }>();
  const groupKeys = new Set<string>();

  for (const name of names) {
    const def = await ctx.agents.export(name);
    if ('team' in request && def.team?.id !== request.team) continue;
    if (agents.length >= EXPORT_MAX_AGENTS) {
      throw new ExportError('too_many', `An archive holds ${EXPORT_MAX_AGENTS} agents at most: export them in several parts.`);
    }
    // A name is shared like any text: an email or a path in it stays here. An agent a pack made
    // goes back under the name the pack gave it (`Editor`), not its prefixed Timon name.
    const packName = policy.pack ? (await records.byAgent(def.name)).find((r) => r.record.pack && r.record.displayName)?.record.displayName : undefined;
    const displayName = text(packName ?? def.name);
    const key = keyOf(displayName, keys);
    const leftOut: LeftOut = { workingFolder: false, docs: [], memories: 0, secretNames: 0, localServers: [] };

    let systemPrompt = def.systemPrompt;
    if (systemPrompt.length > TEXT_MAX) {
      warn(`${displayName}: its instructions are longer than ${TEXT_MAX} characters and are cut.`);
      systemPrompt = systemPrompt.slice(0, TEXT_MAX);
    }

    const docs: Array<{ name: string; content: string }> = [];
    for (const doc of def.docs) {
      if (!DOC_NAME_RE.test(doc.name) || !doc.content.trim()) continue;
      if (policy.pack && !policy.include.identityDocs && doc.name.toLowerCase() !== 'soul.md') {
        leftOut.docs.push(doc.name);
        continue;
      }
      if (doc.content.length > TEXT_MAX) {
        warn(`${displayName}: ${doc.name} is longer than ${TEXT_MAX} characters, left out.`);
        continue;
      }
      if (docs.length >= 32) {
        warn(`${displayName}: more than 32 identity documents, ${doc.name} is left out.`);
        continue;
      }
      docs.push({ name: doc.name, content: text(doc.content) });
    }

    const memories: NonNullable<ManifestAgent['memories']> = [];
    try {
      for (const rule of await ctx.memory.rules.list({ scope: 'agent', agent: def.name })) {
        if (rule.status !== 'active' || !RULE_KINDS.has(rule.kind) || rule.text.length > 4000) continue;
        if (policy.pack && !policy.include.memories) {
          leftOut.memories += 1;
          continue;
        }
        if (memories.length >= 256) break;
        memories.push({ text: text(rule.text), kind: rule.kind as 'preference' | 'decision' | 'pitfall' });
      }
    } catch {
      warn(`${displayName}: its memory rules could not be read, left out.`);
    }

    const skills: ManifestSkill[] = [];
    for (const id of def.skills) {
      const skill = SKILL_ID_RE.test(id) ? await ctx.skills.get(id).catch(() => undefined) : undefined;
      const sharedId = text(id);
      if (!skill) {
        warn(`${displayName}: skill ${clip(sharedId, 100)} could not be read, left out.`);
        continue;
      }
      // An id the scrub changes (one shaped like a credential) cannot travel under another one.
      if (sharedId !== id) {
        warn(`${displayName}: a skill whose id looks like a credential is left out.`);
        continue;
      }
      if (skill.product) {
        warn(`${displayName}: skill ${id} ships with Timon, attach it again on the other side.`);
        continue;
      }
      if (!skill.content.trim() || skill.content.length > SKILL_MAX) {
        warn(`${displayName}: skill ${id} is empty or too large, left out.`);
        continue;
      }
      skills.push({ id, content: text(skill.content) });
    }

    const mcpServers: ManifestMcpServer[] = [];
    const secretsOf = (names: string[]): string[] | undefined => {
      if (names.length === 0) return undefined;
      if (policy.pack && !policy.include.secretNames) {
        leftOut.secretNames += names.length;
        return undefined;
      }
      return names.slice(0, 64);
    };
    for (const id of def.mcpServers) {
      const server = await ctx.mcpServers.get(id).catch(() => undefined);
      if (!server) {
        warn(`${displayName}: MCP server ${clip(text(id), 100)} could not be read, left out.`);
        continue;
      }
      const label = clip(text(server.name ?? server.id), 100);
      const transport = server.transport;
      if (transport.type === 'http') {
        // A pack also takes out a credential written in the address' path (`sanitizeUrl`).
        const pathSecrets = new Set<string>();
        const raw = policy.pack ? sanitizeUrl(transport.url, pathSecrets) : transport.url;
        const address = raw === null ? null : publicUrl(raw);
        if (!address) {
          warn(`${displayName}: MCP server ${label} has no usable address, left out.`);
          continue;
        }
        const secretNames = secretsOf([...Object.keys(transport.headers ?? {}), ...pathSecrets]);
        if (address.stripped) warn(`${displayName}: MCP server ${label}: the query string of its address may hold a key, it is left out.`);
        if (transport.oauth) warn(`${displayName}: MCP server ${label} signs in with OAuth: sign in again on the other side.`);
        // The whole address is a shared text: an email or a name in its path stays here too.
        mcpServers.push({ name: label, transport: 'http', url: text(address.url), ...(secretNames ? { secretNames } : {}) });
      } else if (transport.type === 'stdio') {
        // A pack installs no program: a server that runs one stays here.
        if (policy.pack) {
          leftOut.localServers.push(label);
          continue;
        }
        // The command line itself can carry a key (`--token …`): only the name and the variable names travel.
        const secretNames = secretsOf(Object.keys(transport.env ?? {}));
        mcpServers.push({ name: label, transport: 'stdio', ...(secretNames ? { secretNames } : {}) });
      } else {
        warn(`${displayName}: MCP server ${label} is an account connector, not carried over.`);
      }
    }

    const routines: ManifestRoutine[] = [];
    for (const routine of def.routines) {
      if (!routine.prompt.trim() || routine.prompt.length > ROUTINE_PROMPT_MAX) {
        warn(`${displayName}: routine "${clip(text(routine.name), ROUTINE_NAME_MAX)}" has an empty or too long instruction, left out.`);
        continue;
      }
      if (routines.length >= 64) break;
      routines.push({
        name: clip(text(routine.name), ROUTINE_NAME_MAX) || 'Routine',
        instruction: text(routine.prompt),
        schedule: { kind: 'cron', expression: clip(routine.cron, 200) },
        timezone: routine.tz,
        enabledInSource: routine.enabled,
      });
    }

    let avatar: ManifestAgent['avatar'] = null;
    if (def.avatar) {
      if (def.avatar.data.length <= AVATAR_CHARS_MAX) avatar = { mime: def.avatar.mime, dataBase64: def.avatar.data };
      else warn(`${displayName}: its picture is too large, left out.`);
    }

    if (def.team) {
      const teamName = text(def.team.name);
      const entry = teams.get(def.team.id) ?? {
        group: { key: keyOf(teamName, groupKeys), name: clip(teamName, 160), color: def.team.color, members: [] },
        members: [],
      };
      entry.members.push(key);
      teams.set(def.team.id, entry);
    }

    // A pack names no folder, project or main seat of this machine: the installing side picks its own.
    leftOut.workingFolder = policy.pack && Boolean(def.cwd);
    const hints: NonNullable<ManifestAgent['hints']> = {
      ...(def.backend ? { backend: def.backend.slice(0, 64) } : {}),
      // A model that is a file of this machine (`C:\Users\…\llama.gguf`) means nothing elsewhere and names its owner.
      ...(def.model && !(policy.pack && looksLikePath(def.model)) ? { model: def.model.slice(0, 200) } : {}),
      ...(def.role ? { role: def.role.slice(0, 32) } : {}),
      ...(!policy.pack && def.project ? { project: def.project.slice(0, 200) } : {}),
      ...(!policy.pack && def.cwd ? { cwd: def.cwd.slice(0, 4096) } : {}),
      ...(!policy.pack && def.main ? { main: true } : {}),
    };

    agents.push({
      key,
      // The name the user reads travels with the agent; the key stays derived from its identifier.
      displayName: clip(packName ? displayName : text(def.displayName ?? def.name), 100),
      instructions: text(systemPrompt),
      ...(def.directives ? { directives: text(def.directives.slice(0, 20_000)) } : {}),
      ...(docs.length ? { docs } : {}),
      ...(memories.length ? { memories } : {}),
      ...(skills.length ? { skills } : {}),
      ...(routines.length ? { routines } : {}),
      ...(mcpServers.length ? { mcpServers } : {}),
      avatar,
      hints,
      // A shared pack names no machine: its refs are the pack's own, still stable across a rename.
      sourceRef: policy.pack ? packSourceRef(policy.id, instance, def) : exportSourceRef(instance, def),
    });
    summaries.push({ name: def.name, project: def.project ?? null, leftOut });
  }
  if (agents.length === 0) throw new ExportError('invalid', 'There is no agent to export.');

  const groups = [...teams.values()].map(({ group, members }) => ({ ...group, members }));
  const draft = {
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    source: { app: EXPORT_SOURCE_APP, exportedAt: now.toISOString() },
    agents,
    ...(groups.length ? { groups } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
  return { draft, warnings, agents: summaries };
}

/** The draft checked by the importing schema itself, without the pictures when it is too large. */
function finish({ draft, warnings }: Collected): { manifest: AgentImportManifest; text: string } {
  let manifest = parseManifest(draft);
  let text = JSON.stringify(manifest, null, 2);
  if (Buffer.byteLength(text, 'utf8') > MANIFEST_MAX_BYTES && draft.agents.some((a) => a.avatar)) {
    manifest = parseManifest({
      ...draft,
      agents: draft.agents.map((a) => ({ ...a, avatar: null })),
      warnings: [...warnings, 'The archive was too large with the pictures: they are left out.'].slice(0, WARNINGS_MAX),
    });
    text = JSON.stringify(manifest, null, 2);
  }
  if (Buffer.byteLength(text, 'utf8') > MANIFEST_MAX_BYTES) {
    throw new ExportError('too_large', 'These agents do not fit in one archive: export them in several parts.');
  }
  return { manifest, text };
}

export async function buildExport(ctx: ExportContext, request: ExportRequest, now: Date = new Date()): Promise<ExportResult> {
  const { manifest, text } = finish(await collect(ctx, request, { pack: false }, now));
  const archive = zipSync({ [MANIFEST_FILE]: strToU8(text) }, { level: 6, mtime: now });
  return { manifest, archive, fileName: `timon-agents-${stamp(now)}.zip` };
}

/** What a pack carries when the request does not say: only `SOUL.md`, no memory, no secret name. */
export const PACK_INCLUDE_DEFAULTS: PackExportInclude = { memories: false, identityDocs: false, secretNames: false, roles: true, pipelines: true };

/**
 * The project roles the exported agents hold, by agent key: those of each of
 * their projects, the first project's holder winning a role two of them fill.
 * A role held by an agent that stays here is not carried.
 */
async function rolesOf(ctx: PackExportContext, collected: Collected, warn: (text: string) => void): Promise<Partial<Record<TaskRole, string>>> {
  const keyOf = new Map(collected.agents.map((a, i) => [a.name.toLowerCase(), collected.draft.agents[i]!.key]));
  const roles: Partial<Record<TaskRole, string>> = {};
  for (const slug of new Set(collected.agents.flatMap((a) => (a.project ? [a.project] : [])))) {
    try {
      const held = await ctx.projects.roles(slug);
      for (const role of TASK_ROLES) {
        const key = held[role] ? keyOf.get(held[role].agent.toLowerCase()) : undefined;
        if (key && !roles[role]) roles[role] = key;
      }
    } catch {
      warn('The roles of a project could not be read: they are left out.');
    }
  }
  return roles;
}

/**
 * The pipelines the account's team pack installations created, when every
 * step is an exported agent. Only those: of a pipeline it did not create,
 * this plugin never reads the prompts.
 */
async function pipelinesOf(ctx: PackExportContext, collected: Collected, text: (value: string) => string, warn: (text: string) => void): Promise<ManifestPipeline[]> {
  const ids = new Set((await createInstallations(ctx.storage.kv).list(ctx.user()?.id ?? null)).flatMap((i) => i.pipelines ?? []));
  if (ids.size === 0) return [];
  const keyOf = new Map(collected.agents.map((a, i) => [a.name.toLowerCase(), collected.draft.agents[i]!.key]));
  const out: ManifestPipeline[] = [];
  try {
    for (const p of await ctx.pipelines.list()) {
      if (!p.mine || !ids.has(p.id) || !p.steps.every((s) => keyOf.has(s.agent.toLowerCase()))) continue;
      if (out.length >= PIPELINES_MAX) {
        warn(`A pack carries ${PIPELINES_MAX} pipelines at most: the others are left out.`);
        break;
      }
      out.push({
        name: clip(text(p.name), 200),
        description: p.description ? clip(text(p.description), 2000) : null,
        steps: p.steps.map((s) => ({
          id: s.id,
          agent: keyOf.get(s.agent.toLowerCase())!,
          prompt: clip(text(s.prompt), 20_000),
          ...(s.type ? { type: s.type } : {}),
          ...(s.deps_on?.length ? { deps_on: s.deps_on } : {}),
          ...(s.priority !== undefined ? { priority: s.priority } : {}),
        })),
      });
    }
  } catch {
    warn('The pipelines could not be read: they are left out.');
  }
  return out;
}

type PackFiles = { preview: PackExportPreview; files: Record<string, Uint8Array> };

/** One line of the README: a text of the request, on one line and without markdown of its own. */
const plain = (value: string): string => value.replace(/[\r\n]+/g, ' ').replace(/[<>`*_[\]#|]/g, '').trim();

function readme(card: PackExportPreview['pack'], agents: PackExportAgent[]): string {
  const lines = [`# ${plain(card.label)}`, ''];
  if (card.description) lines.push(plain(card.description), '');
  lines.push(`A Timon team pack${card.author ? ` by ${plain(card.author)}` : ''}, version ${card.version}.`, '');
  lines.push('## Agents', '');
  for (const agent of agents) {
    const parts = [
      agent.carries.skills.length ? `${agent.carries.skills.length} skill(s)` : '',
      agent.carries.mcpServers.length ? `${agent.carries.mcpServers.length} MCP server(s), created switched off` : '',
      agent.carries.routines.length ? `${agent.carries.routines.length} routine(s), created switched off` : '',
      agent.carries.memories ? `${agent.carries.memories} memory rule(s)` : '',
    ].filter(Boolean);
    lines.push(`- ${plain(agent.name)}${parts.length ? `: ${parts.join(', ')}` : ''}`);
  }
  lines.push(
    '',
    '## Install',
    '',
    'In Timon, open Plugins and install this zip. When the pack is enabled, Timon asks where to put the team, shows what it will create, and creates nothing before you confirm.',
    '',
    '## Signature',
    '',
    'This pack is unsigned: Timon shows the unsigned warning before installing it. Read the agents\' texts in the preview before you confirm. To sign it, use `timon plugin sign`.',
    '',
  );
  return lines.join('\n');
}

/**
 * The team pack of `request`: its files and what they hold, built at once so
 * the preview can never say something the zip does not do.
 */
async function packFiles(ctx: PackExportContext, request: PackExportRequest, defaults: PackExportInclude, now: Date): Promise<PackFiles> {
  const { pack: card, include: asked } = request;
  if (!PACK_ID_RE.test(card.id)) throw new ExportError('invalid', 'A pack id is 3 to 40 lowercase letters, digits or hyphens.');
  const version = card.version ?? '1.0.0';
  if (!PACK_VERSION_RE.test(version)) throw new ExportError('invalid', 'A pack version reads like 1.0.0.');
  const include: PackExportInclude = { ...defaults, ...asked };
  const scrubbed: ScrubCounts = { paths: 0, emails: 0, tokens: 0 };
  const selection: Selection = 'team' in request ? { team: request.team } : 'all' in request ? { all: true } : { agents: request.agents };
  const collected = await collect(ctx, selection, { pack: true, id: card.id, include, scrubbed }, now);
  const warn = (line: string) => { if (collected.warnings.length < WARNINGS_MAX) collected.warnings.push(clip(line, WARNING_CHARS)); };
  const roles = include.roles ? await rolesOf(ctx, collected, warn) : {};
  const pipelines = include.pipelines ? await pipelinesOf(ctx, collected, (value) => scrubText(value, scrubbed), warn) : [];
  collected.draft = {
    ...collected.draft,
    ...(Object.keys(roles).length ? { roles } : {}),
    ...(pipelines.length ? { pipelines } : {}),
    ...(collected.warnings.length ? { warnings: collected.warnings } : {}),
  };
  const { manifest, text } = finish(collected);

  const groupOf = new Map((manifest.groups ?? []).flatMap((g) => g.members.map((m) => [m, g.name] as const)));
  const agents: PackExportAgent[] = manifest.agents.map((a, i) => ({
    name: collected.agents[i]!.name,
    key: a.key,
    carries: {
      instructions: Boolean(a.instructions?.trim()),
      docs: (a.docs ?? []).map((d) => d.name),
      memories: a.memories?.length ?? 0,
      skills: (a.skills ?? []).map((s) => s.id),
      mcpServers: (a.mcpServers ?? []).map((s) => s.name),
      routines: (a.routines ?? []).map((r) => r.name),
      secretNames: [...new Set((a.mcpServers ?? []).flatMap((s) => s.secretNames ?? []))],
      avatar: Boolean(a.avatar),
      team: groupOf.get(a.key) ?? null,
    },
    leftOut: collected.agents[i]!.leftOut,
  }));
  const description = card.description?.trim() || null;
  const author = card.author?.trim() || null;
  const packCard = { id: card.id, label: card.label, description, author, version, signed: false as const };
  const packageJson = {
    name: card.id,
    version,
    ...(description ? { description } : {}),
    ...(author ? { author } : {}),
    files: [PACK_TEAM_FILE, 'README.md'],
    timon: {
      id: card.id,
      apiVersion: PACK_API_VERSION,
      kind: 'team',
      label: card.label,
      ...(description ? { description } : {}),
      ...(author ? { author } : {}),
      permissions: [],
      team: { manifest: PACK_TEAM_FILE },
      license: { required: false },
    },
  };
  const files: Record<string, Uint8Array> = {
    'package.json': strToU8(`${JSON.stringify(packageJson, null, 2)}\n`),
    // The README is shared: it names the agents as the document does, not as they are named here.
    'README.md': strToU8(readme(packCard, agents.map((a, i) => ({ ...a, name: manifest.agents[i]!.displayName })))),
    [PACK_TEAM_FILE]: strToU8(text),
  };
  return {
    files,
    preview: {
      pack: packCard,
      fileName: `${card.id}-${version}.zip`,
      files: Object.keys(files),
      include,
      agents,
      scrubbed: { ...scrubbed },
      roles: { ...manifest.roles },
      pipelines: (manifest.pipelines ?? []).map((p) => p.name),
      warnings: manifest.warnings ?? [],
    },
  };
}

/** `export/pack/preview`: what the zip will hold, entry by entry and agent by agent. */
export async function previewPackExport(ctx: PackExportContext, request: PackExportRequest, defaults = PACK_INCLUDE_DEFAULTS, now: Date = new Date()): Promise<PackExportPreview> {
  return (await packFiles(ctx, request, defaults, now)).preview;
}

/** `export/pack`: the zip of a pure team pack, `package.json` at its root. Unsigned. */
export async function buildPackExport(
  ctx: PackExportContext, request: PackExportRequest, defaults = PACK_INCLUDE_DEFAULTS, now: Date = new Date(),
): Promise<{ archive: Uint8Array; preview: PackExportPreview }> {
  const { files, preview } = await packFiles(ctx, request, defaults, now);
  return { archive: zipSync(files, { level: 6, mtime: now }), preview };
}
