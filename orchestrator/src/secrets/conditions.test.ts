/**
 * The two-axis model of the vault (secrets refonte): recipients on one side,
 * conditions on the other. Aliases of the old spelling, the boot migration, the
 * expiry on every road a value can leave by, and the shape a client reads.
 */
// Isolates TIMON_HOME BEFORE any module touching Timon state (see test-home.ts).
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, dbApi, migrateSecretScopes } from '../db.js';
import {
  addSecretCondition,
  conditionsChangedBy,
  createSecret,
  grantSecret,
  parseScopeSpec,
  parseSecretScope,
  removeSecretCondition,
  revokeSecret,
  SecretStoreError,
  toPublicSecret,
  updateSecret,
} from './store.js';
import { expiredFor, resolveBrokerSecret, resolveSecretsFor, secretReachesBackend } from './resolve.js';
import { injectedSecretsFor, journalInjectedSecrets } from './env.js';
import { readPluginSecret, resetPluginSecretCards } from './plugins.js';
import { brokerHttpCall, BrokerDeniedError } from './broker.js';

const HOUR = 3_600_000;
/** Grants and conditions carry the date they were set; these tests are about their shape. */
const undated = <T extends { created_at?: number | null }>(rows: readonly T[]) => rows.map(({ created_at: _date, ...rest }) => rest);
const brokerSpec = JSON.stringify({ type: 'http', hosts: ['api.example.test'], inject: { kind: 'header', name: 'Authorization', template: 'Bearer {{value}}' } });

// ── aliases ────────────────────────────────────────────────────────────────

test('the old spellings are read as the new ones, in strings, objects and parsers', () => {
  assert.deepEqual(parseSecretScope('global'), { scope_kind: 'everyone', scope_ref: null });
  assert.deepEqual(parseSecretScope('everyone'), { scope_kind: 'everyone', scope_ref: null });
  assert.deepEqual(parseSecretScope('agent:plugin:acme'), { scope_kind: 'plugin', scope_ref: 'acme' });
  assert.deepEqual(parseSecretScope('plugin:acme'), { scope_kind: 'plugin', scope_ref: 'acme' });
  assert.deepEqual(parseSecretScope('agent:initech.coder'), { scope_kind: 'agent', scope_ref: 'initech.coder' });
  // `backend:<id>` is a condition: not a recipient, but still understood.
  assert.deepEqual(parseScopeSpec('backend:claude'), { condition: { kind: 'backend', ref: 'claude' } });
  assert.throws(() => parseSecretScope('backend:claude'), /condition, not a recipient/);
  assert.throws(() => parseSecretScope('everyone:x'), /invalid scope/);
  assert.throws(() => parseSecretScope('plugin:'), /invalid scope/);
  assert.throws(() => parseSecretScope('nope:x'), /invalid scope/);

  const row = createSecret({
    name: 'ALIAS_TOKEN',
    value: 'v',
    grants: [
      'global',
      { scope_kind: 'agent', scope_ref: 'plugin:objform' },
      { scope_kind: 'global', scope_ref: null },
      'project:p1',
      'backend:claude',
    ],
  });
  // Output is the new form only; the backend alias landed as a condition.
  assert.deepEqual(row.grants.map((g) => `${g.scope_kind}:${g.scope_ref ?? ''}`).sort(), ['everyone:', 'plugin:objform', 'project:p1']);
  assert.deepEqual(undated(row.conditions), [{ kind: 'backend', ref: 'claude' }]);

  grantSecret(row.id, 'agent:plugin:late');
  assert.ok(dbApi.getSecret(row.id)!.grants.some((g) => g.scope_kind === 'plugin' && g.scope_ref === 'late'));
  revokeSecret(row.id, 'agent:plugin:late');
  assert.ok(!dbApi.getSecret(row.id)!.grants.some((g) => g.scope_ref === 'late'));
  revokeSecret(row.id, 'global');
  assert.ok(!dbApi.getSecret(row.id)!.grants.some((g) => g.scope_kind === 'everyone'));
  revokeSecret(row.id, { scope_kind: 'backend', scope_ref: 'claude' });
  assert.deepEqual(dbApi.getSecret(row.id)!.conditions, []);
  dbApi.deleteSecret(row.id);
});

