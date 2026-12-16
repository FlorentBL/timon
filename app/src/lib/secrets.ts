/**
 * Front-end model of the secrets vault (spec `docs/SECRETS-VAULT.md` §9.2, and
 * the 15/12/2026 rework of the page).
 *
 * Write-only by construction: `SecretSummary` has no `value` field at all, so
 * pre-filling the value input isn't a convention to remember — it doesn't
 * type-check. The list/get API never returns a value; the only way back is the
 * password-gated `reveal` call (16/10/2026 amendment), whose result lives in
 * `reveal-dialog.tsx` state and never enters these types, so it cannot reach a
 * PUT body.
 *
 * The page shows one line per NAME. A row of the vault is one value of that
 * name: the general one (`everyone`), or a value of its own for a project, an
 * agent or a plugin. Who receives a value (its recipients) and the conditions
 * on it (a backend, an end date) are two separate things on the wire, and stay
 * separate here.
 *
 * Kept free of React so `npm test` (glob `src/lib/*.test.ts`, node:test, no
 * jsdom) can cover it.
 */

import { compareText } from './intl';

export type SecretMode = 'inject' | 'broker';

/** `global` and `backend` are the spellings of before the rework: the daemon
 *  still accepts them on write and `normalizeGrant` reads them as today's. */
export type ScopeKind = 'everyone' | 'project' | 'agent' | 'plugin' | 'global' | 'backend';

/** What an operator can open a secret to. */
export type RecipientKind = 'everyone' | 'project' | 'agent' | 'plugin';

export type SecretGrant = {
  scope_kind: ScopeKind;
  /** Project slug, agent name or plugin id. Absent for `everyone`. */
  scope_ref?: string | null;
};

export type ConditionKind = 'backend' | 'expires_at';

/** `ref` is a backend id, or the end date as a ms epoch in text. */
export type SecretCondition = { kind: ConditionKind; ref: string };

/** Row of `GET /api/secrets` (§9.1). No `value` — deliberately. */
export type SecretSummary = {
  id: string;
  name: string;
  mode: SecretMode;
  grants: SecretGrant[];
  conditions?: SecretCondition[];
  /** ms epoch after which nobody receives the value, or null. */
  expires_at?: number | null;
  expired?: boolean;
  configured: boolean;
  created_at?: number;
  updated_at: number;
  /** When the value itself last changed (ms epoch). A daemon older than this
   *  field leaves it out; access changes never move it. */
  value_set_at?: number;
  /** Last injection or brokered call that went through (ms epoch), or null. */
  last_used_at?: number | null;
  note?: string | null;
  /** Set by the daemon on a row nothing can use as it is stored (`broker_with_backend_condition`). */
  unusable?: boolean;
  unusable_reason?: string;
  /** S.5 stores the spec as opaque JSON text and hands it back as such
   *  (`toPublicSecret`, `store.ts`), so the front parses it. `value` is the one
   *  field that never comes back; the spec is not a secret. */
  broker_spec?: string | BrokerSpec | null;
};

/** §9.2 — UI presets. The operator never has to write an injection template
 *  by hand; `advanced` is the escape hatch that still does, as JSON. */
export type BrokerPreset = 'bearer' | 'git' | 'header' | 'advanced';

/** The daemon only injects into a header (`broker-spec.ts`): a value in a query
 *  string would end up in access logs, so there is no query kind. */
export type BrokerInject = { kind: 'header'; name: string; template: string };

export type BrokerSpec =
  | { type: 'http'; hosts: string[]; inject: BrokerInject }
  | { type: 'git'; hosts: string[] };

/** §3.6 — the name is an environment variable identifier, so injection needs
 *  no transformation. Same regex as the write API. */
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]*$/;

export const SECRET_MODES: SecretMode[] = ['inject', 'broker'];

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

/* ── Recipients ──────────────────────────────────────────────────────────── */

export const RECIPIENT_KINDS: RecipientKind[] = ['everyone', 'project', 'agent', 'plugin'];

/** Built by template in the UI, therefore invisible to a source scan — the
 *  i18n coverage test resolves these maps entry by entry. */
export const RECIPIENT_LABEL_KEYS: Record<RecipientKind, string> = {
  everyone: 'secretsPage.recipient.everyone',
  project: 'secretsPage.recipient.project',
  agent: 'secretsPage.recipient.agent',
  plugin: 'secretsPage.recipient.plugin',
};

