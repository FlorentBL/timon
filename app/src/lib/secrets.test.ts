import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import en from '../locales/en/core.json';
import {
  BROKER_PRESETS,
  attentionItems,
  withoutAttention,
  backendConditions,
  blankDraft,
  buildApartPayload,
  buildBrokerSpec,
  buildCreatePayload,
  buildUsagePayload,
  consentTarget,
  createdByAgent,
  dayOf,
  describeGroup,
  draftErrorKey,
  endOfDay,
  expiryOf,
  filterGroups,
  grantKey,
  grantableBackends,
  grantedToPlugin,
  groupSecrets,
  isDaemonOnly,
  leaveAdvanced,
  lastUsedOf,
  mergeAccess,
  normalizeGrant,
  parseBrokerSpec,
  parseHosts,
  pluginGrantRequest,
  pluginOfGrant,
  presetFromSpec,
  primaryRow,
  recipientKindsFor,
  recipientLabel,
  recipientsOf,
  scopeSpec,
  setUsageMode,
  setUsagePreset,
  sortSecrets,
  summarizeGroup,
  usageErrorKey,
  usageFromSecret,
  type SecretAccessEntry,
  type SecretSummary,
  type UsageEditor,
} from './secrets';

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

/** The English dictionary, `{var}` substituted: the sentences the page prints. */
function tEn(key: string, vars: Record<string, string | number> = {}): string {
  const found = key.split('.').reduce<unknown>((acc, part) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined), en);
  assert.equal(typeof found, 'string', `missing in en: ${key}`);
  return (found as string).replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? `{${name}}`));
}
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function row(over: Partial<SecretSummary> & { id: string }): SecretSummary {
  return { name: 'GITHUB_TOKEN', mode: 'inject', grants: [], configured: true, updated_at: 1, ...over };
}
const everyone = { scope_kind: 'everyone' as const, scope_ref: null };

test('the old spellings read as today\'s: global is everyone, agent:plugin:<id> is a plugin', () => {
  assert.deepEqual(normalizeGrant({ scope_kind: 'global' }), everyone);
  assert.deepEqual(normalizeGrant({ scope_kind: 'agent', scope_ref: 'plugin:acme' }), { scope_kind: 'plugin', scope_ref: 'acme' });
  assert.deepEqual(normalizeGrant({ scope_kind: 'project', scope_ref: ' initech ' }), { scope_kind: 'project', scope_ref: 'initech' });
  assert.equal(grantKey({ scope_kind: 'global' }), 'everyone');
  assert.equal(pluginOfGrant({ scope_kind: 'agent', scope_ref: 'plugin:acme' }), 'acme');
  assert.equal(pluginOfGrant({ scope_kind: 'agent', scope_ref: 'acme.coder' }), null);
});

test('a backend grant is a condition, never a recipient', () => {
  const secret = row({ id: 'a', grants: [{ scope_kind: 'backend', scope_ref: 'claude' }, { scope_kind: 'project', scope_ref: 'x' }] });
  assert.deepEqual(recipientsOf(secret), [{ scope_kind: 'project', scope_ref: 'x' }]);
  assert.equal(isDaemonOnly(row({ id: 'b', grants: [{ scope_kind: 'backend', scope_ref: 'claude' }] })), true);
});

test('recipients read as plain phrases, a plugin as "Plugin <name>"', () => {
  assert.equal(recipientLabel(everyone, tEn), 'All agents');
  assert.equal(recipientLabel({ scope_kind: 'project', scope_ref: 'timonteam' }, tEn), 'Project timonteam');
  assert.equal(recipientLabel({ scope_kind: 'agent', scope_ref: 'plugin:mob' }, tEn), 'Plugin mob');
  assert.equal(scopeSpec('plugin', ' mob '), 'plugin:mob');
  assert.equal(scopeSpec('everyone', ''), 'everyone');
});

const WITH_OPTS = { formatDay: day, now: NOW };

