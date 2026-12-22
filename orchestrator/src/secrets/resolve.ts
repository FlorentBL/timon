/**
 * Scope resolution for the secrets vault (SECRETS-VAULT.md §5.2/§5.3).
 *
 * Pure by construction: no I/O, no decryption. It takes the identities stored in
 * `secrets` + `secret_grants` and answers "which secrets is this mission allowed
 * to receive". The value never passes through here — the caller decrypts at the
 * last moment, once it knows what it is entitled to.
 *
 * The reason this lives apart from `db.ts` is testability: the precedence rules
 * are the part that silently leaks a token when they are wrong, and they must be
 * exercisable without a database, a mission or a spawn.
 */

/**
 * Who a secret is FOR (the audience axis). `everyone` carries no reference;
 * the others do. `everyone` is every mission agent — never a plugin, which is
 * reached only by a grant that names it (`plugin:<id>`).
 *
 * The other axis, the conditions under which a recipient may receive it, is
 * `SecretCondition`: a backend a key is reserved to, an expiry date. The two
 * used to share one list (`backend` was a grant kind); they no longer do, so
 * that dropping a recipient can never widen a key.
 */
export type SecretScopeKind = 'everyone' | 'project' | 'agent' | 'plugin';

/** `inject` enters the agent environment, `broker` never leaves the daemon (§6). */
export type SecretMode = 'inject' | 'broker';

export const SECRET_SCOPE_KINDS: readonly SecretScopeKind[] = Object.freeze(['everyone', 'project', 'agent', 'plugin']);
export const SECRET_MODES: readonly SecretMode[] = Object.freeze(['inject', 'broker']);

/**
 * A condition on a secret. `backend`: the key reaches only the process of that
 * backend (several = any of them). `expires_at`: a millisecond epoch in `ref`;
 * from then on nobody receives the key. One generic `(kind, ref)` pair keeps
 * the table open to later conditions without a column per kind.
 */
export type SecretConditionKind = 'backend' | 'expires_at';
export const SECRET_CONDITION_KINDS: readonly SecretConditionKind[] = Object.freeze(['backend', 'expires_at']);

export interface SecretCondition {
  kind: SecretConditionKind;
  ref: string;
  /** When the condition was set (ms epoch). Absent on a value that has not been stored. */
  created_at?: number | null;
}

export function isSecretConditionKind(value: string): value is SecretConditionKind {
  return (SECRET_CONDITION_KINDS as readonly string[]).includes(value);
}

/**
 * A secret name is an environment variable identifier (§3.6), so injection is a
 * plain assignment — no transformation, no mangling, nothing that could turn two
 * distinct secrets into the same variable.
 */
export const SECRET_NAME_RE = /^[A-Z][A-Z0-9_]*$/;

export function isValidSecretName(name: string): boolean {
  return SECRET_NAME_RE.test(name);
}

export function isSecretScopeKind(value: string): value is SecretScopeKind {
  return (SECRET_SCOPE_KINDS as readonly string[]).includes(value);
}

export function isSecretMode(value: string): value is SecretMode {
  return (SECRET_MODES as readonly string[]).includes(value);
}

export interface SecretGrant {
  scope_kind: SecretScopeKind;
  /** Project slug, agent name or plugin id; `null` for `everyone`. */
  scope_ref: string | null;
  /** When the audience was opened (ms epoch); moved to now when a condition is lifted. Absent on a value not stored yet. */
  created_at?: number | null;
}

/**
 * The prefix of the address a plugin presents to the resolver
 * (`secrets/plugins.ts`). No mission agent can carry it: an agent name is a
 * directory of `~/.timon/agents/` and never contains `:`. Also the legacy
 * spelling of a plugin recipient (`agent:plugin:<id>`).
 */
export const PLUGIN_AGENT_PREFIX = 'plugin:';

/** A scope as written by a person or an older client, once understood. */
export type CanonicalScope = { grant: SecretGrant } | { condition: SecretCondition };

/**
 * The one place the legacy spellings are understood (alias window, TODO
 * secrets-refonte): `global` is `everyone`, `agent:plugin:<id>` is
 * `plugin:<id>`, and `backend:<id>` — once a grant — is a backend condition.
 * Returns `null` for a kind nobody knows or a reference that is missing.
 */