export const RECIPIENT_NAMED_KEYS: Record<Exclude<RecipientKind, 'everyone'>, string> = {
  project: 'secretsPage.recipient.projectNamed',
  agent: 'secretsPage.recipient.agentNamed',
  plugin: 'secretsPage.recipient.pluginNamed',
};

export const RECIPIENT_THE_KEYS: Record<Exclude<RecipientKind, 'everyone'>, string> = {
  project: 'secretsPage.recipient.theProject',
  agent: 'secretsPage.recipient.theAgent',
  plugin: 'secretsPage.recipient.thePlugin',
};

export const PLUGIN_AGENT_PREFIX = 'plugin:';

/** A grant in today's spelling: `global` is `everyone`, `agent:plugin:<id>` is
 *  `plugin:<id>`. A `backend` grant is a condition now and is never a recipient. */
export function normalizeGrant(grant: SecretGrant): SecretGrant {
  if (grant.scope_kind === 'global' || grant.scope_kind === 'everyone') {
    return { scope_kind: 'everyone', scope_ref: null };
  }
  const ref = (grant.scope_ref ?? '').trim();
  if (grant.scope_kind === 'agent' && ref.startsWith(PLUGIN_AGENT_PREFIX)) {
    return { scope_kind: 'plugin', scope_ref: ref.slice(PLUGIN_AGENT_PREFIX.length) };
  }
  return { scope_kind: grant.scope_kind, scope_ref: ref };
}

/** The recipients of a row, in today's spelling. */
export function recipientsOf(secret: Pick<SecretSummary, 'grants'>): SecretGrant[] {
  return secret.grants.filter((g) => g.scope_kind !== 'backend').map(normalizeGrant);
}

/** Stable identity of a grant, used for dedup, keys and removal. */
export function grantKey(grant: SecretGrant): string {
  const g = normalizeGrant(grant);
  return g.scope_kind === 'everyone' ? 'everyone' : `${g.scope_kind}:${g.scope_ref ?? ''}`;
}

/** The scope string the grant routes read (`everyone`, `project:<slug>`…). */
export function scopeSpec(kind: RecipientKind, ref: string): string {
  return kind === 'everyone' ? 'everyone' : `${kind}:${ref.trim()}`;
}

export function recipientIsEveryone(secret: Pick<SecretSummary, 'grants'>): boolean {
  return recipientsOf(secret).some((g) => g.scope_kind === 'everyone');
}

/** The plugin id a grant names, or null for any other grant. */
export function pluginOfGrant(grant: SecretGrant): string | null {
  const g = normalizeGrant(grant);
  return g.scope_kind === 'plugin' ? g.scope_ref || null : null;
}

/** "Plugin Mob" — the plugin as the operator reads it, never `agent:plugin:`. */
export function pluginRecipientLabel(plugin: string, translate: Translate): string {
  return translate('secretsPage.recipient.pluginNamed', { name: plugin });
}

/** One recipient as a short phrase: "All agents", "Project timonteam". */
export function recipientLabel(grant: SecretGrant, translate: Translate): string {
  const g = normalizeGrant(grant);
  if (g.scope_kind === 'everyone') return translate(RECIPIENT_LABEL_KEYS.everyone);
  return translate(RECIPIENT_NAMED_KEYS[g.scope_kind as Exclude<RecipientKind, 'everyone'>], { name: g.scope_ref ?? '' });
}

/** One recipient inside a sentence: "the project timonteam", "the plugin Mob". */
export function recipientThe(grant: SecretGrant, translate: Translate): string {
  const g = normalizeGrant(grant);
  if (g.scope_kind === 'everyone') return translate('secretsPage.phrase.theAgents');
  return translate(RECIPIENT_THE_KEYS[g.scope_kind as Exclude<RecipientKind, 'everyone'>], { name: g.scope_ref ?? '' });
}

/** What a plugin consent card asks (`/secrets?grant=<NAME>&plugin=<id>`). */
export type PluginGrantRequest = { name: string; plugin: string };

/** The request carried by the URL, or null when it is absent or malformed. */
export function pluginGrantRequest(params: Pick<URLSearchParams, 'get'>): PluginGrantRequest | null {
  const name = (params.get('grant') ?? '').trim();
  const plugin = (params.get('plugin') ?? '').trim();
  if (!SECRET_NAME_RE.test(name) || !plugin) return null;
  return { name, plugin };
}

