/**
 * The Secrets page as a vault (mock-up v4, 15/12/2026): folders on the left,
 * one item per VALUE in the middle, the sheet of that value on the right. The
 * operator reads "who can use it" in words; the stored model (a general value,
 * values of their own, conditions) never shows as such.
 *
 * Pure functions over `./secrets`, kept free of React so `npm test` covers them.
 */

import { compareText } from './intl';
import {
  backendConditions,
  createdByAgent,
  expiryOf,
  isDaemonOnly,
  isUnusable,
  recipientsOf,
  type SecretGroup,
  type SecretSummary,
  type Translate,
} from './secrets';

const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRY_WARNING_DAYS = 7;
/** A value handed to agents that none of them used for this long probably serves nothing. */
export const UNUSED_DAYS = 30;
/** A value older than this is worth renewing at its provider. */
export const STALE_DAYS = 180;

/** An agent of the instance and the project it belongs to, if any. */
export type AgentRef = { name: string; project?: string | null };

/** A folder of the left column. Projects are `project:<slug>`. */
export type FolderId = 'all' | 'todo' | 'everyone' | 'plugins' | 'none' | `project:${string}`;

/** What an item asks of the operator, if anything. */
export type ItemAlert =
  | { kind: 'unusable'; backends: string[] }
  | { kind: 'unopened'; agent: string }
  | { kind: 'expired'; at: number }
  | { kind: 'expiring'; at: number; days: number }
  /** Handed to agents, unused for `days` days; `never` when no use was ever recorded. */
  | { kind: 'unused'; days: number; never: boolean }
  /** The value has not changed for `months` months. */
  | { kind: 'stale'; months: number; since: number };

export type VaultItem = {
  row: SecretSummary;
  group: SecretGroup;
  /** The folders it is listed in, besides "all". */
  folders: FolderId[];
  alert: ItemAlert | null;
};

function projectOfAgent(agent: string, agents: readonly AgentRef[]): string | null {
  return agents.find((a) => a.name === agent)?.project ?? null;
}

export function alertOf(row: SecretSummary, group: SecretGroup, now: number = Date.now()): ItemAlert | null {
  if (isUnusable(row)) return { kind: 'unusable', backends: backendConditions(row) };
  const end = expiryOf(row);
  if (end !== null && end < now) return { kind: 'expired', at: end };
  if (end !== null && end - now < EXPIRY_WARNING_DAYS * DAY_MS) {
    return { kind: 'expiring', at: end, days: Math.max(1, Math.ceil((end - now) / DAY_MS)) };
  }
  const maker = createdByAgent(row.note);
  if (maker && isDaemonOnly(row) && backendConditions(row).length === 0 && !group.general) {
    return { kind: 'unopened', agent: maker };
  }
  return usageAlert(row, now);
}

/** When the value last changed: the daemon's own date, else the creation. */
export function valueSetAt(row: SecretSummary): number | null {
  return row.value_set_at ?? row.created_at ?? null;
}

/**
 * The quieter advice, after anything that blocks: a value agents receive but
 * never use (likely left over), then a value nobody renewed for months. A value
 * kept for Timon alone or for a backend has no recorded use to judge by.
 */
function usageAlert(row: SecretSummary, now: number): ItemAlert | null {
  if (!row.configured) return null;
  const delivered = recipientsOf(row).length > 0 && backendConditions(row).length === 0;
  const born = row.created_at ?? null;
  if (delivered && born !== null && now - born >= UNUSED_DAYS * DAY_MS) {
    const last = row.last_used_at ?? null;
    if (last === null) return { kind: 'unused', days: Math.floor((now - born) / DAY_MS), never: true };
    if (now - last >= UNUSED_DAYS * DAY_MS) return { kind: 'unused', days: Math.floor((now - last) / DAY_MS), never: false };
  }
  const since = valueSetAt(row);
  if (since !== null && now - since >= STALE_DAYS * DAY_MS) {
    return { kind: 'stale', months: Math.floor((now - since) / (30 * DAY_MS)), since };
  }
  return null;
}

