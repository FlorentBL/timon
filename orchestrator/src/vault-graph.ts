import { realpathSync, type FSWatcher, readFileSync, readdirSync, statSync, watch } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { configuredVaults, isExcluded, isInsideRoot, type ResolvedVault } from './vault-root.js';

// One cache, one watcher per vault root: switching vaults in the view never
// drops the state of the others.
interface RootState {
  cachedGraph: VaultGraph | null;
  /** Exclusions the cached graph was built with: a change rebuilds it. */
  excludeKey: string;
  watcher: FSWatcher | null;
  watchInitialized: boolean;
  debounceTimer: ReturnType<typeof setTimeout> | null;
}
const states = new Map<string, RootState>();
function stateFor(root: string): RootState {
  let st = states.get(root);
  if (!st) {
    st = { cachedGraph: null, excludeKey: '', watcher: null, watchInitialized: false, debounceTimer: null };
    states.set(root, st);
  }
  return st;
}
/** Closes the watchers of vaults that are no longer declared. */
function pruneStates(live: ReadonlySet<string>): void {
  for (const [root, st] of states) {
    if (live.has(root)) continue;
    st.watcher?.close();
    if (st.debounceTimer) clearTimeout(st.debounceTimer);
    states.delete(root);
  }
}

/**
 * Closes every watcher and pending timer. On Linux a recursive watch is
 * emulated with one watcher per folder, added after `unref()` ran, so unref
 * alone cannot be trusted to let a test process exit: owners that end (tests,
 * shutdown) call this.
 */
export function closeVaultGraphWatchers(): void {
  pruneStates(new Set());
}

/** Separates a vault id from a note path in the ids of the combined view. */
export const VAULT_ID_SEP = '::';

export interface NoteNode {
  id: string;
  title: string;
  folder: string;
  tags: string[];
  degree: number;
  mtime: number;
  /** Id of the vault the note belongs to. */
  vault?: string;
}

interface Link {
  source: string;
  target: string;
}

export interface VaultGraph {
  nodes: NoteNode[];
  links: Link[];
  stats: { noteCount: number; linkCount: number; generatedAt: number };
}

// --- Front matter ---

function parseFrontMatter(content: string): { data: Record<string, string>; body: string } {
  if (!content.startsWith('---\n')) return { data: {}, body: content };
  const end = content.indexOf('\n---\n', 4);
  if (end === -1) return { data: {}, body: content };

  const fm = content.slice(4, end);
  const body = content.slice(end + 5);
  const data: Record<string, string> = {};

  for (const line of fm.split('\n')) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    data[key] = value;
  }

  return { data, body };
}

function parseTags(raw: string): string[] {
  const match = raw.match(/^\[(.*)\]$/);
  if (!match) return [];
  return match[1]!.split(',').map((t) => t.trim()).filter(Boolean);
}

// --- Wikilinks ---

const WIKILINK_RE = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;

