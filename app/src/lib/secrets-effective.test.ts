import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import {
  concernsProject,
  deliveredReason,
  effectiveUrl,
  hasNoRecipient,
  journalPhrase,
  notReceivedReason,
  recipientsPhrase,
  splitMissionJournal,
  withoutShadowedByProject,
  type AudienceSecret,
  type JournalLine,
} from './secrets-effective';

const secret = (over: Partial<AudienceSecret>): AudienceSecret => ({
  id: 's', name: 'S', mode: 'inject', grants: [], conditions: [], expires_at: null, expired: false, configured: true, ...over,
});

test('the effective URL carries only the targets it was given', () => {
  assert.equal(effectiveUrl({}), '/api/ui/secrets/effective');
  assert.equal(effectiveUrl({ agent: 'a.b', project: 'p', backend: null }), '/api/ui/secrets/effective?agent=a.b&project=p');
});

test('a delivered secret and a missed one each get their reason', () => {
  assert.equal(deliveredReason({ via: 'project' }).key, 'secretsViews.sheet.via.project');
  const missed = { name: 'X', secret_id: 'x', usage: 'inject', configured: true, expires_at: null } as const;
  assert.deepEqual(notReceivedReason({ ...missed, reason: 'backend_condition', backends: ['codex', 'claude'] }), { key: 'secretsViews.sheet.not.backend', vars: { backends: 'codex, claude' } });
  assert.equal(notReceivedReason({ ...missed, reason: 'shadowed' }).key, 'secretsViews.sheet.not.shadowed');
  assert.equal(notReceivedReason({ ...missed, reason: 'expired' }).key, 'secretsViews.sheet.not.expired');
  assert.equal(notReceivedReason({ ...missed, reason: 'no_recipient' }).key, 'secretsViews.sheet.not.noRecipient');
  assert.deepEqual(notReceivedReason({ ...missed, reason: 'backend_condition', backends: ['codex'], unusable: true }), { key: 'secretsViews.sheet.not.unusable', vars: { backends: 'codex' } });
});

test('the project sheet says who receives a secret in one sentence', () => {
  const agents = ['t.coder', 't.x'];
  const onProject = secret({ grants: [{ scope_kind: 'project', scope_ref: 'p' }] });
  assert.equal(recipientsPhrase(onProject, 'p', agents).key, 'secretsViews.sheet.who.project');
  assert.equal(recipientsPhrase(secret({ grants: [{ scope_kind: 'everyone', scope_ref: null }] }), 'p', agents).key, 'secretsViews.sheet.who.everyone');
  const own = secret({ grants: [{ scope_kind: 'agent', scope_ref: 't.x' }, { scope_kind: 'agent', scope_ref: 'elsewhere.y' }] });
  assert.deepEqual(recipientsPhrase(own, 'p', agents), { key: 'secretsViews.sheet.who.agents', vars: { agents: 't.x', backends: '' } });
  const reserved = secret({ grants: [{ scope_kind: 'agent', scope_ref: 't.coder' }], conditions: [{ kind: 'backend', ref: 'codex' }] });
  assert.deepEqual(recipientsPhrase(reserved, 'p', agents), { key: 'secretsViews.sheet.who.agentsReserved', vars: { agents: 't.coder', backends: 'codex' } });
});

test('a secret concerns a project through the project, everyone or one of its agents', () => {
  const agents = ['t.x'];
  assert.equal(concernsProject(secret({ grants: [{ scope_kind: 'project', scope_ref: 'p' }] }), 'p', agents), true);
  assert.equal(concernsProject(secret({ grants: [{ scope_kind: 'project', scope_ref: 'other' }] }), 'p', agents), false);
  assert.equal(concernsProject(secret({ grants: [{ scope_kind: 'everyone', scope_ref: null }] }), 'p', agents), true);
  assert.equal(concernsProject(secret({ grants: [{ scope_kind: 'agent', scope_ref: 't.x' }] }), 'p', agents), true);
  assert.equal(concernsProject(secret({ grants: [{ scope_kind: 'agent', scope_ref: 'z.y' }] }), 'p', agents), false);
});