test('one line per name, the sentence of the mock-up', () => {
  const github = groupSecrets([
    row({ id: 'g1', grants: [everyone] }),
    row({ id: 'g2', grants: [{ scope_kind: 'project', scope_ref: 'timonteam' }] }),
  ])[0]!;
  assert.equal(describeGroup(github, tEn, WITH_OPTS), 'All agents · a separate value for the project timonteam');

  const sentry = groupSecrets([row({ id: 's', name: 'SENTRY_DSN', grants: [everyone] })])[0]!;
  assert.equal(describeGroup(sentry, tEn, WITH_OPTS), 'All agents');

  const mob = groupSecrets([row({ id: 'n', name: 'NOTION_TOKEN', grants: [{ scope_kind: 'plugin', scope_ref: 'Mob' }] })])[0]!;
  assert.equal(describeGroup(mob, tEn, WITH_OPTS), 'Plugin Mob');

  const telegram = groupSecrets([row({ id: 't', name: 'TELEGRAM_BOT_TOKEN' })])[0]!;
  assert.equal(describeGroup(telegram, tEn, WITH_OPTS), 'Timon only');

  const openai = groupSecrets([
    row({ id: 'o', name: 'OPENAI_API_KEY', mode: 'broker', grants: [everyone] }),
  ])[0]!;
  assert.equal(describeGroup(openai, tEn, WITH_OPTS), 'Used by Timon for the agents · never shown');

  // Injected and reserved to a backend: it enters that backend's own process, not the agents' environment.
  const codex = groupSecrets([
    row({ id: 'c', name: 'OPENAI_API_KEY', grants: [everyone], conditions: [{ kind: 'backend', ref: 'codex' }] }),
  ])[0]!;
  assert.equal(
    describeGroup(codex, tEn, { ...WITH_OPTS, backendName: (id) => (id === 'codex' ? 'Codex' : id) }),
    'All agents · Reserved for the Codex backend’s credentials (not in the agents’ environment)',
  );
  assert.ok(!/agents on/i.test(describeGroup(codex, tEn, WITH_OPTS)), 'never "for the agents on <backend>"');
});

test('several own values are counted, a reservation without recipient is the backend\'s credentials', () => {
  const many = groupSecrets([
    row({ id: '1', grants: [everyone] }),
    row({ id: '2', grants: [{ scope_kind: 'project', scope_ref: 'a' }] }),
    row({ id: '3', grants: [{ scope_kind: 'agent', scope_ref: 'b.coder' }] }),
  ])[0]!;
  assert.equal(describeGroup(many, tEn, WITH_OPTS), 'All agents · 2 separate values');

  const reserved = groupSecrets([row({ id: 'r', name: 'LLM_KEY', conditions: [{ kind: 'backend', ref: 'llmtr' }] })])[0]!;
  assert.equal(describeGroup(reserved, tEn, WITH_OPTS), 'Reserved for the llmtr backend’s credentials (not in the agents’ environment)');
});

test('conditions end the sentence: a backend, an end date, an ended secret', () => {
  const end = NOW + 40 * DAY;
  const g = groupSecrets([row({ id: 'c', grants: [everyone], conditions: [{ kind: 'backend', ref: 'claude' }, { kind: 'expires_at', ref: String(end) }] })])[0]!;
  assert.equal(describeGroup(g, tEn, WITH_OPTS), `All agents · Reserved for the claude backend’s credentials (not in the agents’ environment) · Until ${day(end)}`);
  const ended = groupSecrets([row({ id: 'e', grants: [everyone], expires_at: NOW - DAY })])[0]!;
  assert.equal(describeGroup(ended, tEn, WITH_OPTS), `All agents · Ended on ${day(NOW - DAY)}`);
});

test('the summary at the bottom of the Access tab adds the sheet up', () => {
  const end = NOW + 60 * DAY;
  const g = groupSecrets([
    row({ id: '1', grants: [everyone], conditions: [{ kind: 'backend', ref: 'claude' }, { kind: 'expires_at', ref: String(end) }] }),
    row({ id: '2', grants: [{ scope_kind: 'project', scope_ref: 'timonteam' }] }),
  ])[0]!;
  assert.equal(
    summarizeGroup(g, tEn, { formatDay: day, now: NOW }),
    `Their own value goes to the project timonteam. Every other agent receives the general value. Reserved for the claude backend’s credentials. It does not enter the agents’ environment. Until ${day(end)}.`,
  );
  assert.equal(summarizeGroup(groupSecrets([row({ id: 'x' })])[0]!, tEn, { formatDay: day }), 'Nobody receives it: only Timon holds it.');
});

