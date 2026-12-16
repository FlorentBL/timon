/**
 * The import engine: reads a `timon-agent-import` v1 manifest, previews it,
 * applies it. One import at a time per daemon: two applies planning names in
 * parallel would both pick the same free one.
 */
import type { PluginContext } from '@timon-ai/sdk';
import { applyPlan } from './apply.js';
import type { ApplyResponse, ImportOptions, ImportPreview, PackPreview, PreviewProject } from './contract.js';
import { MANIFEST_FILE, ManifestError, NO_AGENT_EXPORT, parseManifestText, type AgentImportManifest } from './manifest.js';
import {
  applyPack, createInstallations, packManifest, packOptions, packVariables, planPipelines, planRoles, resolveTarget,
} from './pack.js';
import { planImport, type EngineContext } from './plan.js';
import { ReaderError, compileGlob, globMatches, type SourceTree } from './readers/policy.js';
import { readZipFile } from './readers/zip.js';
import { createRecords, trackAgents } from './records.js';
import { BUILTIN_SOURCES, manifestFromSource, type SourceAdapter } from './sources/index.js';

/** A manifest is text: past this it is not one. */
export const MANIFEST_MAX_BYTES = 10 * 1024 * 1024;

/** Detection reads only the files a source is recognised by: a few kilobytes, whatever the archive holds. */
async function readZip(path: string, wants: readonly string[]): Promise<SourceTree> {
  try {
    return await readZipFile(path, wants);
  } catch (err) {
    if (err instanceof ReaderError) throw new ManifestError(`The archive cannot be read: ${err.message}.`);
    throw err;
  }
}

/**
 * The manifest of a staged archive: `timon-agent-import.json` at its root, or
 * what the source adapter that recognises the archive makes of it. Throws a
 * `ManifestError` the user can act on.
 */
export async function readManifestFromZip(
  path: string,
  sources: readonly SourceAdapter[] = BUILTIN_SOURCES,
): Promise<AgentImportManifest> {
  const zipSources = sources.filter((s) => s.accepts.includes('zip'));
  const detect = [MANIFEST_FILE, ...zipSources.flatMap((s) => s.detect)];
  const found = await readZip(path, detect);
  const bytes = found.files.get(MANIFEST_FILE);
  if (bytes) {
    if (bytes.length > MANIFEST_MAX_BYTES) throw new ManifestError(`${MANIFEST_FILE} is too large to be read.`);
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new ManifestError(`${MANIFEST_FILE} is not UTF-8 text.`);
    }
    return parseManifestText(text);
  }
  if (found.skipped.some((s) => s.path === MANIFEST_FILE)) throw new ManifestError(`${MANIFEST_FILE} is too large to be read.`);

  const present = [...found.files.keys()].map((p) => p.split('/'));
  const source = zipSources.find((s) => s.detect.some((glob) => {
    const compiled = compileGlob(glob);
    return present.some((segments) => globMatches(compiled, segments));
  }));
  if (!source) {
    // Only the format of Timon is named: what other sources detect is theirs to recognise.
    throw new ManifestError(`${NO_AGENT_EXPORT}.`);
  }
  return manifestFromSource(source, await readZip(path, source.wants));
}

/**
 * The projects the assistant offers in its list, by label. A refusal or a host
 * without projects is no reason to fail a preview: the list is empty and the
 * assistant falls back to a typed slug.
 */
async function projectsOf(ctx: PluginContext): Promise<PreviewProject[]> {
  try {
    const projects = await ctx.projects.list();
    return projects
      .map((p) => ({ slug: p.slug, name: p.name }))
      .sort((a, b) => (a.name ?? a.slug).localeCompare(b.name ?? b.slug) || a.slug.localeCompare(b.slug));
  } catch (err) {
    ctx.log.warn('projects could not be listed for the preview:', err instanceof Error ? err.message : 'unknown error');
    return [];
  }
}

export type Engine = {
  preview(manifest: AgentImportManifest, options?: ImportOptions): Promise<ImportPreview>;
  apply(manifest: AgentImportManifest, options?: ImportOptions): Promise<ApplyResponse>;
  /** A team pack's document, under the pack rules, for `owner`'s installation (`pack.ts`). */
  previewPack(manifest: AgentImportManifest, options: ImportOptions, pack: PackPreview, owner: string): Promise<ImportPreview>;
  applyPack(manifest: AgentImportManifest, options: ImportOptions, pack: PackPreview, owner: string): Promise<ApplyResponse>;
};

/**
 * A boolean setting of the plugin (`timon.settings` of its package.json),
 * read at each call so a change in Settings applies at once; `fallback` when
 * it cannot be read.
 */
export function booleanSetting(ctx: Pick<PluginContext, 'settings'>, key: string, fallback: boolean): boolean {
  try {
    const value = ctx.settings.get(key);
    return typeof value === 'boolean' ? value : fallback;
  } catch {
    return fallback;
  }
}

export function createEngine(ctx: PluginContext): Engine {
  const records = createRecords(ctx.storage.kv);
  const installations = createInstallations(ctx.storage.kv);
  trackAgents(ctx, records);
  const engineCtx: EngineContext = ctx;
  let queue: Promise<unknown> = Promise.resolve();
  const memories = (): boolean => booleanSetting(ctx, 'importMemoriesByDefault', true);
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };
  return {
    preview: (manifest, options) => serial(async () => {
      const { preview } = await planImport(engineCtx, records, manifest, options, undefined, memories());
      return { ...preview, projects: await projectsOf(ctx) };
    }),
    apply: (manifest, options) => serial(async () => applyPlan(engineCtx, records, await planImport(engineCtx, records, manifest, options, undefined, memories()))),
    previewPack: (manifest, options, pack, owner) => serial(async () => {
      // An update stays on its project; a first install shows the target chosen so far.
      const before = pack.fresh ? null : await installations.get(owner, pack.id, pack.installation);
      const project = before ? before.project : options.target ? await resolveTarget(ctx, options.target, pack, false) : null;
      const variables = await packVariables(ctx, project, options.target, pack);
      const plan = await planImport(engineCtx, records, packManifest(manifest, pack, owner), packOptions(options, pack), { project, variables }, memories());
      const names = new Map(plan.agents.map((a) => [a.source.key, a.finalName]));
      const warnings = [...plan.preview.warnings];
      const roles = await planRoles(ctx, manifest, names, project, before?.target ?? options.target?.kind ?? null, options.roles, warnings);
      return { ...plan.preview, warnings, roles, pipelines: planPipelines(manifest, names), projects: await projectsOf(ctx) };
    }),
    applyPack: (manifest, options, pack, owner) => serial(() => applyPack(ctx, installations, records, owner, pack, manifest, options, async (project, variables) => {
      const plan = await planImport(engineCtx, records, packManifest(manifest, pack, owner), packOptions(options, pack), { project, variables }, memories());
      const provenance = { id: pack.id, version: pack.version, author: pack.author, label: pack.label, installation: pack.installation };
      return applyPlan(engineCtx, records, { ...plan, provenance });
    })),
  };
}