/**
 * The secret a consent card is about. Names are unique per recipient, not per
 * vault, so several rows may share one; the card is raised for the one shared
 * with `everyone` (the grant the plugin lost), and the vault holds at most one
 * such row per name. Without it, a single row is unambiguous; several leave the
 * choice to the operator (`candidates`).
 */
export function consentTarget(
  secrets: readonly SecretSummary[],
  name: string,
): { secret: SecretSummary | null; candidates: SecretSummary[] } {
  const candidates = secrets.filter((s) => s.name === name);
  const shared = candidates.find(recipientIsEveryone);
  if (shared) return { secret: shared, candidates };
  return { secret: candidates.length === 1 ? candidates[0]! : null, candidates };
}

/** True when `secret` already answers this plugin by name. */
export function grantedToPlugin(secret: Pick<SecretSummary, 'grants'>, plugin: string): boolean {
  return recipientsOf(secret).some((g) => pluginOfGrant(g) === plugin);
}

/** No recipient at all = the secret stays with Timon (§5.2). */
export function isDaemonOnly(secret: Pick<SecretSummary, 'grants'>): boolean {
  return recipientsOf(secret).length === 0;
}

/** A row of the two lists a condition can name. */
export type BackendRow = { id: string; label?: string | null; instanceOf?: string | null };

/**
 * The backends a secret can be reserved to: every installed one first
 * (Settings' list, which alone holds a provider still waiting for this very
 * key), then what the catalogue adds for a caller who cannot read that list.
 * Never an account instance: its process runs under its backend's id, so a
 * condition on `claude@<id>` would answer nothing.
 */
export function grantableBackends(
  installed: readonly BackendRow[],
  catalogue: readonly BackendRow[],
): { value: string; label: string }[] {
  const seen = new Map<string, { value: string; label: string }>();
  for (const row of [...installed, ...catalogue]) {
    if (row.instanceOf || row.id.includes('@') || seen.has(row.id)) continue;
    seen.set(row.id, { value: row.id, label: row.label && row.label !== row.id ? row.label : row.id });
  }
  return [...seen.values()];
}

/* ── Conditions ──────────────────────────────────────────────────────────── */

export function conditionsOf(secret: Pick<SecretSummary, 'conditions' | 'expires_at'>): SecretCondition[] {
  const list = [...(secret.conditions ?? [])];
  // An older daemon answers the end date as a field only.
  if (secret.expires_at && !list.some((c) => c.kind === 'expires_at')) {
    list.push({ kind: 'expires_at', ref: String(secret.expires_at) });
  }
  return list;
}

export function backendConditions(secret: Pick<SecretSummary, 'conditions' | 'expires_at'>): string[] {
  return conditionsOf(secret).filter((c) => c.kind === 'backend').map((c) => c.ref);
}

/** End date of a row (ms epoch), or null. */
export function expiryOf(secret: Pick<SecretSummary, 'conditions' | 'expires_at'>): number | null {
  if (secret.expires_at) return secret.expires_at;
  const found = conditionsOf(secret).find((c) => c.kind === 'expires_at');
  const at = found ? Number(found.ref) : NaN;
  return Number.isFinite(at) ? at : null;
}

/** The end date of `<input type="date">` (local day `YYYY-MM-DD`) as the last
 *  instant of that day: "until March 31" includes the 31st. Same rule as
 *  `timon secret set --expires <date>`: the end of the day in local time. */
export function endOfDay(isoDay: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay);
  if (!m) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999);
  // A day that does not exist (02-31) would roll over to the next month.
  if (date.getMonth() !== Number(m[2]) - 1 || date.getDate() !== Number(m[3])) return null;
  const at = date.getTime();
  return Number.isFinite(at) ? at : null;
}

/** The inverse of `endOfDay`, for the date input. */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/* ── One line per name ───────────────────────────────────────────────────── */

export type SecretGroup = {
  name: string;
  /** Every value of the name. */
  rows: SecretSummary[];
  /** The value for `everyone`, if any. */
  general: SecretSummary | null;
  /** The values with recipients of their own (project, agent, plugin). */
  apart: SecretSummary[];
  /** The values nobody receives. */
  unopened: SecretSummary[];
};

export function sortSecrets(secrets: SecretSummary[]): SecretSummary[] {
  return [...secrets].sort((a, b) => compareText(a.name, b.name) || a.id.localeCompare(b.id));
}