test('values are told apart: general, own, and the ones nobody receives', () => {
  const g = groupSecrets([
    row({ id: 'p', grants: [{ scope_kind: 'project', scope_ref: 'a' }] }),
    row({ id: 'e', grants: [everyone] }),
    row({ id: 'n' }),
  ])[0]!;
  assert.equal(g.general?.id, 'e');
  assert.deepEqual(g.apart.map((r) => r.id), ['p']);
  assert.deepEqual(g.unopened.map((r) => r.id), ['n']);
  // The header actions act on the general value; with no general one and several, on none.
  assert.equal(primaryRow(g)?.id, 'e');
  assert.equal(primaryRow(groupSecrets([row({ id: '1', grants: [{ scope_kind: 'project', scope_ref: 'a' }] }), row({ id: '2', grants: [{ scope_kind: 'project', scope_ref: 'b' }] })])[0]!), null);
  assert.equal(primaryRow(groupSecrets([row({ id: 'solo' })])[0]!)?.id, 'solo');
  assert.equal(recipientKindsFor(g).includes('everyone'), false, 'a second general value would collide');
  assert.equal(recipientKindsFor(groupSecrets([row({ id: 'z' })])[0]!).includes('everyone'), true);
});

test('the list is sorted by name and grouped', () => {
  const rows = [row({ id: 'b', name: 'ZED' }), row({ id: 'a', name: 'ALPHA' }), row({ id: 'c', name: 'ZED', grants: [everyone] })];
  assert.deepEqual(sortSecrets(rows).map((s) => s.name), ['ALPHA', 'ZED', 'ZED']);
  assert.deepEqual(groupSecrets(rows).map((g) => [g.name, g.rows.length]), [['ALPHA', 1], ['ZED', 2]]);
});

test('last use of a name is the latest of its values', () => {
  const g = groupSecrets([row({ id: '1', last_used_at: 5 }), row({ id: '2', last_used_at: 9 }), row({ id: '3', last_used_at: null })])[0]!;
  assert.equal(lastUsedOf(g), 9);
  assert.equal(lastUsedOf(groupSecrets([row({ id: 'n' })])[0]!), null);
});

test('"to handle": an agent\'s secret nobody receives, an end within 7 days, an ended one', () => {
  const groups = groupSecrets([
    row({ id: 'a', name: 'ACME_DEPLOY_TOKEN', note: 'created by timonteam.coder (mission m1), generated by the daemon', created_at: NOW - 25 * 60_000 }),
    row({ id: 'b', name: 'DISCORD_WEBHOOK', grants: [everyone], conditions: [{ kind: 'expires_at', ref: String(NOW + 4 * DAY - 1000) }] }),
    row({ id: 'c', name: 'OLD_KEY', grants: [everyone], expires_at: NOW - DAY }),
    row({ id: 'd', name: 'FAR_KEY', grants: [everyone], expires_at: NOW + 30 * DAY }),
    row({ id: 'e', name: 'HUMAN_MADE', note: 'my own note' }),
    row({ id: 'f', name: 'OPENED_ONE', grants: [everyone], note: 'created by timonteam.coder' }),
  ]);
  const items = attentionItems(groups, NOW);
  assert.deepEqual(items.map((i) => [i.group.name, i.reason]), [
    ['ACME_DEPLOY_TOKEN', 'unopened'],
    ['OLD_KEY', 'expired'],
    ['DISCORD_WEBHOOK', 'expiring'],
  ]);
  assert.equal(items[0]!.agent, 'timonteam.coder');
  assert.equal(items[2]!.days, 4);
  assert.equal(createdByAgent('Deploy — requested by a.coder (mission m), lifetime persistent'), 'a.coder');
  assert.equal(createdByAgent('imported from secrets.env'), null);
});

