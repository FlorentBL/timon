/**
 * `/api/plugins/agent-import/{stage,preview,apply,discard}`, the Hermes direct source
 * (`GET hermes`, `POST hermes/stage`: what the daemon detected, then a manifest
 * built from the detected profiles), and the export of this Timon's agents
 * (`agents`, `export`).
 *
 * Authentication is stated here, route by route, not inherited: every route
 * needs an account (`ctx.user()`: a browser session, a device, or the CLI
 * acting as the operator — the daemon decides which credential is which and
 * never hands a browser the daemon token), and that account must be allowed to
 * create agents. Without an account, 401, even on a first-run machine where
 * the daemon lets anonymous requests through.
 *
 * `agents` and `export` need an account allowed to READ agents
 * (`agents:read` or `agents:manage`): an export shows what the account
 * already reads, never more, and `ctx.agents.export` checks it again.
 *
 * The token travels in a JSON body only, never in a query string, and no
 * answer, message or log line carries it. The Hermes routes take profile
 * NAMES, matched against what the daemon detected itself: no path is ever
 * read from a request.
 *
 * `pack/stage` takes a team pack's document (`pack.ts`) and stages it like an
 * archive; `preview` and `apply` then follow the pack rules. `packs` lists
 * the account's installations (an account that reads agents), `packs/remove`
 * forgets one and, when asked, trashes its agents (a person only). A team is
 * installed by a person: `pack/stage` and the `apply` of a pack's token
 * answer 403 to anything but a signed-in person's request (`ctx.caller()`),
 * so an agent — a mission token, the daemon token of the CLI and the MCP
 * servers — may propose a team, never install one.
 *
 * `export/pack/preview` and `export/pack` take the same accounts as `export`:
 * the first lists what a team pack of the chosen agents will hold, the second
 * builds it (`export.ts`).
 *
 * `folder/stage` reads a folder of the daemon's machine that a person picked
 * in the app's folder browser, for one file source (`folder.ts`), and stages
 * the files it recognises like an uploaded zip. A person only, like a team:
 * an agent never points the import at a folder of the disk.
 *
 * `export-skill` hands out the `timon-export` skill (the text the user gives
 * another agent tool so it writes an archive this import reads) to the same
 * accounts as the import: it is no secret, but nobody else has a use for it.
 */
import { isAbsolute } from 'node:path';
import { zipSync } from 'fflate';
import * as z from 'zod/mini';
import type { PluginContext } from '@timon-ai/sdk';
import {
  FOLDER_SOURCE_IDS, IMPORT_ELEMENTS,
  type AgentImportError, type AgentImportErrorCode, type HermesDetectResponse, type ImportOptions, type PackInstallationsResponse,
  type FolderStageResponse, type PackExportRequest, type PreviewResponse,
} from './contract.js';
import { readAgentFolder } from './folder.js';
import { BUILTIN_SOURCES } from './sources/index.js';
import { checkBeforeApply, createInstallations, listInstallations, PackError, preparePack, removeInstallation } from './pack.js';
import { createRecords } from './records.js';
import { booleanSetting, MANIFEST_MAX_BYTES, readManifestFromZip, type Engine } from './engine.js';
import { detectHermes, HERMES_DEFAULT_PROFILE, HERMES_PROFILE_RE } from './hermes/detect.js';
import { readHermesManifest } from './hermes/source.js';
import { MANIFEST_FILE, ManifestError, TASK_ROLES } from './manifest.js';
import { ReaderError } from './readers/policy.js';
import {
  buildExport, buildPackExport, EXPORT_MAX_AGENTS, ExportError, PACK_ID_RE, PACK_INCLUDE_DEFAULTS, PACK_VERSION_RE, previewPackExport,
  type ExportContext,
} from './export.js';
import { EXPORT_SKILL, EXPORT_SKILL_FILE } from './export-skill.js';
import { STAGE_MAX_BYTES, StageError, type Staging } from './staging.js';

/** 32 random bytes, base64url. */
const TokenSchema = z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/));
const TokenBodySchema = z.strictObject({ token: TokenSchema });