test('an alias and its new spelling are the same grant: no duplicate, no second secret at the same place', () => {
  const first = createSecret({ name: 'SAME_PLACE', value: 'v1', grants: ['global'] });
  assert.throws(() => createSecret({ name: 'SAME_PLACE', value: 'v2', grants: ['everyone'] }), (e: unknown) => e instanceof SecretStoreError && e.code === 'duplicate');
  grantSecret(first.id, 'everyone');
  assert.equal(dbApi.getSecret(first.id)!.grants.length, 1);
  const plugin = createSecret({ name: 'SAME_PLACE_P', value: 'v1', grants: ['agent:plugin:acme'] });
  assert.throws(() => createSecret({ name: 'SAME_PLACE_P', value: 'v2', grants: ['plugin:acme'] }), (e: unknown) => e instanceof SecretStoreError && e.code === 'duplicate');
  // Two keys of one name reserved to the same backend resolve on a tie-breaker: refused as before.
  createSecret({ name: 'SAME_BACKEND', value: 'v1', grants: ['backend:bk'] });
  assert.throws(() => createSecret({ name: 'SAME_BACKEND', value: 'v2', conditions: [{ kind: 'backend', ref: 'bk' }] }), (e: unknown) => e instanceof SecretStoreError && e.code === 'duplicate');
});

// ── migration ──────────────────────────────────────────────────────────────