export function canonicalScope(kind: string, ref: string | null | undefined): CanonicalScope | null {
  const k = kind.trim();
  const r = (ref ?? '').trim();
  if (k === 'global' || k === 'everyone') return { grant: { scope_kind: 'everyone', scope_ref: null } };
  if (!r) return null;
  if (k === 'backend') return { condition: { kind: 'backend', ref: r } };
  if (k === 'agent' && r.startsWith(PLUGIN_AGENT_PREFIX)) {
    const id = r.slice(PLUGIN_AGENT_PREFIX.length).trim();
    return id ? { grant: { scope_kind: 'plugin', scope_ref: id } } : null;
  }
  if (k === 'project' || k === 'agent' || k === 'plugin') return { grant: { scope_kind: k, scope_ref: r } };
  return null;
}

/** What the resolver needs to know about a secret — never its value. */
export interface SecretIdentity {
  id: string;
  name: string;
  mode: SecretMode;
  /** The audience. Empty = the daemon alone, unless a backend condition says otherwise. */
  grants: readonly SecretGrant[];
  /** Conditions on the audience; absent is the same as none. */
  conditions?: readonly SecretCondition[];
  /** Tie-breaker between two grants of equal specificity; absent is treated as 0. */
  updated_at?: number;
}

/** The mission asking. Every field may be absent (a mission with no project). */
export interface SecretTarget {
  agent?: string | null;
  project?: string | null;
  /**
   * The backend whose OWN process the value would enter — set only by the
   * resolution of a backend profile's credentials (`backends/credentials.ts`),
   * from the profile itself, never from a caller. Absent for the vault slice
   * every trusted mission receives, for a plugin and for the broker: none of
   * them is a backend's process, so a reserved secret never answers them.
   */
  backend?: string | null;
  /** The instant an expiry is judged against (ms epoch); defaults to now. A test seam. */
  now?: number;
}

/** Why a secret reached a target: the audience that won, or `backend` for a reserved key open to its backend. */
export type SecretVia = SecretScopeKind | 'backend';

export interface ResolvedSecret {
  id: string;
  name: string;
  mode: SecretMode;
  /** The scope that won — kept so the access journal (§8) can record *why*. */
  scope: SecretVia;
}

/**
 * Specificity of a scope. Same shape as the `env > config > db > default` chain
 * in force everywhere in Timon: the most specific wins. A plugin recipient
 * ranks as the agent it used to be spelled as.
 */
const SCOPE_RANK: Record<SecretVia, number> = { agent: 4, plugin: 4, project: 3, backend: 2, everyone: 1 };

/** The backends a secret is reserved to (empty = not reserved). */
export function reservedBackends(secret: Pick<SecretIdentity, 'conditions'>): string[] {
  return (secret.conditions ?? []).filter((c) => c.kind === 'backend').map((c) => c.ref);
}

/** Why a secret can never be used, or `null` when nothing is wrong with it. */
export type UnusableReason = 'broker_with_backend_condition';

/**
 * A `broker` secret reserved to a backend: the backend's own process is the only
 * place a reserved entry enters, and the broker never serves it. Writes refuse
 * the pair now; rows that predate the refusal are reported with this reason.
 */
export function unusableReason(secret: Pick<SecretIdentity, 'mode' | 'conditions'>): UnusableReason | null {
  return secret.mode === 'broker' && isBackendReserved(secret) ? 'broker_with_backend_condition' : null;
}

/** Whether `secret` is reserved to one or more backends (5-B). */
export function isBackendReserved(secret: Pick<SecretIdentity, 'conditions'>): boolean {
  return (secret.conditions ?? []).some((c) => c.kind === 'backend');
}

/**
 * The instant the secret stops being delivered, or `null`. Several dates (which
 * the store never writes) resolve to the earliest, and an unreadable one counts
 * as already passed: a condition that cannot be understood must close the key,
 * not open it.
 */