export function groupSecrets(secrets: readonly SecretSummary[]): SecretGroup[] {
  const byName = new Map<string, SecretSummary[]>();
  for (const s of sortSecrets([...secrets])) byName.set(s.name, [...(byName.get(s.name) ?? []), s]);
  return [...byName.entries()].map(([name, rows]) => {
    const general = rows.find(recipientIsEveryone) ?? null;
    const rest = rows.filter((r) => r !== general);
    return {
      name,
      rows,
      general,
      apart: rest.filter((r) => !isDaemonOnly(r)),
      unopened: rest.filter(isDaemonOnly),
    };
  });
}

/** The value the header actions act on: the general one, else the only one. */
export function primaryRow(group: SecretGroup): SecretSummary | null {
  return group.general ?? (group.rows.length === 1 ? group.rows[0]! : null);
}

export function groupMode(group: SecretGroup): SecretMode {
  return (primaryRow(group) ?? group.rows[0]!).mode;
}

/** `created by <agent>` / `requested by <agent>`: how the daemon stamps a secret an agent made. */
export function createdByAgent(note: string | null | undefined): string | null {
  const m = /(?:created|requested) by ([^\s(,]+)/.exec(note ?? '');
  return m ? m[1]! : null;
}

/**
 * A secret in broker mode that is also reserved to a backend: the backend's own
 * process is the only place a reserved secret enters, and the broker never
 * serves it, so nothing can use it. The daemon refuses to write the pair now;
 * rows saved before that carry `unusable`, and the mode and conditions say the
 * same for a daemon that does not send it yet.
 */
export function isUnusable(row: Pick<SecretSummary, 'mode' | 'conditions' | 'expires_at' | 'unusable'>): boolean {
  return row.unusable === true || (row.mode === 'broker' && backendConditions(row).length > 0);
}

/** The sentence under a name in the list: who receives it, and on what terms. */
export function describeGroup(
  group: SecretGroup,
  translate: Translate,
  opts: { backendName?: (id: string) => string; now?: number; formatDay?: (ms: number) => string } = {},
): string {
  const backendName = opts.backendName ?? ((id: string) => id);
  const brokered = groupMode(group) === 'broker';
  const backends = [...new Set(group.rows.flatMap(backendConditions))].map(backendName).join(', ');
  const apartLabels = group.apart.flatMap((r) => recipientsOf(r).map((g) => recipientThe(g, translate)));
  // A general value reserved to a backend is that backend's credentials, not
  // something "all agents" receive: the sentence starts with the reservation.
  const generalReserved = group.general !== null && backendConditions(group.general).length > 0;
  const reservedOnly = (!group.general || generalReserved) && apartLabels.length === 0 && backends !== '';

  const parts: string[] = [];
  if (group.rows.some(isUnusable)) {
    // Broker mode and a backend reservation together: nothing can use it, whoever it is open to.
    parts.push(translate('secretsPage.phrase.unusable', { backend: backends }));
  } else if (brokered && (group.general || apartLabels.length > 0)) {
    const who = group.general ? translate('secretsPage.phrase.theAgents') : apartLabels.join(', ');
    parts.push(translate('secretsPage.phrase.usedByTimonFor', { who }), translate('secretsPage.phrase.neverShown'));
  } else {
    if (group.general && !generalReserved) {
      const base = translate('secretsPage.phrase.everyone');
      parts.push(
        apartLabels.length === 1
          ? translate('secretsPage.phrase.withOwnValue', { base, who: apartLabels[0]! })
          : apartLabels.length > 1
            ? translate('secretsPage.phrase.withOwnValues', { base, count: apartLabels.length })
            : base,
      );
    } else if (apartLabels.length > 0) {
      parts.push(group.apart.flatMap((r) => recipientsOf(r).map((g) => recipientLabel(g, translate))).join(', '));
    } else if (!reservedOnly) {
      parts.push(translate('secretsPage.phrase.daemonOnly'));
    }
    // A reserved secret enters the backend's own process, through the credentials
    // of a profile: it is not in the environment the agents receive.
    if (backends) parts.push(translate('secretsPage.phrase.reservedFor', { backend: backends }));
  }
  const ends = group.rows.map(expiryOf).filter((e): e is number => e !== null);
  if (ends.length > 0 && opts.formatDay) {
    const end = Math.min(...ends);
    const now = opts.now ?? Date.now();
    parts.push(translate(end < now ? 'secretsPage.phrase.expiredOn' : 'secretsPage.phrase.until', { date: opts.formatDay(end) }));
  }
  return parts.join(' · ');
}

/** The sentence at the bottom of the Access tab: what the page above adds up to. */
export function summarizeGroup(
  group: SecretGroup,
  translate: Translate,
  opts: { backendName?: (id: string) => string; formatDay: (ms: number) => string; now?: number },
): string {
  const backendName = opts.backendName ?? ((id: string) => id);
  const sentences: string[] = [];
  const apartLabels = group.apart.flatMap((r) => recipientsOf(r).map((g) => recipientThe(g, translate)));
  if (group.general && apartLabels.length > 0) {
    sentences.push(translate('secretsPage.summary.apartAndGeneral', { who: apartLabels.join(', ') }));
  } else if (group.general) {
    sentences.push(translate('secretsPage.summary.general'));
  } else if (apartLabels.length > 0) {
    sentences.push(translate('secretsPage.summary.apartOnly', { who: apartLabels.join(', ') }));
  } else {
    sentences.push(translate('secretsPage.summary.nobody'));
  }
  const backends = [...new Set(group.rows.flatMap(backendConditions))].map(backendName);
  if (group.rows.some(isUnusable)) {
    sentences.push(translate('secretsPage.summary.unusable', { backend: backends.join(', ') }));
  } else if (backends.length > 0) {
    sentences.push(translate('secretsPage.summary.onBackend', { backend: backends.join(', ') }));
  }
  const ends = group.rows.map(expiryOf).filter((e): e is number => e !== null);
  if (ends.length > 0) {
    const end = Math.min(...ends);
    sentences.push(translate((end < (opts.now ?? Date.now())) ? 'secretsPage.summary.expired' : 'secretsPage.summary.until', { date: opts.formatDay(end) }));
  }
  return sentences.join(' ');
}

/** Last use of the name, across its values. */
export function lastUsedOf(group: SecretGroup): number | null {
  const times = group.rows.map((r) => r.last_used_at ?? null).filter((n): n is number => n !== null);
  return times.length > 0 ? Math.max(...times) : null;
}

/* ── To handle ───────────────────────────────────────────────────────────── */

export const EXPIRY_WARNING_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type AttentionReason = 'unusable' | 'unopened' | 'expiring' | 'expired';

export type AttentionItem = {
  group: SecretGroup;
  reason: AttentionReason;
  /** The agent that made it (`unopened`). */
  agent?: string | null;
  /** The backends it is reserved to (`unusable`), as ids. */
  backends?: string[];
  /** Whole days left (`expiring`), at least 1. */
  days?: number;
  at?: number | null;
  /** The row to act on. */
  row: SecretSummary;
};

/** What the page puts first: a secret an agent made that nobody receives yet,
 *  one that ends within a week, one that has ended. */
export function attentionItems(groups: readonly SecretGroup[], now: number = Date.now()): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const group of groups) {
    const dead = group.rows.find(isUnusable);
    if (dead) items.push({ group, reason: 'unusable', backends: backendConditions(dead), row: dead });
    const expiring = group.rows
      .map((row) => ({ row, at: expiryOf(row) }))
      .filter((e): e is { row: SecretSummary; at: number } => e.at !== null)
      .sort((a, b) => a.at - b.at)[0];
    if (expiring && expiring.at < now) {
      items.push({ group, reason: 'expired', at: expiring.at, row: expiring.row });
    } else if (expiring && expiring.at - now < EXPIRY_WARNING_DAYS * DAY_MS) {
      items.push({ group, reason: 'expiring', at: expiring.at, days: Math.max(1, Math.ceil((expiring.at - now) / DAY_MS)), row: expiring.row });
    }
    const orphan = group.rows.find(
      (r) => isDaemonOnly(r) && backendConditions(r).length === 0 && createdByAgent(r.note) !== null,
    );
    if (orphan && !group.general) {
      items.push({ group, reason: 'unopened', agent: createdByAgent(orphan.note), at: orphan.created_at ?? null, row: orphan });
    }
  }
  const rank: Record<AttentionReason, number> = { unusable: 0, unopened: 1, expired: 2, expiring: 3 };
  return items.sort((a, b) => rank[a.reason] - rank[b.reason] || compareText(a.group.name, b.group.name));
}