test('the boot migration moves the old rows to the new model, and a second run changes nothing', () => {
  const mk = (name: string) => dbApi.createSecret({ name, value_enc: `enc:1:iv:tag:${name}`, mode: 'inject' }).id;
  const raw = (id: string, kind: string, ref: string | null) => db.prepare('INSERT INTO secret_grants (secret_id, scope_kind, scope_ref) VALUES (?, ?, ?)').run(id, kind, ref);
  const a = mk('MIG_A');
  raw(a, 'global', null);
  raw(a, 'agent', 'plugin:acme');
  raw(a, 'backend', 'claude');
  raw(a, 'project', 'p1');
  // Both spellings already present: the old row is dropped, nothing doubles.
  const b = mk('MIG_B');
  raw(b, 'global', null);
  raw(b, 'everyone', null);
  raw(b, 'agent', 'plugin:acme');
  raw(b, 'plugin', 'acme');
  // A real agent is left alone, whatever it is called.
  const c = mk('MIG_C');
  raw(c, 'agent', 'initech.coder');

  migrateSecretScopes();
  const shape = (id: string) => ({
    grants: dbApi.listSecretGrants(id).map((g) => `${g.scope_kind}:${g.scope_ref ?? ''}`).sort(),
    conditions: dbApi.listSecretConditions(id).map((x) => `${x.kind}:${x.ref}`),
  });
  assert.deepEqual(shape(a), { grants: ['everyone:', 'plugin:acme', 'project:p1'], conditions: ['backend:claude'] });
  assert.deepEqual(shape(b), { grants: ['everyone:', 'plugin:acme'], conditions: [] });
  assert.deepEqual(shape(c), { grants: ['agent:initech.coder'], conditions: [] });

  migrateSecretScopes();
  assert.deepEqual(shape(a), { grants: ['everyone:', 'plugin:acme', 'project:p1'], conditions: ['backend:claude'] });
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM secret_grants WHERE scope_kind IN ('global', 'backend')`).get().n, 0);

  // The migrated row resolves as the old one did: reserved to claude, for project p1 and the plugin.
  const row = dbApi.getSecret(a)!;
  assert.deepEqual(resolveSecretsFor({ agent: 'x', project: 'p1', secrets: [row] }), []);
  assert.equal(resolveSecretsFor({ agent: 'x', project: 'p1', backend: 'claude', secrets: [row] })[0]?.scope, 'project');
  for (const id of [a, b, c]) dbApi.deleteSecret(id);
});

// ── expiry ─────────────────────────────────────────────────────────────────

test('an expired secret reaches nobody: not the resolvers, not a backend profile, and the store says so', () => {
  const at = Date.now();
  const live = createSecret({ name: 'EXP_LIVE', value: 'v', grants: ['everyone'], conditions: [{ kind: 'expires_at', ref: String(at + HOUR) }] });
  const dead = createSecret({ name: 'EXP_DEAD', value: 'v', grants: ['everyone'], conditions: [{ kind: 'expires_at', ref: String(at - 1) }] });
  assert.equal(live.expired, false);
  assert.equal(live.expires_at, at + HOUR);
  assert.equal(dead.expired, true);
  assert.deepEqual(undated(dead.conditions), [{ kind: 'expires_at', ref: String(at - 1) }]);

  const names = (target: { agent: string; now?: number }) => resolveSecretsFor({ ...target, project: null, secrets: dbApi.listSecrets() }).map((s) => s.name).filter((n) => n.startsWith('EXP_'));
  assert.deepEqual(names({ agent: 'a' }), ['EXP_LIVE']);
  // The same row, judged an hour and a half later, has lapsed too: the clock is the only thing that moved.
  assert.deepEqual(names({ agent: 'a', now: at + 90 * 60_000 }), []);
  assert.equal(secretReachesBackend(dbApi.getSecret(dead.id)!, 'bk'), false);
  assert.equal(secretReachesBackend(dbApi.getSecret(live.id)!, 'bk'), true);
  // Exactly at the date: closed (a date is the first instant it no longer applies).
  assert.equal(expiredFor({ agent: 'a', now: at + HOUR, secrets: [dbApi.getSecret(live.id)!] }).length, 1);

  // Moving or lifting it reopens the key.
  addSecretCondition(dead.id, { kind: 'expires_at', ref: String(at + HOUR) });
  assert.equal(dbApi.getSecret(dead.id)!.conditions.length, 1, 'one expiry at a time');
  assert.deepEqual(names({ agent: 'a' }), ['EXP_DEAD', 'EXP_LIVE']);
  const lifted = removeSecretCondition(dead.id, 'expires_at');
  assert.equal(lifted.expires_at, null);
  assert.equal(lifted.expired, false);
  for (const id of [live.id, dead.id]) dbApi.deleteSecret(id);
});

test('an unreadable or doubled expiry fails closed', () => {
  assert.throws(() => createSecret({ name: 'EXP_BAD', value: 'v', conditions: [{ kind: 'expires_at', ref: 'tomorrow' }] }), /expires_at takes a millisecond timestamp/);
  assert.throws(() => createSecret({ name: 'EXP_TWO', value: 'v', conditions: [{ kind: 'expires_at', ref: '1' }, { kind: 'expires_at', ref: '2' }] }), /one expiry/);
  assert.throws(() => createSecret({ name: 'EXP_KIND', value: 'v', conditions: [{ kind: 'machine' as 'backend', ref: 'x' }] }), /invalid condition/);
  // A row someone wrote by hand with a garbage date still closes the key.
  const row = dbApi.createSecret({ name: 'EXP_GARBAGE', value_enc: 'x', mode: 'inject' });
  db.prepare(`INSERT INTO secret_restrictions (secret_id, kind, ref) VALUES (?, 'expires_at', 'soon')`).run(row.id);
  db.prepare(`INSERT INTO secret_grants (secret_id, scope_kind, scope_ref) VALUES (?, 'everyone', NULL)`).run(row.id);
  assert.deepEqual(resolveSecretsFor({ agent: 'a', secrets: [dbApi.getSecret(row.id)!] }), []);
  dbApi.deleteSecret(row.id);
});

test('injection: an expired secret is not in the environment, and the attempt is journalled denied / expired', () => {
  const at = Date.now();
  const dead = createSecret({ name: 'INJ_DEAD', value: 'dead-value', grants: ['project:inj'], conditions: [{ kind: 'expires_at', ref: String(at - 1000) }] });
  const live = createSecret({ name: 'INJ_LIVE', value: 'live-value', grants: ['project:inj'] });
  // A name another row still serves has not lapsed for the mission.
  const served = createSecret({ name: 'INJ_SERVED', value: 'served-value', grants: ['project:inj'] });
  const lapsedVariant = createSecret({ name: 'INJ_SERVED', value: 'old-value', grants: ['agent:inj.coder'], conditions: [{ kind: 'expires_at', ref: String(at - 1000) }] });

  const slice = injectedSecretsFor({ agent: 'inj.coder', project: 'inj' });
  assert.equal(slice.env['INJ_DEAD'], undefined);
  assert.equal(slice.env['INJ_LIVE'], 'live-value');
  assert.equal(slice.env['INJ_SERVED'], 'served-value');
  assert.deepEqual(slice.expired?.map((s) => s.name), ['INJ_DEAD']);
  assert.ok(!JSON.stringify(slice.expired).includes('dead-value'));

  journalInjectedSecrets({ missionId: 'm-exp', agent: 'inj.coder', injected: slice.injected, expired: slice.expired });
  const lines = dbApi.listSecretAccess(dead.id);
  assert.equal(lines.length, 1);
  assert.deepEqual([lines[0]!.kind, lines[0]!.outcome, lines[0]!.detail, lines[0]!.mission_id], ['inject', 'denied', 'expired', 'm-exp']);
  assert.deepEqual(dbApi.listSecretAccess(live.id).map((l) => l.outcome), ['ok']);
  assert.equal(dbApi.listSecretAccess(lapsedVariant.id).length, 0);
  for (const id of [dead.id, live.id, served.id, lapsedVariant.id]) dbApi.deleteSecret(id);
});

test('ctx.secrets.get: a plugin no longer reads an expired secret, and the attempt leaves a line', () => {
  resetPluginSecretCards();
  const dead = createSecret({ name: 'PLG_DEAD', value: 'plugin-dead', grants: ['plugin:acme'], conditions: [{ kind: 'expires_at', ref: String(Date.now() - 1000) }] });
  const live = createSecret({ name: 'PLG_LIVE', value: 'plugin-live', grants: ['plugin:acme'] });
  assert.equal(readPluginSecret('acme', 'PLG_LIVE'), 'plugin-live');
  assert.equal(readPluginSecret('acme', 'PLG_DEAD'), undefined);
  const lines = dbApi.listSecretAccess(dead.id);
  assert.deepEqual([lines[0]?.outcome, lines[0]?.detail, lines[0]?.agent], ['denied', 'expired', 'plugin:acme']);
  for (const id of [dead.id, live.id]) dbApi.deleteSecret(id);
});

test('the broker refuses an expired identity, says so, and journals denied / expired', async () => {
  const brokered = (name: string, expires: number | null) => createSecret({
    name,
    value: 'broker-value-0123456789',
    mode: 'broker',
    broker_spec: brokerSpec,
    grants: ['everyone'],
    ...(expires === null ? {} : { conditions: [{ kind: 'expires_at' as const, ref: String(expires) }] }),
  });
  const dead = brokered('BRK_DEAD', Date.now() - 1000);
  const live = brokered('BRK_LIVE', Date.now() + HOUR);
  const caller = { missionId: 'm-brk', agent: 'brk.coder', project: null };
  const deps = { openValue: () => 'broker-value-0123456789', fetchImpl: (async () => new Response('{}', { status: 200 })) as typeof fetch };

  assert.equal((await brokerHttpCall({ identity: 'BRK_LIVE', path: '/x' }, caller, deps)).status, 200);
  await assert.rejects(
    () => brokerHttpCall({ identity: 'BRK_DEAD', path: '/x' }, caller, deps),
    (e: unknown) => e instanceof BrokerDeniedError && e.code === 'no-grant' && /expired/.test(e.message),
  );
  const lines = dbApi.listSecretAccess(dead.id);
  assert.deepEqual([lines[0]?.kind, lines[0]?.outcome, lines[0]?.detail], ['broker', 'denied', 'expired']);
  assert.equal(resolveBrokerSecret({ agent: 'brk.coder', name: 'BRK_DEAD', secrets: dbApi.listSecrets() }), null);
  for (const id of [dead.id, live.id]) dbApi.deleteSecret(id);
});

// ── conditions are the operator's ──────────────────────────────────────────

test('what counts as changing the conditions of a secret', () => {
  const reserved = createSecret({ name: 'COND_CHANGE', value: 'v', grants: ['project:p'], conditions: [{ kind: 'backend', ref: 'bk' }] });
  const same = [{ kind: 'backend' as const, ref: 'bk' }];
  assert.equal(conditionsChangedBy(reserved.id, { conditions: same }), false, 'resending is not a decision');
  assert.equal(conditionsChangedBy(reserved.id, { grants: ['project:p'] }), false, 'a grants list leaves conditions alone');
  assert.equal(conditionsChangedBy(reserved.id, { conditions: [] }), true, 'lifting a reservation widens the key');
  assert.equal(conditionsChangedBy(reserved.id, { grants: ['backend:other'] }), true, 'the old spelling moves it too');
  assert.equal(conditionsChangedBy(reserved.id, { conditions: [...same, { kind: 'expires_at', ref: '5' }] }), true);
  assert.equal(conditionsChangedBy(null, { conditions: same }), true);
  assert.equal(conditionsChangedBy(null, {}), false);

  // Dropping the recipients alone never widens: the reservation stays.
  const kept = updateSecret(reserved.id, { grants: [] });
  assert.deepEqual(undated(kept.conditions), [{ kind: 'backend', ref: 'bk' }]);
  dbApi.deleteSecret(reserved.id);
});

// ── broker + backend condition ─────────────────────────────────────────────

test('broker mode and a backend condition are refused on every road that writes them', () => {
  const code = (fn: () => unknown) => {
    try { fn(); } catch (e) { return e instanceof SecretStoreError ? e.code : String(e); }
    return 'no error';
  };
  // Creation, through a condition or through the legacy `backend:<id>` grant.
  assert.equal(code(() => createSecret({ name: 'BB_CREATE', value: 'v', mode: 'broker', broker_spec: brokerSpec, conditions: [{ kind: 'backend', ref: 'codex' }] })), 'broker-backend-condition');
  assert.equal(code(() => createSecret({ name: 'BB_CREATE2', value: 'v', mode: 'broker', broker_spec: brokerSpec, grants: ['backend:codex'] })), 'broker-backend-condition');
  assert.equal(dbApi.listSecrets().some((s) => s.name.startsWith('BB_CREATE')), false, 'nothing was stored');

  // inject + backend condition stays allowed.
  const inj = createSecret({ name: 'BB_INJECT', value: 'v', conditions: [{ kind: 'backend', ref: 'codex' }] });
  // Switching it to broker is refused.
  assert.equal(code(() => updateSecret(inj.id, { mode: 'broker', broker_spec: JSON.parse(brokerSpec) })), 'broker-backend-condition');
  assert.equal(dbApi.getSecret(inj.id)!.mode, 'inject');

  // A broker secret without a condition: adding one is refused, by condition or by legacy grant, and by PUT.
  const br = createSecret({ name: 'BB_BROKER', value: 'v', mode: 'broker', broker_spec: brokerSpec, grants: ['everyone'] });
  assert.equal(code(() => addSecretCondition(br.id, { kind: 'backend', ref: 'codex' })), 'broker-backend-condition');
  assert.equal(code(() => grantSecret(br.id, 'backend:codex')), 'broker-backend-condition');
  assert.equal(code(() => updateSecret(br.id, { conditions: [{ kind: 'backend', ref: 'codex' }] })), 'broker-backend-condition');
  assert.equal(code(() => updateSecret(br.id, { grants: ['everyone', 'backend:codex'] })), 'broker-backend-condition');
  assert.deepEqual(dbApi.getSecret(br.id)!.conditions, []);
  // An expiry is not a backend condition.
  assert.equal(code(() => addSecretCondition(br.id, { kind: 'expires_at', ref: String(Date.now() + HOUR) })), 'no error');
});

test('a row already in the unusable state is flagged, can be fixed, and can be edited for something else', () => {
  const bad = createSecret({ name: 'BB_LEGACY', value: 'v', grants: ['everyone'], conditions: [{ kind: 'backend', ref: 'codex' }] });
  // Simulates data written before the refusal existed.
  db.prepare("UPDATE secrets SET mode = 'broker', broker_spec = ? WHERE id = ?").run(brokerSpec, bad.id);
  const listed = dbApi.getSecret(bad.id)!;
  assert.equal(toPublicSecret(listed).unusable, true);
  assert.equal(toPublicSecret(listed).unusable_reason, 'broker_with_backend_condition');
  assert.equal(toPublicSecret(dbApi.getSecret(createSecret({ name: 'BB_FINE', value: 'v' }).id)!).unusable, undefined);

  assert.doesNotThrow(() => updateSecret(bad.id, { note: 'still unusable, but not my concern now' }));
  const fixed = updateSecret(bad.id, { mode: 'inject' });
  assert.equal(fixed.unusable, undefined);
});
