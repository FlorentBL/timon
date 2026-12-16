/**
 * A folder the person picked on the daemon's machine, read for one file
 * source: the folder reader (deny list, the source's `wants` only, no link
 * followed, the reader's ceilings) walks it, the recognised files are kept as
 * they are in a zip, which goes through the same staging, preview and apply as
 * an uploaded one. Nothing else of the disk is read: the walk only enters
 * folders where one of the source's `wants` can still match.
 */
import { zipSync } from 'fflate';
import type { FolderListing, FolderPassedOver } from './contract.js';
import type { ReaderLimits } from './readers/limits.js';
import { readDirSource } from './readers/dir.js';
import { isMarkdownAgentFile, isSkillFile, MARKDOWN_SOURCE_ID } from './sources/markdown-agents.js';
import { AGENTS_FILE, YAML_SOURCE_ID } from './sources/yaml-agents.js';
import type { SourceAdapter } from './sources/adapter.js';

/** Each list of the answer: a project with hundreds of notes is summed up, not sent whole. */
export const FOLDER_LIST_MAX = 200;

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);

/** Which files of `files` the source imports, and why the others are passed over. */
function classify(adapter: SourceAdapter, files: ReadonlyMap<string, Uint8Array>): { recognised: string[]; passedOver: FolderPassedOver[] } {
  const recognised: string[] = [];
  const passedOver: FolderPassedOver[] = [];
  if (adapter.id === MARKDOWN_SOURCE_ID) {
    for (const [path, bytes] of files) {
      if (isSkillFile(path)) passedOver.push({ path, reason: 'skill-file' });
      else if (isMarkdownAgentFile(path, bytes)) recognised.push(path);
      else passedOver.push({ path, reason: 'not-agent-file' });
    }
  } else if (adapter.id === YAML_SOURCE_ID) {
    const agentFolders = new Set([...files.keys()].filter((p) => AGENTS_FILE.test(p)).map(folderOf));
    for (const path of files.keys()) {
      // A tasks file only makes sense beside the agents it names.
      if (AGENTS_FILE.test(path) || agentFolders.has(folderOf(path))) recognised.push(path);
      else passedOver.push({ path, reason: 'no-agents-file' });
    }
  } else {
    throw new Error(`${adapter.id} is not read from a folder`);
  }
  return { recognised, passedOver };
}

/**
 * Reads `root` for `adapter`: the zip of the recognised files (`null` when
 * there is none) and the listing the preview shows. Throws a `ReaderError`
 * for a missing folder or one past the reader's ceilings.
 */
export async function readAgentFolder(
  root: string,
  adapter: SourceAdapter,
  limits?: Partial<ReaderLimits>,
): Promise<{ zip: Uint8Array | null; folder: FolderListing }> {
  const tree = await readDirSource(root, adapter.wants, { limits });
  const { recognised, passedOver } = classify(adapter, tree.files);
  const all = [...passedOver, ...tree.skipped].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const folder: FolderListing = {
    recognised: recognised.slice(0, FOLDER_LIST_MAX),
    passedOver: all.slice(0, FOLDER_LIST_MAX),
    more: Math.max(0, recognised.length - FOLDER_LIST_MAX) + Math.max(0, all.length - FOLDER_LIST_MAX),
  };
  if (recognised.length === 0) return { zip: null, folder };
  const zip = zipSync(Object.fromEntries(recognised.map((path) => [path, tree.files.get(path)!])));
  return { zip, folder };
}