/** The names the "to handle" section already shows: the list below it leaves
 *  them out, so a secret is never on the page twice. */
export function withoutAttention(groups: readonly SecretGroup[], items: readonly AttentionItem[]): SecretGroup[] {
  const handled = new Set(items.map((i) => i.group.name));
  return groups.filter((g) => !handled.has(g.name));
}

/** Search box of the list: case-insensitive, over the name, the note, the
 *  sentence and the recipients (`project timon`); every word must match. */
export function filterGroups(
  groups: readonly SecretGroup[],
  query: string,
  sentence: (group: SecretGroup) => string,
): SecretGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...groups];
  return groups.filter((g) => {
    const haystack = [
      g.name,
      sentence(g),
      ...g.rows.map((r) => r.note ?? ''),
      ...g.rows.flatMap((r) => recipientsOf(r).map((x) => `${x.scope_kind} ${x.scope_ref ?? ''}`)),
      ...g.rows.flatMap(backendConditions),
    ].join(' ').toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
}

/* ── Usage: environment variable, or used by Timon ───────────────────────── */

export const MODE_LABEL_KEYS: Record<SecretMode, string> = {
  inject: 'secretsPage.usage.inject',
  broker: 'secretsPage.usage.broker',
};

export const MODE_HINT_KEYS: Record<SecretMode, string> = {
  inject: 'secretsPage.usage.injectHint',
  broker: 'secretsPage.usage.brokerHint',
};

export const BROKER_PRESETS: BrokerPreset[] = ['bearer', 'git', 'header'];

export const BROKER_PRESET_LABEL_KEYS: Record<BrokerPreset, string> = {
  bearer: 'secretsPage.brokerPreset.bearer',
  git: 'secretsPage.brokerPreset.git',
  header: 'secretsPage.brokerPreset.header',
  advanced: 'secretsPage.brokerPreset.advanced',
};

export const BROKER_PRESET_HINT_KEYS: Record<BrokerPreset, string> = {
  bearer: 'secretsPage.brokerPresetHint.bearer',
  git: 'secretsPage.brokerPresetHint.git',
  header: 'secretsPage.brokerPresetHint.header',
  advanced: 'secretsPage.brokerPresetHint.advanced',
};

const DEFAULT_HEADER_NAME = 'Authorization';
const BEARER_TEMPLATE = 'Bearer {{value}}';

/** Where the operator's value lands in the template. Without it the daemon
 *  would send a header that carries no secret at all. */
export const VALUE_PLACEHOLDER = '{{value}}';

/** S.5 accepts an object and normalizes it to JSON text, but never validates
 *  its shape — so a row can hold a spec this form cannot represent. Anything
 *  unreadable resolves to null, which keeps the stored spec untouched rather
 *  than rebuilding a wrong one over it. */
export function parseBrokerSpec(raw: string | BrokerSpec | null | undefined): BrokerSpec | null {
  if (!raw) return null;
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof value !== 'object' || value === null) return null;
  const spec = value as { type?: unknown; hosts?: unknown; inject?: unknown };
  const hosts = Array.isArray(spec.hosts)
    ? spec.hosts.filter((h): h is string => typeof h === 'string')
    : [];
  if (spec.type === 'git') return { type: 'git', hosts };
  if (spec.type !== 'http' || !Array.isArray(spec.hosts)) return null;
  const inject = (spec.inject ?? {}) as { kind?: unknown; name?: unknown; template?: unknown };
  const name = typeof inject.name === 'string' ? inject.name : '';
  const template = typeof inject.template === 'string' ? inject.template : '';
  if (inject.kind === 'header' || inject.kind === undefined) {
    return { type: 'http', hosts, inject: { kind: 'header', name, template } };
  }
  // Unknown inject kind: keep the stored spec rather than rebuild a header over it.
  return null;
}