test('a name listed under "to handle" is left out of the list below it', () => {
  const groups = groupSecrets([
    row({ id: 'a', name: 'ACME_DEPLOY_TOKEN', note: 'created by timonteam.coder (mission m1)', created_at: NOW - 60_000 }),
    row({ id: 'b', name: 'SLACK_WEBHOOK', grants: [everyone], expires_at: NOW + 4 * DAY }),
    row({ id: 'c', name: 'SENTRY_DSN', grants: [everyone] }),
  ]);
  const items = attentionItems(groups, NOW);
  assert.deepEqual(items.map((i) => i.group.name).sort(), ['ACME_DEPLOY_TOKEN', 'SLACK_WEBHOOK']);
  assert.deepEqual(withoutAttention(groups, items).map((g) => g.name), ['SENTRY_DSN']);
  assert.deepEqual(withoutAttention(groups, []).map((g) => g.name), ['ACME_DEPLOY_TOKEN', 'SENTRY_DSN', 'SLACK_WEBHOOK']);
});

test('an expiry is read from the field or from the condition, and the date input round-trips', () => {
  assert.equal(expiryOf({ expires_at: 5 }), 5);
  assert.equal(expiryOf({ conditions: [{ kind: 'expires_at', ref: '77' }] }), 77);
  assert.equal(expiryOf({ conditions: [{ kind: 'backend', ref: 'claude' }] }), null);
  assert.deepEqual(backendConditions({ conditions: [{ kind: 'backend', ref: 'claude' }, { kind: 'expires_at', ref: '1' }] }), ['claude']);
  const end = endOfDay('2027-03-31');
  assert.ok(end !== null);
  assert.equal(dayOf(end!), '2027-03-31');
  assert.equal(new Date(end!).getHours(), 23, 'the whole last day counts');
  assert.equal(endOfDay('31/03/2027'), null);
});

test('the search matches the name, the sentence, the note and the recipients, every word', () => {
  const groups = groupSecrets([
    row({ id: '1', name: 'GITHUB_TOKEN', grants: [{ scope_kind: 'project', scope_ref: 'timonteam' }], note: 'CI' }),
    row({ id: '2', name: 'SENTRY_DSN', grants: [everyone] }),
  ]);
  const sentence = (g: (typeof groups)[number]) => describeGroup(g, tEn, WITH_OPTS);
  assert.deepEqual(filterGroups(groups, 'github', sentence).map((g) => g.name), ['GITHUB_TOKEN']);
  assert.deepEqual(filterGroups(groups, 'project timonteam', sentence).map((g) => g.name), ['GITHUB_TOKEN']);
  assert.deepEqual(filterGroups(groups, 'all agents', sentence).map((g) => g.name), ['SENTRY_DSN']);
  assert.deepEqual(filterGroups(groups, 'ci sentry', sentence), []);
  assert.equal(filterGroups(groups, '  ', sentence).length, 2);
});

/* ── Use ─────────────────────────────────────────────────────────────────── */

const BEARER = { type: 'http', hosts: ['api.github.com'], inject: { kind: 'header', name: 'Authorization', template: 'Bearer {{value}}' } } as const;

function brokerUsage(over: Partial<UsageEditor> = {}): UsageEditor {
  return { ...usageFromSecret({ mode: 'broker', broker_spec: JSON.stringify(BEARER) }), ...over };
}

test('an environment variable sends its mode and no spec', () => {
  const usage = usageFromSecret({ mode: 'inject', broker_spec: null });
  assert.deepEqual(buildUsagePayload(usage), { mode: 'inject' });
  assert.equal(usageErrorKey(usage), null);
});

