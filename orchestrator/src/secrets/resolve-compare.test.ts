/**
 * The two-axis model must not move a single resolution.
 *
 * The resolver as it stood before the refonte (`resolve-legacy.fixture.ts`,
 * grants and reservations in one list) is run against the current one on
 * generated data — agents, projects, plugins, backends, colliding names,
 * both modes — and every answer is compared: the winner of each name, the
 * scope that won, the broker's pick, the per-secret scope, the target-less
 * backend visibility. Only the NAMES of the answers changed (`global` is
 * `everyone`, a plugin recipient is `plugin` rather than `agent`), and the
 * comparison maps them, nothing else.
 *
 * Deterministic: a fixed-seed generator, so a failure reproduces.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalScope,
  resolveBrokerSecret,
  resolveSecretsFor,
  secretReachesBackend,
  secretScopeFor,
  type SecretCondition,
  type SecretGrant,
  type SecretIdentity,
  type SecretTarget,
} from './resolve.js';
import * as legacy from './resolve-legacy.fixture.js';

function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AGENTS = ['a1', 'a2', 'b1'];
const PROJECTS = ['p1', 'p2'];
const PLUGINS = ['x', 'y'];
const BACKENDS = ['bk1', 'bk2'];
const NAMES = ['TOKEN_A', 'TOKEN_B', 'TOKEN_C', 'not a name'];

type OldGrant = legacy.SecretGrant;

const GRANT_POOL: OldGrant[] = [
  { scope_kind: 'global', scope_ref: null },
  ...PROJECTS.map((p) => ({ scope_kind: 'project' as const, scope_ref: p })),
  ...AGENTS.map((a) => ({ scope_kind: 'agent' as const, scope_ref: a })),
  ...PLUGINS.map((x) => ({ scope_kind: 'agent' as const, scope_ref: `plugin:${x}` })),
  ...BACKENDS.map((b) => ({ scope_kind: 'backend' as const, scope_ref: b })),
];

/** The old row, read the way the migration reads it. */
function migrated(old: legacy.SecretIdentity): SecretIdentity {
  const grants: SecretGrant[] = [];
  const conditions: SecretCondition[] = [];
  for (const g of old.grants) {
    const scope = canonicalScope(g.scope_kind, g.scope_ref);
    assert.ok(scope, `fixture grant ${g.scope_kind}`);
    if ('condition' in scope) conditions.push(scope.condition);
    else grants.push(scope.grant);
  }
  return { id: old.id, name: old.name, mode: old.mode, grants, conditions, updated_at: old.updated_at };
}

function generate(seed: number, count: number): legacy.SecretIdentity[] {
  const next = rng(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const out: legacy.SecretIdentity[] = [];
  for (let i = 0; i < count; i++) {
    const grants: OldGrant[] = [];
    const n = Math.floor(next() * 4);
    for (let k = 0; k < n; k++) {
      const g = pick(GRANT_POOL);
      if (!grants.some((x) => x.scope_kind === g.scope_kind && x.scope_ref === g.scope_ref)) grants.push(g);
    }
    out.push({
      id: `s${i}`,
      name: pick(NAMES),
      mode: next() < 0.7 ? 'inject' : 'broker',
      grants,
      // Few distinct dates on purpose: ties are where the tie-breakers live.
      updated_at: Math.floor(next() * 3),
    });
  }
  return out;
}

function targets(): SecretTarget[] {
  const out: SecretTarget[] = [];
  const agents: (string | null)[] = [...AGENTS, ...PLUGINS.map((x) => `plugin:${x}`), null];
  const projects: (string | null)[] = [...PROJECTS, null];
  const backends: (string | null)[] = [null, ...BACKENDS];
  for (const agent of agents) for (const project of projects) for (const backend of backends) out.push({ agent, project, backend });
  return out;
}

/** The only renaming between the two answers. */
function renamed(scope: string | null, target: SecretTarget): string | null {
  if (scope === 'global') return 'everyone';
  if (scope === 'agent' && !!target.agent && target.agent.startsWith('plugin:')) return 'plugin';
  return scope;
}

test('the current resolver answers exactly as the legacy one on generated data', () => {
  let compared = 0;
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const old = generate(seed, 40);
    const now = old.map(migrated);
    for (const target of targets()) {
      // The vault slice, a backend profile, a plugin.
      const was = legacy.resolveSecretsFor({ ...target, secrets: old });
      const is = resolveSecretsFor({ ...target, secrets: now });
      assert.deepEqual(
        is.map((r) => ({ ...r, scope: r.scope })),
        was.map((r) => ({ ...r, scope: renamed(r.scope, target) })),
        `injection, seed ${seed}, target ${JSON.stringify(target)}`,
      );

      for (const name of NAMES) {
        const brokerWas = legacy.resolveBrokerSecret({ ...target, name, secrets: old });
        const brokerIs = resolveBrokerSecret({ ...target, name, secrets: now });
        assert.deepEqual(
          brokerIs,
          brokerWas && { ...brokerWas, scope: renamed(brokerWas.scope, target) },
          `broker ${name}, seed ${seed}, target ${JSON.stringify(target)}`,
        );
      }

      for (let i = 0; i < old.length; i++) {
        assert.equal(
          secretScopeFor(now[i]!, target),
          renamed(legacy.secretScopeFor(old[i]!, target), target),
          `scope of ${old[i]!.id}, seed ${seed}, target ${JSON.stringify(target)}`,
        );
        compared++;
      }
    }

    for (const backend of BACKENDS) {
      for (let i = 0; i < old.length; i++) {
        assert.equal(secretReachesBackend(now[i]!, backend), legacy.secretReachesBackend(old[i]!, backend), `reaches ${backend}, ${old[i]!.id}`);
      }
    }
    for (let i = 0; i < old.length; i++) {
      assert.equal(
        now[i]!.conditions!.some((c) => c.kind === 'backend'),
        legacy.isBackendReserved(old[i]!),
        `reserved, ${old[i]!.id}`,
      );
    }
  }
  assert.ok(compared > 10_000, `the comparison must be wide (compared ${compared})`);
});

test('the generated data really exercises collisions, reservations and plugins', () => {
  // A guard against a generator that silently stops producing the hard cases.
  const rows = generate(1, 40);
  assert.ok(rows.some((r) => r.grants.some((g) => g.scope_kind === 'backend')), 'reserved keys');
  assert.ok(rows.some((r) => r.grants.some((g) => g.scope_ref?.startsWith('plugin:'))), 'plugin recipients');
  assert.ok(rows.some((r) => r.grants.some((g) => g.scope_kind === 'global')), 'everyone');
  const byName = new Map<string, number>();
  for (const r of rows) byName.set(r.name, (byName.get(r.name) ?? 0) + 1);
  assert.ok([...byName.values()].some((n) => n >= 5), 'colliding names');
  assert.ok(rows.some((r) => r.mode === 'broker') && rows.some((r) => r.mode === 'inject'));
});