/** Which preset would round-trip this spec. Anything we cannot name falls
 *  through to `advanced`, so reopening never silently loses a custom template. */
export function presetFromSpec(spec: BrokerSpec | null): BrokerPreset {
  if (!spec) return 'bearer';
  if (spec.type === 'git') return 'git';
  if (spec.inject.name === DEFAULT_HEADER_NAME && spec.inject.template === BEARER_TEMPLATE) {
    return 'bearer';
  }
  if (spec.inject.template === VALUE_PLACEHOLDER) return 'header';
  return 'advanced';
}

/** Hosts are typed free-form, one per line or comma-separated. */
export function parseHosts(raw: string): string[] {
  const seen = new Set<string>();
  for (const entry of raw.split(/[\s,]+/)) {
    const host = entry.trim().toLowerCase();
    if (host) seen.add(host);
  }
  return [...seen];
}

/** A pasted URL never matches the hostname-or-`.suffix` comparison of §6.2, and
 *  the mismatch would only show as a refused call at request time. */
function isHostname(host: string): boolean {
  return !host.includes('/') && !host.includes(':') && !host.includes('*');
}

/** The Utilisation tab's form. */
export type UsageEditor = {
  mode: SecretMode;
  brokerPreset: BrokerPreset;
  /** Free text, one host per line or comma-separated; parsed by `parseHosts`. */
  brokerHosts: string;
  brokerHeaderName: string;
  /** The raw spec, edited as JSON only in advanced mode. */
  brokerJson: string;
  /** False when the row is a broker whose stored spec the API didn't return or
   *  this form cannot represent: the fields are then blank and mean nothing,
   *  so `broker_spec` stays out of the PUT body. Sending a rebuilt-from-blank
   *  spec would erase the host allowlist — which §6.2 makes structural, not a
   *  setting — while the operator only meant to change something else. */
  brokerSpecKnown: boolean;
};