test('each template produces the matching spec, and the JSON only in advanced mode', () => {
  const usage = brokerUsage();
  assert.equal(usage.brokerPreset, 'bearer');
  assert.deepEqual(buildBrokerSpec(usage), BEARER);
  assert.deepEqual(buildBrokerSpec({ ...usage, brokerPreset: 'git' }), { type: 'git', hosts: ['api.github.com'] });
  assert.deepEqual(buildBrokerSpec({ ...usage, brokerPreset: 'header', brokerHeaderName: ' X-Api-Key ' }), {
    type: 'http', hosts: ['api.github.com'], inject: { kind: 'header', name: 'X-Api-Key', template: '{{value}}' },
  });
  const advanced = setUsagePreset(usage, 'advanced');
  assert.deepEqual(JSON.parse(advanced.brokerJson), BEARER, 'the JSON starts from what the templates build');
  const custom = { ...advanced, brokerJson: JSON.stringify({ ...BEARER, inject: { kind: 'header', name: 'Authorization', template: 'token {{value}}' } }) };
  assert.deepEqual((buildBrokerSpec(custom) as { inject: { template: string } }).inject.template, 'token {{value}}');
  assert.equal(usageErrorKey({ ...custom, brokerJson: '{nope' }), 'secretsPage.error.brokerJson');
  assert.equal(usageErrorKey({ ...custom, brokerJson: '{"type":"ftp"}' }), 'secretsPage.error.brokerJson');
});

test('leaving the JSON goes back to a template when one says the same thing', () => {
  const advanced = setUsagePreset(brokerUsage(), 'advanced');
  assert.equal(leaveAdvanced(advanced).brokerPreset, 'bearer');
  const custom = { ...advanced, brokerJson: JSON.stringify({ ...BEARER, inject: { kind: 'header', name: 'Authorization', template: 'token {{value}}' } }) };
  assert.equal(leaveAdvanced(custom).brokerPreset, 'advanced', 'a custom template is not lost');
});

test('an incomplete broker is refused before it reaches the API', () => {
  assert.equal(usageErrorKey(brokerUsage({ brokerHosts: '' })), 'secretsPage.error.brokerHosts');
  assert.equal(usageErrorKey(brokerUsage({ brokerHosts: 'https://api.example.com/v1' })), 'secretsPage.error.brokerHostFormat');
  assert.equal(usageErrorKey(brokerUsage({ brokerPreset: 'header', brokerHeaderName: '' })), 'secretsPage.error.brokerHeader');
  assert.equal(usageErrorKey(brokerUsage({ brokerPreset: 'git', brokerHosts: '' })), 'secretsPage.error.brokerHosts');
  assert.equal(usageErrorKey(brokerUsage()), null);
});

test('a stored spec reopens on the matching template; one this form cannot represent is kept, not rebuilt', () => {
  assert.equal(presetFromSpec(parseBrokerSpec(JSON.stringify(BEARER))), 'bearer');
  assert.equal(presetFromSpec({ type: 'git', hosts: ['github.com'] }), 'git');
  assert.equal(presetFromSpec({ type: 'http', hosts: ['x.io'], inject: { kind: 'header', name: 'X-Key', template: '{{value}}' } }), 'header');
  assert.equal(presetFromSpec({ type: 'http', hosts: ['x.io'], inject: { kind: 'header', name: 'X-Key', template: 'k={{value}}' } }), 'advanced');
  const unknown = usageFromSecret({ mode: 'broker', broker_spec: '{"type":"grpc"}' });
  assert.equal(unknown.brokerSpecKnown, false);
  // The stored spec stays out of the body: the mode is all that is sent.
  assert.deepEqual(buildUsagePayload(unknown), { mode: 'broker' });
  assert.equal(usageErrorKey(unknown), null);
});

test('turning an environment variable into a broker asks for a spec; a withheld one stays withheld', () => {
  const inject = usageFromSecret({ mode: 'inject', broker_spec: null });
  const toBroker = setUsageMode(inject, 'broker', { mode: 'inject' });
  assert.equal(toBroker.brokerSpecKnown, true);
  assert.equal(usageErrorKey(toBroker), 'secretsPage.error.brokerHosts');
  const withheld = usageFromSecret({ mode: 'broker', broker_spec: '{"type":"grpc"}' });
  assert.equal(setUsageMode(withheld, 'inject', { mode: 'broker' }).brokerSpecKnown, false);
});