/**
 * Where a value is filed. Shared with every agent: "All agents". For a project
 * or one of its agents: that project. Waiting for the agent that made it: that
 * agent's project. Nobody, or a backend's own credentials: "No agent".
 */
export function foldersOf(row: SecretSummary, agents: readonly AgentRef[]): FolderId[] {
  const out = new Set<FolderId>();
  if (backendConditions(row).length > 0) return ['none'];
  for (const g of recipientsOf(row)) {
    if (g.scope_kind === 'everyone') out.add('everyone');
    else if (g.scope_kind === 'project' && g.scope_ref) out.add(`project:${g.scope_ref}`);
    else if (g.scope_kind === 'agent' && g.scope_ref) {
      const p = projectOfAgent(g.scope_ref, agents);
      out.add(p ? `project:${p}` : 'everyone');
    } else if (g.scope_kind === 'plugin') out.add('plugins');
  }
  if (isDaemonOnly(row)) {
    const maker = createdByAgent(row.note);
    const p = maker ? projectOfAgent(maker, agents) : null;
    out.add(p ? `project:${p}` : 'none');
  }
  return [...out];
}

/** One item per value, sorted by name, then the shared value before the others. */
export function buildItems(groups: readonly SecretGroup[], agents: readonly AgentRef[], now: number = Date.now()): VaultItem[] {
  const items: VaultItem[] = [];
  for (const group of groups) {
    const rows = group.general ? [...group.rows.filter((r) => r !== group.general), group.general] : group.rows;
    for (const row of rows) items.push({ row, group, folders: foldersOf(row, agents), alert: alertOf(row, group, now) });
  }
  return items;
}

export function inFolder(item: VaultItem, folder: FolderId): boolean {
  if (folder === 'all') return true;
  if (folder === 'todo') return item.alert !== null;
  return item.folders.includes(folder);
}

/** The projects that have a folder, by name. */
export function projectFolders(items: readonly VaultItem[]): string[] {
  const slugs = new Set<string>();
  for (const item of items) for (const f of item.folders) if (f.startsWith('project:')) slugs.add(f.slice('project:'.length));
  return [...slugs].sort(compareText);
}

/** A workspace of the instance, as `/api/ui/workspaces` gives it. */
export type WorkspaceRef = { slug: string; name: string; color?: string | null; logo?: string | null };

/** One workspace in the folder column: its project folders and how many items they hold. */
export type FolderGroup = {
  /** null: the projects that belong to no workspace ("To sort"). */
  workspace: WorkspaceRef | null;
  projects: string[];
  /** Items in at least one of these projects, each counted once. */
  count: number;
};

/** Past this many project folders, the workspaces start folded. */
export const FOLD_PAST = 8;

/**
 * The project folders grouped by workspace, in the workspaces' order, the
 * projects without one last. Null when no project folder has a workspace:
 * the column then lists the projects flat, as before workspaces existed.
 */
export function folderGroups(
  items: readonly VaultItem[],
  projectWorkspace: ReadonlyMap<string, string | null | undefined>,
  workspaces: readonly WorkspaceRef[],
): FolderGroup[] | null {
  const slugs = projectFolders(items);
  const known = new Map(workspaces.map((w) => [w.slug, w]));
  const bySpace = new Map<string | null, string[]>();
  for (const slug of slugs) {
    const ws = projectWorkspace.get(slug) ?? null;
    const key = ws !== null && known.has(ws) ? ws : null;
    bySpace.set(key, [...(bySpace.get(key) ?? []), slug]);
  }
  if (bySpace.size === 0 || (bySpace.size === 1 && bySpace.has(null))) return null;
  const count = (projects: string[]): number =>
    items.filter((i) => projects.some((p) => i.folders.includes(`project:${p}`))).length;
  const groups: FolderGroup[] = [];
  for (const w of workspaces) {
    const projects = bySpace.get(w.slug);
    if (projects) groups.push({ workspace: w, projects, count: count(projects) });
  }
  const loose = bySpace.get(null);
  if (loose) groups.push({ workspace: null, projects: loose, count: count(loose) });
  return groups;
}

/** The key a group is folded under in the browser; "-" for the projects without workspace. */
export function groupKey(group: FolderGroup): string {
  return group.workspace?.slug ?? '-';
}

