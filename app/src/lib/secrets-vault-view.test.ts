import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import en from '../locales/en/core.json';
import { groupSecrets, type SecretSummary } from './secrets';
import { alertOf, buildItems, folderGroups, foldersOf, groupOpen, inFolder, projectFolders, searchItems, tileOf, userNote, whoLine } from './secrets-vault-view';

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const everyone = { scope_kind: 'everyone' as const, scope_ref: null };

function tEn(key: string, vars: Record<string, string | number> = {}): string {
  const found = key.split('.').reduce<unknown>((acc, part) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined), en);
  assert.equal(typeof found, 'string', `missing in en: ${key}`);
  return (found as string).replace(/\{(\w+)\}/g, (_, name: string) => String(vars[name] ?? `{${name}}`));
}

function row(over: Partial<SecretSummary> & { id: string; name: string }): SecretSummary {
  return { mode: 'inject', grants: [], configured: true, updated_at: NOW, created_at: NOW, ...over };
}

const AGENTS = [
  { name: 'api.coder', project: 'api' },
  { name: 'api.main', project: 'api' },
  { name: 'loose', project: null },
];

const ITEMS = buildItems(
  groupSecrets([
    row({ id: 'g1', name: 'GITHUB_TOKEN', grants: [everyone] }),
    row({ id: 'g2', name: 'GITHUB_TOKEN', grants: [{ scope_kind: 'project', scope_ref: 'api' }] }),
    row({ id: 's', name: 'SLACK_WEBHOOK', grants: [{ scope_kind: 'agent', scope_ref: 'api.main' }], expires_at: NOW + 3 * DAY }),
    row({ id: 'd', name: 'DEPLOY_TOKEN', note: 'created by api.coder (mission x)' }),
    row({ id: 'c', name: 'CODEX_API_KEY', grants: [everyone], conditions: [{ kind: 'backend', ref: 'codex' }] }),
    row({ id: 't', name: 'TELEGRAM_BOT_TOKEN' }),
    row({ id: 'o', name: 'OPENAI_API_KEY', mode: 'broker', grants: [everyone] }),
  ]),
  AGENTS,
  NOW,
);
const byId = (id: string) => ITEMS.find((i) => i.row.id === id)!;

test('one item per value: a name with a value for a project is two items, the project one first', () => {
  assert.deepEqual(ITEMS.filter((i) => i.row.name === 'GITHUB_TOKEN').map((i) => i.row.id), ['g2', 'g1']);
});

test('who can use it reads in words, never as the stored model', () => {
  assert.equal(whoLine(byId('g1'), tEn), 'All agents · except api');
  assert.equal(whoLine(byId('g2'), tEn), 'Project api');
  assert.equal(whoLine(byId('s'), tEn), 'Agent api.main');
  assert.equal(whoLine(byId('d'), tEn), 'No agent');
  assert.equal(whoLine(byId('c'), tEn, (id) => (id === 'codex' ? 'Codex' : id)), 'Codex only');
  assert.equal(whoLine(byId('o'), tEn), 'All agents · without seeing the value');
});

test('folders: shared, the project (also through its agents or the agent that made it), no agent', () => {
  assert.deepEqual(byId('g1').folders, ['everyone']);
  assert.deepEqual(byId('s').folders, ['project:api']);
  assert.deepEqual(byId('d').folders, ['project:api']);
  assert.deepEqual(byId('c').folders, ['none']);
  assert.deepEqual(byId('t').folders, ['none']);
  assert.deepEqual(foldersOf(row({ id: 'x', name: 'X', grants: [{ scope_kind: 'agent', scope_ref: 'loose' }] }), AGENTS), ['everyone']);
  assert.deepEqual(projectFolders(ITEMS), ['api']);
});

test('"to check" holds what asks for something, and nothing else', () => {
  assert.deepEqual(ITEMS.filter((i) => inFolder(i, 'todo')).map((i) => i.row.id).sort(), ['d', 's']);
  assert.deepEqual(byId('d').alert, { kind: 'unopened', agent: 'api.coder' });
  assert.equal(byId('s').alert?.kind, 'expiring');
  const g = groupSecrets([row({ id: 'e', name: 'E', grants: [everyone], expires_at: NOW - DAY })])[0]!;
  assert.equal(alertOf(g.rows[0]!, g, NOW)?.kind, 'expired');
});