const ElementsSchema = z.strictObject(Object.fromEntries(IMPORT_ELEMENTS.map((e) => [e, z.optional(z.boolean())])) as Record<(typeof IMPORT_ELEMENTS)[number], z.ZodMiniOptional<z.ZodMiniBoolean>>);
const AgentChoiceSchema = z.strictObject({
  sourceRef: z.string().check(z.minLength(1), z.maxLength(300)),
  include: z.optional(z.boolean()),
  name: z.optional(z.string().check(z.minLength(1), z.maxLength(100))),
  role: z.optional(z.string().check(z.minLength(1), z.maxLength(32))),
  project: z.optional(z.nullable(z.string().check(z.minLength(1), z.maxLength(200)))),
  cwd: z.optional(z.nullable(z.string().check(z.minLength(1), z.maxLength(4096)))),
  elements: z.optional(ElementsSchema),
  keepRoutinesActive: z.optional(z.boolean()),
});
/** A project slug, as `ctx.projects.create` takes it. */
const ProjectSlugSchema = z.string().check(z.regex(/^[A-Za-z0-9._-]{1,64}$/));
const WorkspaceSchema = z.string().check(z.minLength(1), z.maxLength(64));
const TargetSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('project'), project: ProjectSlugSchema }),
  z.strictObject({
    kind: z.literal('new-project'),
    project: ProjectSlugSchema,
    name: z.optional(z.string().check(z.minLength(1), z.maxLength(100))),
    cwd: z.optional(z.string().check(z.minLength(1), z.maxLength(4096))),
    workspace: z.optional(WorkspaceSchema),
    createWorkspace: z.optional(z.boolean()),
  }),
  z.strictObject({ kind: z.literal('workspace'), workspace: WorkspaceSchema, createWorkspace: z.optional(z.boolean()) }),
]);
const OptionsSchema = z.strictObject({
  source: z.optional(z.string().check(z.minLength(1), z.maxLength(64))),
  prefix: z.optional(z.string().check(z.regex(/^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/))),
  agents: z.optional(z.array(AgentChoiceSchema).check(z.maxLength(100))),
  target: z.optional(TargetSchema),
  packSha256: z.optional(z.string().check(z.regex(/^[a-f0-9]{64}$/))),
  roles: z.optional(z.array(z.enum(TASK_ROLES)).check(z.maxLength(TASK_ROLES.length))),
});
/** The shape of `timon.id`. */
const PluginIdSchema = z.string().check(z.regex(/^[a-z0-9-]{3,40}$/));
/** Body of `packs/remove`. */
const PackRemoveSchema = z.strictObject({
  pack: PluginIdSchema,
  installation: z.int().check(z.minimum(1), z.maximum(10_000)),
  removeAgents: z.optional(z.boolean()),
});
/** Body of `pack/stage`: the id of the pack and its document as served. */
const PackStageSchema = z.strictObject({
  plugin: PluginIdSchema,
  document: z.string().check(z.minLength(1), z.maxLength(MANIFEST_MAX_BYTES)),
  installation: z.optional(z.union([z.literal('new'), z.int().check(z.minimum(1), z.maximum(10_000))])),
});
/** Body of `preview` and `apply`: the token, and the user's choices. */
const ImportRequestSchema = z.strictObject({ token: TokenSchema, options: z.optional(OptionsSchema) });

const HermesStageSchema = z.strictObject({
  profiles: z.optional(z.array(z.string().check(z.regex(HERMES_PROFILE_RE))).check(z.minLength(1), z.maxLength(100))),
});
/** Body of `folder/stage`: a file source and an absolute folder of the daemon's machine. */
const FolderStageSchema = z.strictObject({
  source: z.enum(FOLDER_SOURCE_IDS),
  path: z.string().check(z.minLength(1), z.maxLength(4096), z.refine((p) => !p.includes('\0') && isAbsolute(p))),
});

/** Body of `export`: some agents by name, or all of them; one of the two. */
const ExportBodySchema = z.union([
  z.strictObject({ agents: z.array(z.string().check(z.minLength(1), z.maxLength(100))).check(z.minLength(1), z.maxLength(EXPORT_MAX_AGENTS)) }),
  z.strictObject({ all: z.literal(true) }),
]);