export function expiryOf(secret: Pick<SecretIdentity, 'conditions'>): number | null {
  let earliest: number | null = null;
  for (const c of secret.conditions ?? []) {
    if (c.kind !== 'expires_at') continue;
    const at = Number(c.ref);
    const value = Number.isFinite(at) ? at : 0;
    if (earliest === null || value < earliest) earliest = value;
  }
  return earliest;
}

export function isExpired(secret: Pick<SecretIdentity, 'conditions'>, now: number = Date.now()): boolean {
  const at = expiryOf(secret);
  return at !== null && at <= now;
}

/**
 * Whether `secret` may enter the process of `backendId` for SOME mission —
 * the target-less question a profile's visibility asks. A reserved secret
 * answers only its backends; any other answers whoever its grants name, and an
 * entry with no grant belongs to the daemon alone (§5.2). An expired one
 * answers nobody.
 */
export function secretReachesBackend(secret: Pick<SecretIdentity, 'grants' | 'conditions'>, backendId: string, now?: number): boolean {
  if (isExpired(secret, now)) return false;
  if (isBackendReserved(secret)) return reservedBackends(secret).some((ref) => !!ref && ref === backendId);
  return secret.grants.some((grant) => grant.scope_kind === 'everyone' || !!grant.scope_ref);
}

/**
 * The scope that grants access to `target`, or `null` if none does.
 *
 * A secret with NO grant returns `null` for every target: it belongs to the
 * daemon alone (§5.2). That is the default, and it is deliberately the one that
 * falls out of an empty list rather than requiring an explicit deny.
 *
 * A secret RESERVED to a backend (a `backend` condition, TODO #531 decision
 * 5-B) is the one exception to "grants add up": its reservation and its grants
 * are an INTERSECTION. It answers only a target that names one of its backends
 * — so never the vault slice, a plugin or the broker — and then only the
 * missions its audience admits; with no audience at all, every mission of that
 * backend. A project grant on a key that is not reserved would still reach
 * every other backend the project runs.
 *
 * An EXPIRED secret answers nobody. See `secretScopeIgnoringExpiry` for the
 * question "would it have, before its date".
 */
export function secretScopeFor(secret: SecretIdentity, target: SecretTarget): SecretVia | null {
  if (isExpired(secret, target.now)) return null;
  return secretScopeIgnoringExpiry(secret, target);
}

/** `secretScopeFor` without the expiry: what lets a caller tell "expired" from "never granted". */
export function secretScopeIgnoringExpiry(secret: SecretIdentity, target: SecretTarget): SecretVia | null {
  const reserved = isBackendReserved(secret);
  if (reserved) {
    const backend = target.backend;
    if (!backend || !reservedBackends(secret).includes(backend)) return null;
  }
  let best: SecretScopeKind | null = null;
  for (const grant of secret.grants) {
    if (!grantMatches(grant, target)) continue;
    if (best === null || SCOPE_RANK[grant.scope_kind] > SCOPE_RANK[best]) best = grant.scope_kind;
  }
  if (!reserved) return best;
  // Reserved and open to every mission of the backend: ranked as the backend,
  // above an unreserved `everyone` entry of the same name.
  if (secret.grants.length === 0 || best === 'everyone') return 'backend';
  return best;
}

function isPluginTarget(target: SecretTarget): boolean {
  return !!target.agent && target.agent.startsWith(PLUGIN_AGENT_PREFIX);
}

export function grantMatches(grant: SecretGrant, target: SecretTarget): boolean {
  // `everyone` means "every agent", and was written for missions. A plugin is
  // reached only by a grant that names it (TODO #531, decision 1-B): otherwise
  // installing any plugin holding `secrets:read` would hand it every key
  // shared with the agents.
  if (grant.scope_kind === 'everyone') return !isPluginTarget(target);
  // An empty reference would match "any project" by accident: a grant that names
  // nothing grants nothing.
  if (!grant.scope_ref) return false;
  if (grant.scope_kind === 'project') return !!target.project && grant.scope_ref === target.project;
  if (grant.scope_kind === 'plugin') return target.agent === `${PLUGIN_AGENT_PREFIX}${grant.scope_ref}`;
  // A mission agent: a plugin address is never one, so it is refused here
  // rather than compared (an `agent` grant spelled `plugin:x` was migrated).
  return !!target.agent && !isPluginTarget(target) && grant.scope_ref === target.agent;
}