/**
 * Whether a group shows its projects. What the operator chose wins; otherwise
 * a long column starts folded. The group of the open folder is always open:
 * the operator must see where they are.
 */
export function groupOpen(group: FolderGroup, folder: FolderId, chosen: Readonly<Record<string, boolean>>, projectCount: number): boolean {
  if (folder.startsWith('project:') && group.projects.includes(folder.slice('project:'.length))) return true;
  const own = chosen[groupKey(group)];
  if (own !== undefined) return own;
  return projectCount <= FOLD_PAST;
}

/** Search over the name, the note and the sentence; every word must match. */
export function searchItems(items: readonly VaultItem[], query: string, sentence: (item: VaultItem) => string): VaultItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...items];
  return items.filter((item) => {
    const hay = [item.row.name, item.row.note ?? '', sentence(item)].join(' ').toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/**
 * "Who can use it", in one line: "All agents", "Project api-backend",
 * "Agent api-backend.main", "Codex only", "No agent". A shared value whose
 * name has values for some projects says "except" them.
 */
export function whoLine(item: VaultItem, translate: Translate, backendName: (id: string) => string = (id) => id): string {
  const { row, group } = item;
  const backends = backendConditions(row);
  if (backends.length > 0) return translate('secretsPage.vault.who.backendOnly', { backend: backends.map(backendName).join(', ') });
  const recipients = recipientsOf(row);
  if (recipients.length === 0) return translate('secretsPage.vault.who.nobody');
  const parts = recipients.map((g) =>
    g.scope_kind === 'everyone'
      ? translate('secretsPage.vault.who.everyone')
      : g.scope_kind === 'project'
        ? translate('secretsPage.vault.who.project', { name: g.scope_ref ?? '' })
        : g.scope_kind === 'agent'
          ? translate('secretsPage.vault.who.agent', { name: g.scope_ref ?? '' })
          : translate('secretsPage.vault.who.plugin', { name: g.scope_ref ?? '' }),
  );
  let line = parts.join(', ');
  if (row === group.general) {
    const others = group.apart.flatMap((r) => recipientsOf(r).map((g) => g.scope_ref ?? '')).filter(Boolean);
    if (others.length > 0) line = translate('secretsPage.vault.who.except', { base: line, names: others.join(', ') });
  }
  if (row.mode === 'broker') line = translate('secretsPage.vault.who.brokered', { base: line });
  return line;
}

/** The note the operator wrote, or null when it is a stamp Timon put there
 *  itself (`created by <agent>…`, `imported from <file>`): the sheet says that
 *  in its own words, in the operator's language. */
export function userNote(note: string | null | undefined): string | null {
  const text = (note ?? '').trim();
  if (!text || /^(created by|requested by|imported from) /i.test(text)) return null;
  return text;
}

/** Brands a name often starts with or contains: their usual two letters. */
const BRANDS: Record<string, string> = {
  GITHUB: 'GH', GITLAB: 'GL', OPENAI: 'OA', ANTHROPIC: 'AN', CLAUDE: 'CL', CODEX: 'CX', GEMINI: 'GE',
  FIREBASE: 'FB', STRIPE: 'ST', SLACK: 'SL', TELEGRAM: 'TG', DISCORD: 'DC', SENTRY: 'SE', NOTION: 'NO',
  GOOGLE: 'GO', AWS: 'AW', CLOUDFLARE: 'CF', VERCEL: 'VE', SUPABASE: 'SB', MISTRAL: 'MI', KEYSTORE: 'KS',
};
/** Words that name nothing on their own: the tile skips them. */
const FILLER = new Set(['APP', 'API', 'MY', 'THE', 'KEY', 'TOKEN', 'SECRET', 'PASSWORD']);

/** The two letters of an item's tile, like a site's icon in a password manager. */
export function tileOf(name: string): string {
  const words = name.split('_').filter(Boolean);
  for (const w of words) if (BRANDS[w]) return BRANDS[w]!;
  const word = words.find((w) => !FILLER.has(w)) ?? words[0] ?? name;
  return word.slice(0, 2).toUpperCase();
}