/** Body of `export/pack` and its preview: one selection (agents, all, or a team), the pack's card, what travels. */
const PackExportSchema = z.strictObject({
  agents: z.optional(z.array(z.string().check(z.minLength(1), z.maxLength(100))).check(z.minLength(1), z.maxLength(EXPORT_MAX_AGENTS))),
  all: z.optional(z.literal(true)),
  team: z.optional(z.string().check(z.minLength(1), z.maxLength(100))),
  pack: z.strictObject({
    id: z.string().check(z.regex(PACK_ID_RE)),
    label: z.string().check(z.minLength(1), z.maxLength(100)),
    description: z.optional(z.string().check(z.maxLength(500))),
    author: z.optional(z.string().check(z.maxLength(100))),
    version: z.optional(z.string().check(z.regex(PACK_VERSION_RE))),
  }),
  include: z.optional(z.strictObject({
    memories: z.optional(z.boolean()),
    identityDocs: z.optional(z.boolean()),
    secretNames: z.optional(z.boolean()),
    roles: z.optional(z.boolean()),
    pipelines: z.optional(z.boolean()),
  })),
});

/** Windows browsers name a zip `application/x-zip-compressed`. */
const ZIP_TYPES = new Set(['application/zip', 'application/x-zip-compressed', 'application/octet-stream']);
const StageHeadersSchema = z.object({
  contentType: z.string().check(z.refine((v) => ZIP_TYPES.has(v.split(';')[0]!.trim().toLowerCase()))),
  contentLength: z.optional(z.string().check(z.regex(/^\d{1,15}$/))),
});

const STATUS: Record<AgentImportErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  invalid: 400,
  unsupported_media_type: 415,
  not_a_zip: 400,
  empty: 400,
  too_large: 413,
  too_many: 429,
  not_found: 404,
  archive_changed: 409,
  already_installed: 409,
  invalid_manifest: 422,
  not_implemented: 501,
  internal: 500,
};

class RouteError extends Error {
  constructor(readonly code: AgentImportErrorCode, message: string) {
    super(message);
    this.name = 'RouteError';
  }
}

type Reply = { status(code: number): { json(body: unknown): unknown } };

function fail(res: Reply, code: AgentImportErrorCode, message: string): void {
  const body: AgentImportError = { error: message, code };
  res.status(STATUS[code]).json(body);
}

