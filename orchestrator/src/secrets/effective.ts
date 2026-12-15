/**
 * "Who receives what": the answer of `GET /api/secrets/effective`.
 *
 * Nothing here decides who receives a secret. The winners come from
 * `resolveSecretsFor` and `resolveBrokerSecret` themselves, asked again on the
 * rows that are left to find the runners-up (the same walk `backends/credentials.ts`
 * does), so the screen can never say something the injection would not do.
 *
 * Pure: the rows and the journal's last-use map are arguments. The result carries
 * identities, names and reasons — never a value and never an envelope.
 */
import {
  isExpired,
  isValidSecretName,
  expiryOf,
  grantMatches,
  reservedBackends,
  resolveBrokerSecret,
  resolveSecretsFor,
  secretScopeFor,
  unusableReason,
  type SecretIdentity,
  type SecretMode,
  type SecretTarget,
  type SecretVia,
  type UnusableReason,
} from './resolve.js';

/** A secret row as the answer needs it: the resolver's identity plus the sealed flag. */
export type EffectiveRow = SecretIdentity & { value_enc: string };

export interface EffectiveShadowed {
  secret_id: string;
  via: SecretVia;
}

export interface EffectiveEntry {
  name: string;
  secret_id: string;
  /** `inject`: a variable in the environment. `broker`: used by the daemon, never shown. */
  usage: SecretMode;
  via: SecretVia;
  /** Rows of the same name that reach the target but lose to this one. */
  shadowed: EffectiveShadowed[];
  /** A value is stored. */
  configured: boolean;
  /** Always `false` for a secret that is delivered — an expired one is in `not_received`. */
  expired: boolean;
  expires_at: number | null;
  last_used_at: number | null;
  /**
   * When the grant that wins was opened (ms epoch), `null` for a backend reservation or a row
   * with no date. A lifted condition counts as an opening (`markSecretOpened`).
   */
  granted_at: number | null;
}

/**
 * Why a secret meant for the project does not reach the target:
 *  - `backend_condition`: reserved to a backend the target is not;
 *  - `expired`: its date has passed;
 *  - `shadowed`: another row of the same name, more specific, wins ("a value of its own elsewhere");
 *  - `no_recipient`: no recipient reaches the target (for instance a name that is not a valid variable).
 */
export type NotReceivedReason = 'backend_condition' | 'expired' | 'shadowed' | 'no_recipient';

export interface NotReceivedEntry {
  name: string;
  secret_id: string;
  usage: SecretMode;
  reason: NotReceivedReason;
  /** For `backend_condition`: the backends it is reserved to. For `shadowed`: the row that wins. */
  backends?: string[];
  shadowed_by?: string;
  /** Set when no target could ever receive it, whatever its audience (see `unusableReason`). */
  unusable?: true;
  unusable_reason?: UnusableReason;
  configured: boolean;
  expires_at: number | null;
}

export interface EffectiveSecrets {
  effective: EffectiveEntry[];
  not_received: NotReceivedEntry[];
}

/** The winner of `name` under `mode` among `pool`, by the resolver of that mode. */
function winnerOf(mode: SecretMode, name: string, target: SecretTarget, pool: readonly EffectiveRow[]): { id: string; scope: SecretVia } | null {
  if (mode === 'inject') {
    const [winner] = resolveSecretsFor({ ...target, secrets: pool });
    return winner ? { id: winner.id, scope: winner.scope } : null;
  }
  const winner = resolveBrokerSecret({ ...target, name, secrets: pool });
  return winner ? { id: winner.id, scope: winner.scope } : null;
}

/** The date of the grant that made `row` reach `target` under `via`: the latest when several match. */
function grantedAt(row: EffectiveRow, via: SecretVia, target: SecretTarget): number | null {
  let at: number | null = null;
  for (const grant of row.grants) {
    if (grant.scope_kind !== via || !grantMatches(grant, target)) continue;
    if (typeof grant.created_at === 'number' && (at === null || grant.created_at > at)) at = grant.created_at;
  }
  return at;
}

export function computeEffective(input: {
  secrets: readonly EffectiveRow[];
  target: SecretTarget;
  lastUsed: ReadonlyMap<string, number>;
}): EffectiveSecrets {
  const { secrets, lastUsed } = input;
  const target: SecretTarget = { agent: input.target.agent, project: input.target.project, backend: input.target.backend, now: input.target.now };
  const byId = new Map(secrets.map((row) => [row.id, row]));
  const effective: EffectiveEntry[] = [];
  const delivered = new Set<string>();
  const losers = new Map<string, string>();

  for (const mode of ['inject', 'broker'] as const) {
    const names = new Set(secrets.filter((s) => s.mode === mode && (mode === 'broker' || isValidSecretName(s.name))).map((s) => s.name));
    for (const name of [...names].sort()) {
      let pool = secrets.filter((s) => s.name === name && s.mode === mode);
      const ordered: { id: string; scope: SecretVia }[] = [];
      for (;;) {
        const winner = winnerOf(mode, name, target, pool);
        if (!winner) break;
        ordered.push(winner);
        pool = pool.filter((row) => row.id !== winner.id);
      }
      const [first, ...rest] = ordered;
      if (!first) continue;
      const row = byId.get(first.id)!;
      delivered.add(first.id);
      for (const loser of rest) losers.set(loser.id, first.id);
      effective.push({
        name,
        secret_id: first.id,
        usage: mode,
        via: first.scope,
        shadowed: rest.map((r) => ({ secret_id: r.id, via: r.scope })),
        configured: row.value_enc.length > 0,
        expired: isExpired(row, target.now),
        expires_at: expiryOf(row),
        last_used_at: lastUsed.get(first.id) ?? null,
        granted_at: grantedAt(row, first.scope, target),
      });
    }
  }
  effective.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.usage < b.usage ? -1 : 1));

  // Only a target with a project has "the secrets of its project" to miss.
  const not_received: NotReceivedEntry[] = [];
  const project = target.project;
  if (project) {
    for (const row of secrets) {
      if (!row.grants.some((g) => g.scope_kind === 'project' && g.scope_ref === project)) continue;
      if (delivered.has(row.id)) continue;
      const entry: NotReceivedEntry = {
        name: row.name,
        secret_id: row.id,
        usage: row.mode,
        reason: 'no_recipient',
        configured: row.value_enc.length > 0,
        expires_at: expiryOf(row),
      };
      const winner = losers.get(row.id);
      const backends = reservedBackends(row);
      if (isExpired(row, target.now)) {
        entry.reason = 'expired';
      } else if (backends.length > 0 && !(target.backend && backends.includes(target.backend))) {
        entry.reason = 'backend_condition';
        entry.backends = backends;
      } else if (winner && secretScopeFor(row, target) !== null) {
        entry.reason = 'shadowed';
        entry.shadowed_by = winner;
      }
      const unusable = unusableReason(row);
      if (unusable) {
        entry.unusable = true;
        entry.unusable_reason = unusable;
      }
      not_received.push(entry);
    }
    not_received.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.secret_id < b.secret_id ? -1 : 1));
  }

  return { effective, not_received };
}