test('a value agents receive but none used for a month is flagged; one kept for Timon is not', () => {
  const alert = (over: Partial<SecretSummary>) => {
    const g = groupSecrets([row({ id: 'u', name: 'U', ...over })])[0]!;
    return alertOf(g.rows[0]!, g, NOW);
  };
  assert.deepEqual(alert({ grants: [everyone], created_at: NOW - 40 * DAY, last_used_at: null }), { kind: 'unused', days: 40, never: true });
  assert.deepEqual(alert({ grants: [everyone], created_at: NOW - 90 * DAY, last_used_at: NOW - 31 * DAY }), { kind: 'unused', days: 31, never: false });
  assert.equal(alert({ grants: [everyone], created_at: NOW - 90 * DAY, last_used_at: NOW - 2 * DAY }), null);
  assert.equal(alert({ grants: [everyone], created_at: NOW - 10 * DAY, last_used_at: null }), null);
  // Nobody receives it, or only a backend: there is no use to count.
  assert.equal(alert({ created_at: NOW - 40 * DAY }), null);
  assert.equal(alert({ grants: [everyone], conditions: [{ kind: 'backend', ref: 'codex' }], created_at: NOW - 40 * DAY }), null);
});

test('a value unchanged for six months is worth renewing; access changes do not reset it', () => {
  const g = groupSecrets([
    row({ id: 'v', name: 'V', grants: [everyone], created_at: NOW - 400 * DAY, value_set_at: NOW - 200 * DAY, updated_at: NOW, last_used_at: NOW - DAY }),
  ])[0]!;
  assert.deepEqual(alertOf(g.rows[0]!, g, NOW), { kind: 'stale', months: 6, since: NOW - 200 * DAY });
  const fresh = groupSecrets([row({ id: 'w', name: 'W', grants: [everyone], created_at: NOW - 400 * DAY, value_set_at: NOW - 20 * DAY, last_used_at: NOW })])[0]!;
  assert.equal(alertOf(fresh.rows[0]!, fresh, NOW), null);
});

test('project folders group by workspace, the projects without one last; none at all stays flat', () => {
  const items = buildItems(
    groupSecrets([
      row({ id: 'a', name: 'A', grants: [{ scope_kind: 'project', scope_ref: 'api' }] }),
      row({ id: 'b', name: 'B', grants: [{ scope_kind: 'project', scope_ref: 'web' }, { scope_kind: 'project', scope_ref: 'api' }] }),
      row({ id: 'c', name: 'C', grants: [{ scope_kind: 'project', scope_ref: 'blog' }] }),
      row({ id: 'd', name: 'D', grants: [{ scope_kind: 'project', scope_ref: 'loose' }] }),
    ]),
    [],
    NOW,
  );
  const spaces = [{ slug: 'perso', name: 'Personal' }, { slug: 'prod', name: 'Product' }];
  const where = new Map([['api', 'prod'], ['web', 'prod'], ['blog', 'perso'], ['loose', null]]);
  const groups = folderGroups(items, where, spaces)!;
  assert.deepEqual(
    groups.map((g) => [g.workspace?.name ?? null, g.projects, g.count]),
    [['Personal', ['blog'], 1], ['Product', ['api', 'web'], 2], [null, ['loose'], 1]],
  );
  assert.equal(folderGroups(items, new Map(), spaces), null);
  // Folded past FOLD_PAST unless chosen; the group of the open folder always shows.
  assert.equal(groupOpen(groups[1]!, 'all', {}, 3), true);
  assert.equal(groupOpen(groups[1]!, 'all', {}, 12), false);
  assert.equal(groupOpen(groups[1]!, 'all', { prod: true }, 12), true);
  assert.equal(groupOpen(groups[1]!, 'project:web', { prod: false }, 12), true);
});

test('the search reads the name, the note and the sentence', () => {
  const sentence = (i: (typeof ITEMS)[number]) => whoLine(i, tEn);
  assert.deepEqual(searchItems(ITEMS, 'project api', sentence).map((i) => i.row.id), ['g2']);
  assert.deepEqual(searchItems(ITEMS, 'slack', sentence).map((i) => i.row.id), ['s']);
});

test('a tile shows a brand when the name has one, else the first word that names something', () => {
  assert.equal(tileOf('GITHUB_TOKEN'), 'GH');
  assert.equal(tileOf('APP_MOBILE_FIREBASE_KEY'), 'FB');
  assert.equal(tileOf('ACME_DEPLOY_TOKEN'), 'AC');
  assert.equal(tileOf('API_KEY'), 'AP');
});

test('a stamp Timon wrote is not shown as the operator\'s note', () => {
  assert.equal(userNote('created by api.coder (mission demo), generated by the daemon'), null);
  assert.equal(userNote('imported from ~/.timon/secrets.env'), null);
  assert.equal(userNote('Token for the deploy repository'), 'Token for the deploy repository');
  assert.equal(userNote('  '), null);
});