export function extractWikilinks(content: string): string[] {
  const targets: string[] = [];
  let match: RegExpExecArray | null;
  WIKILINK_RE.lastIndex = 0;
  while ((match = WIKILINK_RE.exec(content)) !== null) {
    // `[[note#heading]]` / `[[note^blockid]]` point to the same note: without this
    // strip, the basename becomes "note#heading" and the link is dropped.
    const t = match[1]!.split(/[#^]/)[0]!.trim();
    if (t) targets.push(t);
  }
  return targets;
}

// --- Resolution ---

export function resolveWikilink(
  target: string,
  nodeMap: Map<string, NoteNode>,
  basenameIndex: Map<string, string[]>,
  sourceId: string,
): string | null {
  // Exact match on relative path (e.g. "wiki/projects/timon/foo")
  if (nodeMap.has(target)) return target;

  // Basename match
  const bn = basename(target);
  if (!bn) return null;

  const candidates = basenameIndex.get(bn);
  if (!candidates || candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;

  // Multiple candidates: prefer same folder as source
  const sourceFolder = dirname(sourceId);
  for (const c of candidates) {
    if (dirname(c) === sourceFolder) return c;
  }

  // Ambiguous: skip
  return null;
}

// --- Graph builder ---

function buildGraph(vault: ResolvedVault): VaultGraph {
  const root = vault.root;
  const nodes: NoteNode[] = [];
  const nodeMap = new Map<string, NoteNode>();
  const basenameIndex = new Map<string, string[]>();

  let files: string[] = [];
  try {
    files = readdirSync(root, {
      recursive: true,
      encoding: 'utf8',
    }).filter((f) => f.endsWith('.md') && !isExcluded(f, vault.exclude));
  } catch {
    return { nodes: [], links: [], stats: { noteCount: 0, linkCount: 0, generatedAt: Date.now() } };
  }

  // Content kept from the 1st pass to avoid a 2nd disk read per note.
  const contents = new Map<string, string>();

  // First pass: nodes
  for (const relPath of files) {
    let absPath: string;
    try { absPath = realpathSync(join(root, relPath)); } catch { continue; }
    if (!isInsideRoot(root, absPath)) continue;
    let content: string;
    let mtime: number;
    try {
      content = readFileSync(absPath, 'utf8');
      // statSync must stay inside the try: a note deleted between the readdir
      // and here would otherwise crash the whole buildGraph (→ HTTP 500).
      mtime = statSync(absPath).mtimeMs;
    } catch {
      continue;
    }

    const { data } = parseFrontMatter(content);
    const id = relPath.replace(/\.md$/, '');
    const title = data['title'] ?? basename(relPath, '.md');
    const segments = relPath.split(sep);
    const folder = segments.length > 1 ? (segments[0] ?? '') : '';
    const tags = data['tags'] ? parseTags(data['tags']) : [];
    contents.set(id, content);

    const node: NoteNode = { id, title, folder, tags, degree: 0, mtime, vault: vault.id };
    nodes.push(node);
    nodeMap.set(id, node);

    const bn = basename(relPath, '.md');
    const existing = basenameIndex.get(bn);
    if (existing) {
      existing.push(id);
    } else {
      basenameIndex.set(bn, [id]);
    }
  }

  // Second pass: links
  const links: Link[] = [];
  const linkSet = new Set<string>();

  for (const [sourceId, content] of contents) {
    const targets = extractWikilinks(content);

    for (const target of targets) {
      const resolved = resolveWikilink(target, nodeMap, basenameIndex, sourceId);
      if (!resolved) continue;

      const key = `${sourceId}->${resolved}`;
      if (linkSet.has(key)) continue;
      linkSet.add(key);

      links.push({ source: sourceId, target: resolved });
    }
  }

  // Compute degrees
  for (const link of links) {
    const src = nodeMap.get(link.source);
    const tgt = nodeMap.get(link.target);
    if (src) src.degree++;
    if (tgt) tgt.degree++;
  }

  return {
    nodes,
    links,
    stats: {
      noteCount: nodes.length,
      linkCount: links.length,
      generatedAt: Date.now(),
    },
  };
}

// --- Cache + invalidation ---

function invalidateCache(st: RootState): void {
  if (st.debounceTimer) clearTimeout(st.debounceTimer);
  st.debounceTimer = setTimeout(() => {
    st.cachedGraph = null;
  }, 2000);
  st.debounceTimer.unref();
}

function initWatcher(root: string, st: RootState): void {
  if (st.watchInitialized) return;
  try {
    st.watcher = watch(root, { recursive: true }, () => {
      invalidateCache(st);
    });
    // A watcher must not keep the daemon (or a test process) alive on its own.
    st.watcher.unref();
    // Flag set only on success: if the vault is missing at the first
    // call, the next call retries the watch instead of staying deaf for life.
    st.watchInitialized = true;
  } catch {
    // Vault inaccessible — graph stays empty, no crash
  }
}

export interface VaultNote {
  id: string;
  title: string;
  folder: string;
  content: string;
  mtime: number;
  vault?: string;
}

function pickVault(vaults: ResolvedVault[], vaultId: string | undefined): ResolvedVault | undefined {
  return vaults.find((v) => v.id === vaultId) ?? vaults[0];
}

/**
 * Reads a vault note by its id (= relative path without `.md`).
 * In the combined view the id carries its vault (`<vault>::<path>`).
 * Returns null if the note does not exist or if the id leaves ITS vault: each
 * vault keeps its own root, a link never reads across to another one.
 */
export function getVaultNote(id: string, vaultId?: string): VaultNote | null {
  const vaults = configuredVaults();
  let vault = pickVault(vaults, vaultId);
  let relId = id;
  const sepAt = id.indexOf(VAULT_ID_SEP);
  if (sepAt > 0) {
    const prefixed = vaults.find((v) => v.id === id.slice(0, sepAt));
    if (prefixed) { vault = prefixed; relId = id.slice(sepAt + VAULT_ID_SEP.length); }
  }
  if (!vault) return null;
  const root = vault.root;
  // The id comes from the URL: without this bound, `../../.ssh/id_rsa` would be readable.
  let absPath: string;
  try { absPath = realpathSync(resolve(root, `${relId}.md`)); } catch { return null; }
  if (absPath !== join(root, `${relId}.md`) || !isInsideRoot(root, absPath)) return null;
  if (isExcluded(`${relId}.md`, vault.exclude)) return null;

  let content: string;
  let mtime: number;
  try {
    content = readFileSync(absPath, 'utf8');
    mtime = statSync(absPath).mtimeMs;
  } catch {
    return null;
  }

  const { data } = parseFrontMatter(content);
  const segments = relId.split(sep);
  return {
    id,
    title: data['title'] ?? basename(relId),
    folder: segments.length > 1 ? (segments[0] ?? '') : '',
    content,
    mtime,
    vault: vault.id,
  };
}

function emptyGraph(): VaultGraph {
  return { nodes: [], links: [], stats: { noteCount: 0, linkCount: 0, generatedAt: Date.now() } };
}

function graphOf(vault: ResolvedVault): VaultGraph {
  const st = stateFor(vault.root);
  initWatcher(vault.root, st);
  const key = vault.exclude.join('\n');
  if (st.excludeKey !== key) { st.cachedGraph = null; st.excludeKey = key; }
  if (st.cachedGraph) return st.cachedGraph;
  const graph = buildGraph(vault);
  // An empty graph almost always comes from an unavailable vault: we do not
  // cache it, otherwise the orchestrator has to be restarted to get out of it.
  if (graph.stats.noteCount > 0) st.cachedGraph = graph;
  return graph;
}

/** `vaultId` = one vault, `'all'` = every vault side by side, absent = the first. */
export function getVaultGraph(vaultId?: string): VaultGraph {
  const vaults = configuredVaults();
  pruneStates(new Set(vaults.map((v) => v.root)));
  if (vaults.length === 0) return emptyGraph();
  if (vaultId !== 'all') {
    const vault = pickVault(vaults, vaultId);
    return vault ? graphOf(vault) : emptyGraph();
  }
  const nodes: NoteNode[] = [];
  const links: Link[] = [];
  for (const vault of vaults) {
    const g = graphOf(vault);
    const pre = `${vault.id}${VAULT_ID_SEP}`;
    for (const n of g.nodes) nodes.push({ ...n, id: pre + n.id });
    for (const l of g.links) links.push({ source: pre + l.source, target: pre + l.target });
  }
  return { nodes, links, stats: { noteCount: nodes.length, linkCount: links.length, generatedAt: Date.now() } };
}
