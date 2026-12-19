/**
 * "Who receives what" (`effective.ts`): the answer must be the resolvers' own,
 * with the runners-up and the reasons — and never a value.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeEffective, type EffectiveRow } from './effective.js';
import { resolveBrokerSecret, resolveSecretsFor, type SecretGrant } from './resolve.js';

const SEALED = 'enc:1:iv:tag:never-in-an-answer';
const g = (scope_kind: SecretGrant['scope_kind'], scope_ref: string | null = null): SecretGrant => ({ scope_kind, scope_ref });

function row(over: Partial<EffectiveRow> & Pick<EffectiveRow, 'id' | 'name'>): EffectiveRow {
  return { mode: 'inject', grants: [], conditions: [], updated_at: 0, value_enc: SEALED, ...over };
}

const NOW = 1_000_000;

test('the winner of a name, who it overrides, and why — from the resolvers themselves', () => {
  const secrets = [
    row({ id: 'g', name: 'GITHUB_TOKEN', grants: [g('everyone')] }),
    row({ id: 'p', name: 'GITHUB_TOKEN', grants: [g('project', 'p1')] }),
    row({ id: 'a', name: 'GITHUB_TOKEN', grants: [g('agent', 'a1')] }),
    row({ id: 'b', name: 'STRIPE_API', mode: 'broker', grants: [g('project', 'p1')] }),
    row({ id: 'empty', name: 'NO_VALUE', grants: [g('everyone')], value_enc: '' }),
    row({ id: 'daemon', name: 'DAEMON_ONLY' }),
  ];
  const lastUsed = new Map([['a', 5000]]);
  const out = computeEffective({ secrets, target: { agent: 'a1', project: 'p1', now: NOW }, lastUsed });

  const github = out.effective.find((e) => e.name === 'GITHUB_TOKEN')!;
  assert.deepEqual(
    { id: github.secret_id, usage: github.usage, via: github.via, shadowed: github.shadowed, used: github.last_used_at, configured: github.configured, expired: github.expired },
    { id: 'a', usage: 'inject', via: 'agent', shadowed: [{ secret_id: 'p', via: 'project' }, { secret_id: 'g', via: 'everyone' }], used: 5000, configured: true, expired: false },
  );
  const stripe = out.effective.find((e) => e.name === 'STRIPE_API')!;
  assert.deepEqual([stripe.usage, stripe.via, stripe.secret_id], ['broker', 'project', 'b']);
  assert.equal(out.effective.find((e) => e.name === 'NO_VALUE')!.configured, false);
  assert.equal(out.effective.some((e) => e.name === 'DAEMON_ONLY'), false, 'a daemon-only secret reaches nobody');

  // One implementation of the rule: what is injected is exactly what is listed.
  const injected = resolveSecretsFor({ agent: 'a1', project: 'p1', secrets, now: NOW });
  assert.deepEqual(out.effective.filter((e) => e.usage === 'inject').map((e) => [e.name, e.secret_id, e.via]), injected.map((r) => [r.name, r.id, r.scope]));
  assert.equal(resolveBrokerSecret({ agent: 'a1', project: 'p1', name: 'STRIPE_API', secrets, now: NOW })?.id, 'b');
});

test('the project secrets that do not arrive, each with its reason', () => {
  const secrets = [
    row({ id: 'ok', name: 'PLAIN', grants: [g('project', 'p1')] }),
    row({ id: 'res', name: 'RESERVED', grants: [g('project', 'p1')], conditions: [{ kind: 'backend', ref: 'bk' }] }),
    row({ id: 'old', name: 'LAPSED', grants: [g('project', 'p1')], conditions: [{ kind: 'expires_at', ref: String(NOW - 1) }] }),
    row({ id: 'generic', name: 'SHADOWED', grants: [g('project', 'p1')] }),
    row({ id: 'own', name: 'SHADOWED', grants: [g('agent', 'a1')] }),
    row({ id: 'odd', name: 'not a name', grants: [g('project', 'p1')] }),
    row({ id: 'elsewhere', name: 'OTHER_PROJECT', grants: [g('project', 'p2')] }),
  ];
  const lastUsed = new Map<string, number>();
  const missing = (target: { agent: string; project: string; backend?: string }) => computeEffective({ secrets, target: { ...target, now: NOW }, lastUsed }).not_received.map((m) => [m.name, m.reason]);

  assert.deepEqual(missing({ agent: 'a1', project: 'p1' }), [
    ['LAPSED', 'expired'], ['RESERVED', 'backend_condition'], ['SHADOWED', 'shadowed'], ['not a name', 'no_recipient'],
  ].sort((x, y) => (x[0]! < y[0]! ? -1 : 1)));
  const shadowed = computeEffective({ secrets, target: { agent: 'a1', project: 'p1', now: NOW }, lastUsed }).not_received.find((m) => m.secret_id === 'generic')!;
  assert.equal(shadowed.shadowed_by, 'own');
  const reserved = computeEffective({ secrets, target: { agent: 'a1', project: 'p1', now: NOW }, lastUsed }).not_received.find((m) => m.secret_id === 'res')!;
  assert.deepEqual(reserved.backends, ['bk']);

  // On the backend it is reserved to, the same key arrives; another project's secrets never appear.
  const onBackend = computeEffective({ secrets, target: { agent: 'a1', project: 'p1', backend: 'bk', now: NOW }, lastUsed });
  assert.ok(onBackend.effective.some((e) => e.name === 'RESERVED' && e.via === 'project'));
  assert.ok(!onBackend.not_received.some((m) => m.secret_id === 'res'));
  assert.ok(!onBackend.not_received.some((m) => m.secret_id === 'elsewhere'));

  // Without a project there is no "secrets of its project" to miss.
  assert.deepEqual(computeEffective({ secrets, target: { agent: 'a1', now: NOW }, lastUsed }).not_received, []);
});

test('an expired secret is never delivered, and no answer carries a value or an envelope', () => {
  const secrets = [
    row({ id: 'e', name: 'EXPIRED_ONE', grants: [g('everyone')], conditions: [{ kind: 'expires_at', ref: String(NOW) }] }),
    row({ id: 'plug', name: 'PLUGIN_ONE', grants: [g('plugin', 'acme')] }),
  ];
  const mission = computeEffective({ secrets, target: { agent: 'a1', project: 'p1', now: NOW }, lastUsed: new Map() });
  assert.deepEqual(mission.effective, [], 'the date is the first instant it no longer applies');
  const plugin = computeEffective({ secrets, target: { agent: 'plugin:acme', project: null, now: NOW }, lastUsed: new Map() });
  assert.deepEqual(plugin.effective.map((e) => [e.name, e.via]), [['PLUGIN_ONE', 'plugin']]);
  for (const answer of [mission, plugin]) {
    const text = JSON.stringify(answer);
    assert.ok(!text.includes('enc:1:') && !text.includes('never-in-an-answer'), 'no envelope');
    assert.ok(!('value' in (answer.effective[0] ?? {})) && !('value_enc' in (answer.effective[0] ?? {})));
  }
});

test('a broker secret reserved to a backend is reported unusable, in the answer and with the reason', () => {
  const secrets = [
    row({ id: 'dead', name: 'DEAD_KEY', mode: 'broker', grants: [g('project', 'p1')], conditions: [{ kind: 'backend', ref: 'bk' }] }),
    row({ id: 'inj', name: 'RESERVED', mode: 'inject', grants: [g('project', 'p1')], conditions: [{ kind: 'backend', ref: 'bk' }] }),
  ];
  // Even for the backend it names: the broker never serves a reserved entry.
  for (const backend of [undefined, 'bk']) {
    const out = computeEffective({ secrets, target: { agent: 'a1', project: 'p1', backend, now: NOW }, lastUsed: new Map() });
    assert.equal(out.effective.some((e) => e.name === 'DEAD_KEY'), false);
    const dead = out.not_received.find((m) => m.name === 'DEAD_KEY')!;
    assert.equal(dead.unusable, true);
    assert.equal(dead.unusable_reason, 'broker_with_backend_condition');
    // inject + backend condition stays a normal, usable reservation.
    assert.equal(out.not_received.find((m) => m.name === 'RESERVED')?.unusable, undefined);
  }
});
