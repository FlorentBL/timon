/**
 * Source adapter for agent definitions written in YAML: an `agents.yaml`
 * whose top-level keys are agents, each with a `role`, a `goal` and a
 * `backstory`, and an optional `tasks.yaml` beside it. Written from the
 * public description of the format.
 *
 * Role, goal and backstory become the agent's identity; `llm` is kept as the
 * model hint. Tool names are code of the other framework: never applied,
 * named in a warning. Tasks have no place on an agent: each agent's tasks are
 * named in a warning, never imported. A field Timon has no use for is dropped
 * with its value.
 */
import { ManifestError, MANIFEST_FORMAT, MANIFEST_VERSION, type ManifestAgent } from '../manifest.js';
import {
  decodeText, listNames, plainText, slugKey, uniqueKey,
  type AdapterManifest, type AdapterTree, type SourceAdapter, type SourceAdapterResult,
} from './adapter.js';
import { FILE_SOURCE_APP, loadYaml } from './markdown-agents.js';

export const YAML_SOURCE_ID = 'yaml-agents';

const MAX = {
  agents: 100,
  /** An agent definition file is a few kilobytes; past this it is not one. */
  fileBytes: 1024 * 1024,
  displayName: 100,
  soul: 200_000,
  model: 200,
} as const;

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const clip = (text: string, max: number): string => (text.length > max ? text.slice(0, max) : text);
const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
/** A placeholder filled in at run time (`{topic}`), which an import cannot resolve. */
const PLACEHOLDER = /\{[A-Za-z_][A-Za-z0-9_]*\}/;
const FIELDS = ['role', 'goal', 'backstory'] as const;
/** The agents file, at any depth of what the user picked. */
export const AGENTS_FILE = /^(?:.*\/)?agents\.ya?ml$/;

function refuse(what: string): never {
  throw new ManifestError(plainText(`Not valid agent definitions: ${what}.`));
}

/** The parsed YAML of `path`, refusing what cannot be read. */
function yamlOf(tree: AdapterTree, path: string): unknown {
  const bytes = tree.files.get(path)!;
  if (bytes.length > MAX.fileBytes) refuse(`${path} is too large to be read`);
  const text = decodeText(bytes);
  if (text === null) refuse(`${path} is not UTF-8 text`);
  const doc = loadYaml(text);
  if (doc === undefined) refuse(`${path} is not valid YAML, or uses features an import does not read`);
  return doc;
}

const titleCase = (key: string): string => key.split(/[_\-\s]+/).filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');

/** Task names per agent key, from the `tasks.yaml` beside the agents file; the rest goes to `warnings`. */
function tasksOf(tree: AdapterTree, folder: string, warnings: string[]): Map<string, string[]> {
  const byAgent = new Map<string, string[]>();
  const path = [`${folder}tasks.yaml`, `${folder}tasks.yml`].find((p) => tree.files.has(p));
  if (!path) return byAgent;
  let doc: unknown;
  try {
    doc = yamlOf(tree, path);
  } catch (err) {
    if (!(err instanceof ManifestError)) throw err;
    warnings.push(`${path} could not be read: its tasks are not listed.`);
    return byAgent;
  }
  if (!isObject(doc)) return byAgent;
  const orphans: string[] = [];
  for (const [name, task] of Object.entries(doc)) {
    const agent = isObject(task) ? str(task.agent) : null;
    if (agent === null) orphans.push(name);
    else byAgent.set(agent, [...(byAgent.get(agent) ?? []), name]);
  }
  if (orphans.length > 0) warnings.push(`Tasks with no agent are not imported: ${listNames(orphans)}.`);
  return byAgent;
}

export function yamlAgentsToManifest(tree: AdapterTree): SourceAdapterResult {
  const found = [...tree.files.keys()].filter((p) => AGENTS_FILE.test(p)).sort();
  if (found.length === 0) refuse('no agents.yaml file');
  if (found.length > 1) refuse(`several agents files (${listNames(found)}): import one folder at a time`);
  const path = found[0]!;
  const doc = yamlOf(tree, path);
  if (!isObject(doc) || !Object.values(doc).some((v) => isObject(v) && FIELDS.some((f) => str(v[f])))) {
    refuse(`${path} holds no agent with a role, a goal or a backstory`);
  }

  const warnings: string[] = [];
  const tasks = tasksOf(tree, path.slice(0, path.lastIndexOf('/') + 1), warnings);
  const agents: ManifestAgent[] = [];
  const keys = new Set<string>();
  let placeholders = false;
  for (const [name, entry] of Object.entries(doc)) {
    if (!isObject(entry) || !FIELDS.some((f) => str(entry[f]))) {
      warnings.push(`${clip(name, MAX.displayName)} is not an agent definition (no role, goal or backstory), not imported.`);
      continue;
    }
    if (agents.length >= MAX.agents) {
      warnings.push(`More than ${MAX.agents} agents: ${clip(name, MAX.displayName)} and the next ones are not imported.`);
      break;
    }
    const key = uniqueKey(slugKey(name) || 'agent', keys);
    const displayName = clip(plainText(titleCase(name)) || plainText(name) || key, MAX.displayName);
    const owner = `Agent "${displayName}"`;
    const [role, goal, backstory] = FIELDS.map((f) => str(entry[f]));
    const soul = [role && `Role: ${role}`, goal && `Goal: ${goal}`, backstory].filter(Boolean).join('\n\n');
    placeholders ||= PLACEHOLDER.test(soul);

    if (entry.tools !== undefined) warnings.push(`${owner}: its tools are code of the other framework, with no equivalent here, and were not imported.`);
    const own = tasks.get(name) ?? [];
    tasks.delete(name);
    if (own.length > 0) warnings.push(`${owner}: its tasks (${listNames(own)}) are not imported; a pipeline can be made for them in Timon.`);

    const agent: ManifestAgent = {
      key,
      displayName,
      soul: clip(soul, MAX.soul),
      sourceRef: `yaml-agent:${clip(plainText(name) || key, 280)}`,
    };
    // `llm` may also be a settings block (temperature, endpoint…): only a model name is kept.
    const model = str(entry.llm);
    if (model) agent.hints = { model: clip(model, MAX.model) };
    else if (entry.llm !== undefined) warnings.push(`${owner}: its model settings are not a model name and were not imported.`);
    agents.push(agent);
  }
  for (const [agent, names] of tasks) warnings.push(`Tasks of ${clip(agent, MAX.displayName)}, which is not an agent of ${path}, are not imported: ${listNames(names)}.`);
  if (placeholders) warnings.push('Some texts hold placeholders filled in at run time ({topic}…): they stay in the imported text as they are.');
  if (agents.length === 0) refuse(`${path} holds no agent with a role, a goal or a backstory`);

  const manifest: AdapterManifest = { format: MANIFEST_FORMAT, version: MANIFEST_VERSION, source: { app: FILE_SOURCE_APP }, agents };
  return { manifest, warnings: warnings.map(plainText) };
}

export const YAML_WANTS: readonly string[] = ['**/agents.yaml', '**/agents.yml', '**/tasks.yaml', '**/tasks.yml'];

export const yamlAgentsSource: SourceAdapter = {
  id: YAML_SOURCE_ID,
  // Prefixes the adapter's errors, which the user reads.
  label: 'Agent definitions (YAML)',
  accepts: ['zip', 'dir'],
  detect: ['**/agents.yaml', '**/agents.yml'],
  wants: YAML_WANTS,
  toManifest: yamlAgentsToManifest,
};