test('hosts are parsed from free text, deduplicated and lowercased', () => {
  assert.deepEqual(parseHosts('API.GitHub.com\n api.github.com, .example.org'), ['api.github.com', '.example.org']);
});

/* ── Writing ─────────────────────────────────────────────────────────────── */

test('a new secret has a name, a value, and no recipient', () => {
  assert.equal(draftErrorKey(blankDraft()), 'secretsPage.error.name');
  assert.equal(draftErrorKey({ ...blankDraft(), name: 'github_token', value: 'v' }), 'secretsPage.error.name');
  assert.equal(draftErrorKey({ ...blankDraft(), name: 'TOKEN' }), 'secretsPage.error.value');
  assert.equal(draftErrorKey({ ...blankDraft(), name: 'TOKEN', value: 'v' }), null);
  assert.deepEqual(buildCreatePayload({ name: 'API_KEY', value: 'abc', note: ' CI ' }), {
    name: 'API_KEY', mode: 'inject', note: 'CI', grants: [], value: 'abc',
  });
});

test('a value of its own keeps the name and the use of the group', () => {
  const brokered = groupSecrets([row({ id: '1', name: 'API_KEY', mode: 'broker', grants: [everyone], broker_spec: JSON.stringify(BEARER) })])[0]!;
  const payload = buildApartPayload(brokered, { kind: 'project', ref: ' alpha ' }, 'sk-1');
  assert.deepEqual(payload.grants, [{ scope_kind: 'project', scope_ref: 'alpha' }]);
  assert.equal(payload.mode, 'broker');
  assert.deepEqual(payload.broker_spec, BEARER);
  assert.equal(payload.name, 'API_KEY');
  const plain = groupSecrets([row({ id: '2', grants: [everyone] })])[0]!;
  assert.equal('broker_spec' in buildApartPayload(plain, { kind: 'agent', ref: 'a.b' }, 'v'), false);
});

/* ── Plugins as recipients (TODO #597) ───────────────────────────────────── */

test('the consent request is read from the URL, and only when well-formed', () => {
  assert.deepEqual(pluginGrantRequest(new URLSearchParams('grant=GH_TOKEN&plugin=acme')), { name: 'GH_TOKEN', plugin: 'acme' });
  assert.equal(pluginGrantRequest(new URLSearchParams('grant=gh&plugin=acme')), null);
  assert.equal(pluginGrantRequest(new URLSearchParams('grant=GH_TOKEN')), null);
});

test('the card is about the row shared with everyone; otherwise one row, or the operator chooses', () => {
  const shared = row({ id: 's', grants: [everyone] });
  const own = row({ id: 'p', grants: [{ scope_kind: 'project', scope_ref: 'a' }] });
  assert.equal(consentTarget([own, shared], 'GITHUB_TOKEN').secret?.id, 's');
  assert.equal(consentTarget([own], 'GITHUB_TOKEN').secret?.id, 'p');
  assert.equal(consentTarget([own, row({ id: 'q', grants: [{ scope_kind: 'project', scope_ref: 'b' }] })], 'GITHUB_TOKEN').secret, null);
  // The old global spelling still names the shared row.
  assert.equal(consentTarget([own, row({ id: 'g', grants: [{ scope_kind: 'global' }] })], 'GITHUB_TOKEN').secret?.id, 'g');
});

test('a grant to one plugin is not a grant to another, nor to an agent of the same name', () => {
  const secret = row({ id: 'x', grants: [{ scope_kind: 'plugin', scope_ref: 'acme' }, { scope_kind: 'agent', scope_ref: 'beta' }] });
  assert.equal(grantedToPlugin(secret, 'acme'), true);
  assert.equal(grantedToPlugin(secret, 'beta'), false);
  assert.equal(grantedToPlugin(secret, 'other'), false);
  // The spelling of before the rework.
  assert.equal(grantedToPlugin(row({ id: 'y', grants: [{ scope_kind: 'agent', scope_ref: 'plugin:acme' }] }), 'acme'), true);
});