export function usageFromSecret(secret: Pick<SecretSummary, 'mode' | 'broker_spec'>): UsageEditor {
  const spec = parseBrokerSpec(secret.broker_spec);
  return {
    mode: secret.mode,
    brokerPreset: presetFromSpec(spec),
    brokerHosts: spec ? spec.hosts.join('\n') : '',
    brokerHeaderName: spec && spec.type === 'http' ? spec.inject.name : '',
    brokerJson: spec ? JSON.stringify(spec, null, 2) : '',
    brokerSpecKnown: secret.mode !== 'broker' || spec !== null,
  };
}

/** Switching to `broker` on a secret the daemon holds no spec for leaves
 *  nothing to keep — the form becomes the source of truth again. */
export function setUsageMode(usage: UsageEditor, mode: SecretMode, stored: Pick<SecretSummary, 'mode'>): UsageEditor {
  return { ...usage, mode, brokerSpecKnown: usage.brokerSpecKnown || stored.mode !== 'broker' };
}

/** Going to advanced shows the JSON of what the presets currently build. */
export function setUsagePreset(usage: UsageEditor, brokerPreset: BrokerPreset): UsageEditor {
  if (brokerPreset !== 'advanced') return { ...usage, brokerPreset };
  const built = buildBrokerSpec({ ...usage, brokerPreset: usage.brokerPreset === 'advanced' ? 'bearer' : usage.brokerPreset });
  return { ...usage, brokerPreset, brokerJson: built ? JSON.stringify(built, null, 2) : usage.brokerJson };
}

/** Back from the JSON to the templates: the form reads the JSON, and stays on
 *  it when no template can say the same thing (a custom header value). */
export function leaveAdvanced(usage: UsageEditor): UsageEditor {
  const spec = parseBrokerSpec(usage.brokerJson);
  if (!spec || presetFromSpec(spec) === 'advanced') return usage;
  return { ...usageFromSecret({ mode: 'broker', broker_spec: spec }), mode: usage.mode, brokerSpecKnown: usage.brokerSpecKnown };
}

/** The spec the form would send, or null when it keeps the stored one (or the JSON does not parse). */
export function buildBrokerSpec(usage: UsageEditor): BrokerSpec | null {
  if (usage.mode !== 'broker' || !usage.brokerSpecKnown) return null;
  if (usage.brokerPreset === 'advanced') {
    try {
      return parseBrokerSpec(usage.brokerJson);
    } catch {
      return null;
    }
  }
  const hosts = parseHosts(usage.brokerHosts);
  if (usage.brokerPreset === 'git') return { type: 'git', hosts };
  if (usage.brokerPreset === 'bearer') {
    return {
      type: 'http',
      hosts,
      inject: { kind: 'header', name: DEFAULT_HEADER_NAME, template: BEARER_TEMPLATE },
    };
  }
  return {
    type: 'http',
    hosts,
    inject: { kind: 'header', name: usage.brokerHeaderName.trim(), template: VALUE_PLACEHOLDER },
  };
}

/** i18n key of the reason the usage can't be saved, or null when it can. */
export function usageErrorKey(usage: UsageEditor): string | null {
  if (usage.mode === 'broker' && usage.brokerSpecKnown && usage.brokerPreset === 'advanced' && buildBrokerSpec(usage) === null) {
    return 'secretsPage.error.brokerJson';
  }
  const spec = buildBrokerSpec(usage);
  if (spec) {
    // §6.2 / §9.2 — without a host allowlist the broker is an exfiltration
    // machine, for HTTP and git alike, so the refusal is structural.
    if (spec.hosts.length === 0) return 'secretsPage.error.brokerHosts';
    if (!spec.hosts.every(isHostname)) return 'secretsPage.error.brokerHostFormat';
    if (spec.type === 'http') {
      if (!spec.inject.name) return 'secretsPage.error.brokerHeader';
      if (!spec.inject.template.includes(VALUE_PLACEHOLDER)) return 'secretsPage.error.brokerTemplate';
    }
  }
  return null;
}