/**
 * The expired secrets that would have reached `target` before their date, among
 * those `resolveSecretsFor` / `resolveBrokerSecret` now skip. Callers journal
 * them as `denied` / `expired` — an attempt on a key that lapsed is worth a line.
 */
export function expiredFor(
  input: SecretTarget & { mode?: SecretMode; name?: string; secrets: readonly SecretIdentity[] },
): SecretIdentity[] {
  const target: SecretTarget = { agent: input.agent, project: input.project, backend: input.backend, now: input.now };
  return input.secrets.filter((secret) => {
    if (input.mode !== undefined && secret.mode !== input.mode) return false;
    if (input.name !== undefined && secret.name !== input.name) return false;
    if (!isExpired(secret, target.now)) return false;
    return secretScopeIgnoringExpiry(secret, target) !== null;
  });
}

/**
 * The secrets injectable into a mission run by `agent` on `project`.
 *
 * Two filters, both structural rather than configurable:
 *  - mode `broker` is excluded — its value never enters an environment (§6.2),
 *    grant or no grant;
 *  - a name collision is settled by `agent > project > everyone` (§5.3), then by
 *    the most recent write, then by id so the outcome is deterministic.
 */
export function resolveSecretsFor(
  input: SecretTarget & { secrets: readonly SecretIdentity[] },
): ResolvedSecret[] {
  const target: SecretTarget = { agent: input.agent, project: input.project, backend: input.backend, now: input.now };
  const winners = new Map<string, Candidate>();

  for (const secret of input.secrets) {
    if (secret.mode !== 'inject') continue;
    if (!isValidSecretName(secret.name)) continue; // defensive: a legacy row must not become a variable
    const scope = secretScopeFor(secret, target);
    if (!scope) continue;

    const candidate = candidateOf(secret, scope);
    const current = winners.get(secret.name);
    if (!current || beats(candidate, current)) winners.set(secret.name, candidate);
  }

  return [...winners.values()]
    .map((w) => w.resolved)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The `broker` secret this mission may USE under the identity `name`, or `null`.
 *
 * The mirror image of `resolveSecretsFor`: same grants, same precedence, but the
 * opposite mode filter. Split in two rather than parameterised because the two
 * answers must never be produced by the same call — one populates an
 * environment, the other authorises the daemon to act; confusing them is exactly
 * how a broker value would end up injected (§6.2).
 */
export function resolveBrokerSecret(
  input: SecretTarget & { name: string; secrets: readonly SecretIdentity[] },
): ResolvedSecret | null {
  // No `backend`, whatever the caller passed: the daemon acting on a key is not
  // a backend's process, so a reserved entry is never brokered (5-B).
  const target: SecretTarget = { agent: input.agent, project: input.project, now: input.now };
  let best: Candidate | null = null;

  for (const secret of input.secrets) {
    if (secret.mode !== 'broker' || secret.name !== input.name) continue;
    const scope = secretScopeFor(secret, target);
    if (!scope) continue;
    const candidate = candidateOf(secret, scope);
    if (!best || beats(candidate, best)) best = candidate;
  }

  return best?.resolved ?? null;
}

type Candidate = { resolved: ResolvedSecret; updated_at: number; reserved: boolean };

function candidateOf(secret: SecretIdentity, scope: SecretVia): Candidate {
  return {
    resolved: { id: secret.id, name: secret.name, mode: secret.mode, scope },
    updated_at: secret.updated_at ?? 0,
    reserved: isBackendReserved(secret),
  };
}

function beats(a: Candidate, b: Candidate): boolean {
  const rank = SCOPE_RANK[a.resolved.scope] - SCOPE_RANK[b.resolved.scope];
  if (rank !== 0) return rank > 0;
  // Same audience: the entry reserved to this backend is the more specific one.
  if (a.reserved !== b.reserved) return a.reserved;
  if (a.updated_at !== b.updated_at) return a.updated_at > b.updated_at;
  return a.resolved.id < b.resolved.id;
}