test('the backends a condition can name: every installed one first, never an account instance', () => {
  const installed = [{ id: 'opencode', label: 'OpenCode' }, { id: 'claude', label: 'Claude' }];
  const catalogue = [{ id: 'claude', label: 'Claude' }, { id: 'claude@krz', label: 'Claude', instanceOf: 'claude' }, { id: 'codex' }];
  assert.deepEqual(grantableBackends(installed, catalogue), [
    { value: 'opencode', label: 'OpenCode' },
    { value: 'claude', label: 'Claude' },
    { value: 'codex', label: 'codex' },
  ]);
});

test('the journals of the values of a name merge, newest first', () => {
  const entry = (id: number, at: number): SecretAccessEntry => ({ id, secret_id: 's', name: 'N', mission_id: null, agent: null, at, kind: 'inject', outcome: 'ok', detail: null });
  assert.deepEqual(mergeAccess([[entry(1, 10), entry(2, 30)], [entry(3, 20)]]).map((e) => e.id), [2, 3, 1]);
});

test('the broker templates no longer offer a query parameter', () => {
  assert.deepEqual(BROKER_PRESETS, ['bearer', 'git', 'header']);
  // The daemon only injects into a header: a stored query spec is kept as is, never rebuilt.
  assert.equal(parseBrokerSpec(JSON.stringify({ type: 'http', hosts: ['x.io'], inject: { kind: 'query', name: 'k', template: '{{value}}' } })), null);
});

test('a date alone expires at the end of that day in local time; a day that does not exist is refused', () => {
  assert.equal(endOfDay('2026-12-31'), new Date(2026, 11, 31, 23, 59, 59, 999).getTime());
  assert.equal(endOfDay('2027-02-31'), null);
  assert.equal(endOfDay('2027-13-01'), null);
});

test('a brokered secret reserved to a backend is unusable: said in the sentence, the summary and "to handle"', () => {
  const dead = groupSecrets([
    row({ id: 'd', name: 'DEAD_KEY', mode: 'broker', grants: [everyone], conditions: [{ kind: 'backend', ref: 'codex' }] }),
  ])[0]!;
  assert.equal(describeGroup(dead, tEn, WITH_OPTS), 'Cannot be used: brokered, but reserved for the codex backend’s credentials');
  assert.match(summarizeGroup(dead, tEn, { formatDay: day }), /^Every agent receives the general value\. Cannot be used: .*broker.*\(codex\)/);
  const items = attentionItems([dead], NOW);
  assert.deepEqual(items.map((i) => [i.group.name, i.reason, i.backends]), [['DEAD_KEY', 'unusable', ['codex']]]);

  // The daemon's own flag is enough, whatever the conditions say.
  const flagged = groupSecrets([row({ id: 'f', name: 'FLAGGED', mode: 'broker', grants: [everyone], unusable: true })])[0]!;
  assert.equal(attentionItems([flagged], NOW)[0]!.reason, 'unusable');
  // inject + backend condition stays a normal reservation.
  const fine = groupSecrets([row({ id: 'i', name: 'FINE', grants: [everyone], conditions: [{ kind: 'backend', ref: 'codex' }] })])[0]!;
  assert.deepEqual(attentionItems([fine], NOW), []);
});

test('the sheet of a secret says what a backend condition does, in every language', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  for (const tag of readdirSync(new URL('../locales', import.meta.url)).filter((t) => !t.startsWith('.'))) {
    const core = JSON.parse(readFileSync(new URL(`../locales/${tag}/core.json`, import.meta.url), 'utf8')) as { secretsPage: { condition: { backendHint: string }; phrase: Record<string, string> } };
    assert.ok(core.secretsPage.condition.backendHint.length > 20, `${tag}: backendHint`);
    assert.equal(core.secretsPage.phrase['usedByTimonForOn'], undefined, `${tag}: the false phrase is gone`);
    assert.ok(core.secretsPage.phrase['reservedFor']!.includes('{backend}'), `${tag}: reservedFor`);
  }
});