export function mountRoutes(ctx: PluginContext, staging: Staging, engine: Engine): void {
  const router = ctx.router();

  /** The calling account, allowed to create agents; throws a RouteError otherwise. */
  const caller = (): string => {
    const user = ctx.user();
    if (!user) throw new RouteError('unauthorized', 'Sign in to import agents.');
    try {
      ctx.assertPermission('agents:manage');
    } catch {
      throw new RouteError('forbidden', 'Your account is not allowed to create agents.');
    }
    return user.id;
  };

  /** The calling account, allowed to read agents: an export never shows more than the account reads. */
  const reader = (): string => {
    const user = ctx.user();
    if (!user) throw new RouteError('unauthorized', 'Sign in to export agents.');
    const holds = (permission: string): boolean => {
      try { ctx.assertPermission(permission); return true; } catch { return false; }
    };
    if (!holds('agents:read') && !holds('agents:manage')) {
      throw new RouteError('forbidden', 'Your account is not allowed to read agents.');
    }
    return user.id;
  };

  /** `caller`, and a person at a screen: an agent proposes a team, a person installs it. */
  const person = (refusal = 'A team is installed by a signed-in person: an agent may only propose it.'): string => {
    const owner = caller();
    if (ctx.caller()?.kind !== 'person') throw new RouteError('forbidden', refusal);
    return owner;
  };

  const installations = createInstallations(ctx.storage.kv);
  const records = createRecords(ctx.storage.kv);

  const tokenOf = (body: unknown): string => {
    const parsed = TokenBodySchema.safeParse(body);
    if (!parsed.success) throw new RouteError('invalid', 'Expected a JSON body { "token": "…" } with a staging token.');
    return parsed.data.token;
  };

  const requestOf = (body: unknown): { token: string; options: ImportOptions } => {
    const parsed = ImportRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new RouteError('invalid', 'Expected a JSON body { "token": "…", "options": { … } } with a staging token.');
    }
    return { token: parsed.data.token, options: parsed.data.options ?? {} };
  };

  const answerError = (res: Reply, route: string, err: unknown): void => {
    if (err instanceof RouteError || err instanceof StageError || err instanceof PackError) {
      fail(res, err.code, err.message);
      return;
    }
    if (err instanceof ExportError) {
      fail(res, err.code, err.message);
      return;
    }
    // A facade's refusal: the account's rights, or an agent gone meanwhile.
    const name = err instanceof Error ? err.name : '';
    if (name === 'PluginCallerError') {
      fail(res, 'forbidden', 'Your account is not allowed to do this.');
      return;
    }
    if ((err as { code?: unknown } | null)?.code === 'not_found') {
      fail(res, 'not_found', 'An agent of the export no longer exists.');
      return;
    }
    if (err instanceof ManifestError) {
      fail(res, 'invalid_manifest', err.message);
      return;
    }
    if (err instanceof ReaderError) {
      // The Hermes folder is the daemon's find; any other is the one the person picked.
      const what = route === 'hermes/stage' ? 'The Hermes folder' : 'This folder';
      if (err.code === 'too-large' || err.code === 'too-many-files' || err.code === 'too-deep') {
        fail(res, 'too_large', `${what} is too large to import: ${err.message}.`);
        return;
      }
      if (err.code === 'changed') {
        fail(res, 'archive_changed', `${route === 'hermes/stage' ? 'Hermes files' : 'Files of this folder'} changed while they were read: try again.`);
        return;
      }
      if (err.code === 'not-a-directory') {
        fail(res, 'not_found', 'This folder does not exist on the machine running Timon, or is not a folder.');
        return;
      }
    }
    // The error of a file system call names a path, never the token: the token is not a path.
    ctx.log.error(`${route} failed:`, err instanceof Error ? err.message : 'unknown error');
    fail(res, 'internal', 'The import failed on the daemon side.');
  };

  router.post('/stage', (req, res) => {
    (async () => {
      const owner = caller();
      const headers = StageHeadersSchema.safeParse({
        contentType: req.headers['content-type'] ?? '',
        contentLength: req.headers['content-length'],
      });
      if (!headers.success) {
        throw new RouteError('unsupported_media_type', 'Send the archive itself as the body, with Content-Type: application/zip.');
      }
      if (Number(headers.data.contentLength ?? 0) > STAGE_MAX_BYTES) {
        throw new StageError('too_large', `The archive is larger than ${STAGE_MAX_BYTES / (1024 * 1024)} MiB.`);
      }
      const staged = await staging.stage(owner, req as AsyncIterable<Uint8Array>);
      res.status(201).json(staged);
    })().catch((err: unknown) => answerError(res, 'stage', err));
  });

  router.post('/preview', (req, res) => {
    (async () => {
      const owner = caller();
      const { token, options } = requestOf(req.body);
      const { sha256, size, expiresAt, path, pack } = await staging.inspect(owner, token);
      const manifest = await readManifestFromZip(path);
      const preview = pack ? await engine.previewPack(manifest, options, pack, owner) : await engine.preview(manifest, options);
      const body: PreviewResponse = { archive: { sha256, size, expiresAt }, preview, ready: true, ...(pack ? { pack } : {}) };
      res.json(body);
    })().catch((err: unknown) => answerError(res, 'preview', err));
  });

  router.post('/apply', (req, res) => {
    (async () => {
      const owner = caller();
      const { token, options } = requestOf(req.body);
      // A pack's checks come before the token is spent: a refusal leaves it to try again.
      const staged = await staging.inspect(owner, token);
      if (staged.pack) {
        person();
        await checkBeforeApply(ctx, staged.pack, options);
      }
      // The token is spent here, and the archive checked against its SHA-256.
      const archive = await staging.claim(owner, token);
      let manifest;
      try {
        manifest = await readManifestFromZip(archive.path);
      } finally {
        await archive.release();
      }
      res.json(archive.pack ? await engine.applyPack(manifest, options, archive.pack, owner) : await engine.apply(manifest, options));
    })().catch((err: unknown) => answerError(res, 'apply', err));
  });

  // The account's installations of team packs, with the agents each one made.
  router.get('/packs', (_req, res) => {
    (async () => {
      const owner = reader();
      const body: PackInstallationsResponse = { installations: await listInstallations(ctx, installations, records, owner) };
      res.json(body);
    })().catch((err: unknown) => answerError(res, 'packs', err));
  });

  // Forgets an installation; its agents go to the agent trash only when asked.
  router.post('/packs/remove', (req, res) => {
    (async () => {
      const owner = person();
      const parsed = PackRemoveSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new RouteError('invalid', 'Expected a JSON body { "pack": "<id>", "installation": <n>, "removeAgents"?: true }.');
      }
      res.json(await removeInstallation(ctx, installations, records, owner, parsed.data));
    })().catch((err: unknown) => answerError(res, 'packs/remove', err));
  });

  // A team pack's document, as `GET /api/plugins/<id>/-/team` served it to the person's browser.
  router.post('/pack/stage', (req, res) => {
    (async () => {
      const owner = person();
      const parsed = PackStageSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new RouteError('invalid', 'Expected a JSON body { "plugin": "<id>", "document": "…", "installation"?: "new" | <n> }.');
      }
      const { zip, pack } = await preparePack(ctx, installations, records, owner, parsed.data);
      const staged = await staging.stage(owner, (async function* () { yield zip; })(), pack);
      res.status(201).json(staged);
    })().catch((err: unknown) => answerError(res, 'pack/stage', err));
  });

  // The agents an account may pick for an export: names and roles only.
  router.get('/agents', (_req, res) => {
    (async () => {
      reader();
      const agents = (await ctx.agents.list()).map((a) => ({ name: a.name, role: a.role, project: a.project }));
      res.json({ agents });
    })().catch((err: unknown) => answerError(res, 'agents', err));
  });

  // The archive itself, as `stage` takes it on another Timon.
  router.post('/export', (req, res) => {
    (async () => {
      reader();
      const parsed = ExportBodySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new RouteError('invalid', 'Expected a JSON body { "agents": ["name", …] } or { "all": true }.');
      }
      const exportCtx: ExportContext = ctx;
      const { archive, fileName, manifest } = await buildExport(exportCtx, parsed.data);
      res.status(200);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('X-Timon-Agents', String(manifest.agents.length));
      res.setHeader('Cache-Control', 'no-store');
      res.end(Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength));
    })().catch((err: unknown) => answerError(res, 'export', err));
  });

  const packRequestOf = (body: unknown): PackExportRequest => {
    const parsed = PackExportSchema.safeParse(body);
    const chosen = parsed.success ? [parsed.data.agents, parsed.data.all, parsed.data.team].filter((v) => v !== undefined).length : 0;
    if (!parsed.success || chosen !== 1) {
      throw new RouteError('invalid', 'Expected a JSON body with one of "agents", "all" or "team", a "pack" { "id", "label", … } and an optional "include".');
    }
    const { agents, all, team, pack, include } = parsed.data;
    const selection = agents ? { agents } : all ? { all: true as const } : { team: team! };
    return { ...selection, pack, ...(include ? { include } : {}) };
  };

  /** What a pack carries unless the request says otherwise; memories follow `exportMemoriesByDefault`. */
  const packDefaults = () => ({ ...PACK_INCLUDE_DEFAULTS, memories: booleanSetting(ctx, 'exportMemoriesByDefault', false) });

  // What a team pack of these agents will hold, before it is built.
  router.post('/export/pack/preview', (req, res) => {
    (async () => {
      reader();
      res.json(await previewPackExport(ctx, packRequestOf(req.body), packDefaults()));
    })().catch((err: unknown) => answerError(res, 'export/pack/preview', err));
  });

  // The team pack itself: a zip that installs as a plugin of kind team, unsigned.
  router.post('/export/pack', (req, res) => {
    (async () => {
      reader();
      const { archive, preview } = await buildPackExport(ctx, packRequestOf(req.body), packDefaults());
      res.status(200);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${preview.fileName}"`);
      res.setHeader('X-Timon-Agents', String(preview.agents.length));
      res.setHeader('Cache-Control', 'no-store');
      res.end(Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength));
    })().catch((err: unknown) => answerError(res, 'export/pack', err));
  });

  // The skill as a file: `SKILL.md`, the name an agent tool expects.
  router.get('/export-skill', (_req, res) => {
    (async () => {
      caller();
      res.status(200);
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${EXPORT_SKILL_FILE}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.end(EXPORT_SKILL);
    })().catch((err: unknown) => answerError(res, 'export-skill', err));
  });

  router.post('/discard', (req, res) => {
    (async () => {
      const owner = caller();
      const token = tokenOf(req.body);
      await staging.discard(owner, token);
      res.json({ discarded: true });
    })().catch((err: unknown) => answerError(res, 'discard', err));
  });

  // A folder the person picked in the app's folder browser, read for one file source.
  router.post('/folder/stage', (req, res) => {
    (async () => {
      const owner = person('A folder is picked by a signed-in person: an agent may not read one for an import.');
      // Like file names in the app's folder browser: reading files of the daemon's disk is a superadmin's gesture.
      if (ctx.user()?.is_superadmin !== true) {
        throw new RouteError('forbidden', 'Only an administrator of this Timon can import agents from a folder of its computer. Upload a zip of the folder instead.');
      }
      const parsed = FolderStageSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new RouteError('invalid', 'Expected a JSON body { "source": "markdown-agents" | "yaml-agents", "path": "<absolute folder>" }.');
      }
      const adapter = BUILTIN_SOURCES.find((s) => s.id === parsed.data.source && s.accepts.includes('dir'));
      if (!adapter) throw new RouteError('invalid', 'This source is not read from a folder.');
      const { zip, folder } = await readAgentFolder(parsed.data.path, adapter);
      if (!zip) {
        const body: FolderStageResponse = { folder, staged: null };
        res.status(200).json(body);
        return;
      }
      const staged = await staging.stage(owner, (async function* () { yield zip; })());
      const body: FolderStageResponse = { folder, staged };
      res.status(201).json(body);
    })().catch((err: unknown) => answerError(res, 'folder/stage', err));
  });

  router.get('/hermes', (_req, res) => {
    (async () => {
      caller();
      const found = await detectHermes();
      const body: HermesDetectResponse = found
        ? {
          found: true,
          label: found.label,
          profiles: found.profiles.map((p) => ({ name: p.name, displayName: p.name === HERMES_DEFAULT_PROFILE ? 'Hermes' : p.name })),
        }
        : { found: false, profiles: [] };
      res.json(body);
    })().catch((err: unknown) => answerError(res, 'hermes', err));
  });

  router.post('/hermes/stage', (req, res) => {
    (async () => {
      const owner = caller();
      const parsed = HermesStageSchema.safeParse(req.body ?? {});
      if (!parsed.success) throw new RouteError('invalid', 'Expected a JSON body { "profiles"?: ["default", …] } naming Hermes profiles.');
      const installation = await detectHermes();
      if (!installation) throw new RouteError('not_found', 'No Hermes installation was found on the machine the daemon runs on.');
      const names = parsed.data.profiles;
      if (names) {
        const known = new Set(installation.profiles.map((p) => p.name));
        const unknown = names.filter((n) => !known.has(n));
        if (unknown.length > 0) throw new RouteError('not_found', `No Hermes profile named ${unknown.slice(0, 5).join(', ')} was found.`);
      }
      const manifest = await readHermesManifest(installation, names);
      // The manifest goes through the same staging as an uploaded archive: one token,
      // a SHA-256, and preview/apply read exactly what was read from the disk here.
      const zip = zipSync({ [MANIFEST_FILE]: new TextEncoder().encode(JSON.stringify(manifest)) });
      const staged = await staging.stage(owner, (async function* () { yield zip; })());
      res.status(201).json(staged);
    })().catch((err: unknown) => answerError(res, 'hermes/stage', err));
  });
}