test('a project value hides the general value of the same name on the project sheet', () => {
  const everyone = [{ scope_kind: 'everyone', scope_ref: null }];
  const mine = secret({ id: '1', name: 'GITHUB_TOKEN', grants: [{ scope_kind: 'project', scope_ref: 'p' }] });
  const general = secret({ id: '2', name: 'GITHUB_TOKEN', grants: everyone });
  const agentOnly = secret({ id: '3', name: 'GITHUB_TOKEN', grants: [{ scope_kind: 'agent', scope_ref: 't.x' }] });
  const other = secret({ id: '4', name: 'SENTRY_DSN', grants: everyone });
  assert.deepEqual(withoutShadowedByProject([mine, general, agentOnly, other], 'p').map((s) => s.id), ['1', '3', '4']);
  assert.deepEqual(withoutShadowedByProject([general, other], 'p').map((s) => s.id), ['2', '4']);
  // Another project's value shadows nothing here.
  assert.deepEqual(withoutShadowedByProject([mine, general], 'q').map((s) => s.id), ['1', '2']);
});

test('a secret with no audience and no backend reservation has no recipient', () => {
  assert.equal(hasNoRecipient(secret({})), true);
  assert.equal(hasNoRecipient(secret({ grants: [{ scope_kind: 'everyone', scope_ref: null }] })), false);
  assert.equal(hasNoRecipient(secret({ conditions: [{ kind: 'backend', ref: 'codex' }] })), false);
});

const line = (over: Partial<JournalLine>): JournalLine => ({
  id: 1, secret_id: 's1', name: 'N', mission_id: 'm', agent: 'a', at: 1, kind: 'inject', outcome: 'ok', detail: null, ...over,
});

test('a mission journal splits into what was received at launch and what happened since', () => {
  const split = splitMissionJournal([
    line({ id: 4, at: 40, kind: 'broker', name: 'B' }),
    line({ id: 1, at: 10, secret_id: 's1', name: 'A' }),
    line({ id: 2, at: 11, secret_id: 's1', name: 'A' }),
    line({ id: 3, at: 12, secret_id: 's2', name: 'C', kind: 'inject', outcome: 'denied' }),
    line({ id: 5, at: 41, kind: 'reveal' }),
  ]);
  assert.deepEqual(split.received.map((l) => l.name), ['A'], 'one line per secret, the first');
  assert.deepEqual(split.during.map((l) => l.id), [3, 4], 'a refusal counts as during; a reveal is not the mission\'s');
  assert.equal(journalPhrase(line({ kind: 'broker', outcome: 'denied' })).key, 'secretsViews.sheet.event.brokerDenied');
});

test('every key the sheets use exists in English, and every language has the same keys', () => {
  const localesDir = new URL('../locales/', import.meta.url);
  const flat = (obj: unknown, prefix = ''): string[] =>
    Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) => (typeof v === 'string' ? [`${prefix}${k}`] : flat(v, `${prefix}${k}.`)));
  const read = (tag: string) => flat(JSON.parse(readFileSync(new URL(`${tag}/secretsViewsSheets.json`, localesDir), 'utf8'))).sort();
  const en = read('en');
  for (const tag of readdirSync(localesDir).filter((n) => !n.includes('.'))) assert.deepEqual(read(tag), en, tag);
  const keys = new Set(en);
  for (const reason of ['agent', 'project', 'everyone', 'plugin', 'backend'] as const) assert.ok(keys.has(`secretsViews.sheet.via.${reason}`));
  for (const kind of ['broker', 'inject', 'request', 'create', 'erase', 'fill', 'reveal']) {
    assert.ok(keys.has(`secretsViews.sheet.event.${kind}`) && keys.has(`secretsViews.sheet.event.${kind}Denied`), kind);
  }
  for (const key of ['project', 'projectReserved', 'everyone', 'everyoneReserved', 'agents', 'agentsReserved', 'nobody']) assert.ok(keys.has(`secretsViews.sheet.who.${key}`));
});