export const BROKER_ERROR_KEYS = [
  'secretsPage.error.brokerHosts',
  'secretsPage.error.brokerHostFormat',
  'secretsPage.error.brokerHeader',
  'secretsPage.error.brokerTemplate',
  'secretsPage.error.brokerJson',
] as const;

/** The PUT body of the Utilisation tab: the mode, and the spec only when the form owns it. */
export type UsageWritePayload = { mode: SecretMode; broker_spec?: BrokerSpec };

export function buildUsagePayload(usage: UsageEditor): UsageWritePayload {
  const payload: UsageWritePayload = { mode: usage.mode };
  const spec = buildBrokerSpec(usage);
  if (spec) payload.broker_spec = spec;
  return payload;
}

/* ── Creating a secret, and adding a value ───────────────────────────────── */

export type NewSecretDraft = { name: string; value: string; note: string };

export function blankDraft(): NewSecretDraft {
  return { name: '', value: '', note: '' };
}

/** i18n key of the reason a new secret can't be sent, or null when it can. */
export function draftErrorKey(draft: NewSecretDraft): string | null {
  if (!SECRET_NAME_RE.test(draft.name)) return 'secretsPage.error.name';
  if (draft.value.length === 0) return 'secretsPage.error.value';
  return null;
}

export type SecretWritePayload = {
  name: string;
  mode: SecretMode;
  note: string | null;
  grants: SecretGrant[];
  value: string;
  broker_spec?: BrokerSpec;
};

/** A new secret has no recipient: only Timon holds it until the operator opens it. */
export function buildCreatePayload(draft: NewSecretDraft): SecretWritePayload {
  return {
    name: draft.name,
    mode: 'inject',
    note: draft.note.trim() ? draft.note.trim() : null,
    grants: [],
    value: draft.value,
  };
}

/** A value of its own for a project, an agent or a plugin: same name, same use. */
export function buildApartPayload(
  group: Pick<SecretGroup, 'name' | 'rows'>,
  recipient: { kind: RecipientKind; ref: string },
  value: string,
): SecretWritePayload {
  const model = group.rows[0];
  const spec = model?.mode === 'broker' ? parseBrokerSpec(model.broker_spec) : null;
  const payload: SecretWritePayload = {
    name: group.name,
    mode: model?.mode ?? 'inject',
    note: null,
    grants: [{ scope_kind: recipient.kind, scope_ref: recipient.kind === 'everyone' ? null : recipient.ref.trim() }],
    value,
  };
  if (spec) payload.broker_spec = spec;
  return payload;
}

/** The recipient kinds a use accepts: a brokered value reaches the daemon's own
 *  calls, so every kind still makes sense. */
export function recipientKindsFor(group: Pick<SecretGroup, 'general'>): RecipientKind[] {
  return group.general ? RECIPIENT_KINDS.filter((k) => k !== 'everyone') : RECIPIENT_KINDS;
}

/* ── Journal ─────────────────────────────────────────────────────────────── */

export type SecretAccessEntry = {
  id: number;
  secret_id: string;
  name: string;
  mission_id: string | null;
  agent: string | null;
  at: number;
  kind: 'inject' | 'broker' | 'reveal' | 'create' | 'request' | 'erase' | 'fill';
  outcome: 'ok' | 'denied';
  detail: string | null;
};

export const ACCESS_KIND_KEYS: Record<SecretAccessEntry['kind'], string> = {
  inject: 'secretsPage.history.kind.inject',
  broker: 'secretsPage.history.kind.broker',
  reveal: 'secretsPage.history.kind.reveal',
  create: 'secretsPage.history.kind.create',
  request: 'secretsPage.history.kind.request',
  erase: 'secretsPage.history.kind.erase',
  fill: 'secretsPage.history.kind.fill',
};

/** The journals of every value of a name, newest first. */
export function mergeAccess(lists: readonly (readonly SecretAccessEntry[])[]): SecretAccessEntry[] {
  return lists.flat().sort((a, b) => b.at - a.at || b.id - a.id);
}
