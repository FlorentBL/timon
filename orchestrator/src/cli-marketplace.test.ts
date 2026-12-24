/**
 * `timon plugin search|info|install|outdated|update|rollback` against a stub
 * daemon answering a fixture catalog: what each command prints, the routes it
 * takes, the confirmation it asks before anything is installed, and a readable
 * sentence when the catalog or the daemon cannot be reached. Never the daemon
 * of the machine, never the catalog's site.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { cli } from '../tests/helpers/mcp-cli-parity.js';

type Answer = { status: number; body: unknown };
type Seen = { method: string; url: string; body: Record<string, unknown> };

const TOKEN = 'a'.repeat(48);
const CHILD_TOKEN = 'b'.repeat(48);
const UPDATE_TOKEN = 'c'.repeat(48);
const MORE_TOKEN = 'd'.repeat(48);

const INDEX = { seq: 42, expiresAt: '2026-12-18T00:00:00Z', expired: false, source: 'network' };
const LISTING = {
  items: [
    {
      id: 'kanban-stats', publisher: 'acme-tools', trust: 'verified', latest: { stable: '1.4.1', beta: null }, version: '1.4.1',
      channel: 'stable', apiVersion: 29, compatible: true, refusal: null, permissions: ['usage:read'], size: 1200,
      publishedAt: '2026-12-01T00:00:00Z', label: 'Kanban statistics', description: 'Charts of your board.',
    },
    {
      id: 'future-plugin', publisher: 'acme-tools', trust: 'community', latest: { stable: '3.0.0', beta: null }, version: '3.0.0',
      channel: 'stable', apiVersion: 30, compatible: false, permissions: [], size: 900, publishedAt: '2026-12-02T00:00:00Z',
      refusal: { code: 'incompatible', message: 'future-plugin@3.0.0 requires a Timon newer than 0.1.15', requires: null },
      label: null, description: null,
    },
  ],
  total: 2,
  index: INDEX,
};
const PAGE = {
  page: {
    id: 'kanban-stats', publisher: { handle: 'acme-tools', displayName: 'Acme tools', verified: true }, trust: 'verified',
    label: 'Kanban statistics', description: 'Charts of your board.', icon: null, categories: [], keywords: [],
    homepage: 'https://acme.example.com', repository: null, support: null, license: 'MIT',
    latest: { stable: '1.4.1', beta: '2.0.0-beta.1' }, permissions: ['usage:read'], installs: 1234,
  },
  fetchedAt: '2026-12-11T00:00:00.000Z',
  stale: false,
  indexed: {
    id: 'kanban-stats', publisher: 'acme-tools', trust: 'verified', latest: { stable: '1.4.1', beta: '2.0.0-beta.1' },
    versions: [
      { version: '2.0.0-beta.1', channel: 'beta', apiVersion: 29, publishedAt: '2026-12-05T00:00:00Z', yanked: null },
      { version: '1.4.1', channel: 'stable', apiVersion: 29, publishedAt: '2026-12-01T00:00:00Z', yanked: null },
    ],
  },
};
function preview(token: string, id: string, version: string, installed: string | null = null) {
  return {
    token, origin: 'catalog', format: 'archive', pkg: `@acme/${id}`, version, id, label: id === 'kanban-stats' ? 'Kanban statistics' : null,
    permissions: ['usage:read'], provider: null, vault: null, installed: installed ? { version: installed } : null,
    installable: true, blocked: null, manifestError: null, engineError: null,
  };
}
const CHECKS = [
  { check: 'index-signed' }, { check: 'archive-digest', sha256: 'f'.repeat(64) }, { check: 'package-signature', keyId: 'timon-marketplace-2026-12' },
  { check: 'not-revoked' }, { check: 'compatible', apiVersion: 29, node: '24.11.0' }, { check: 'review', reviewed: true },
];
const STAGED = {
  preview: preview(TOKEN, 'kanban-stats', '1.4.1'),
  catalog: {
    id: 'kanban-stats', version: '1.4.1', channel: 'stable', publisher: 'acme-tools', trust: 'verified',
    permissions: ['usage:read', 'tasks:write'], sensitive: ['tasks:write'], size: 1200, publishedAt: '2026-12-01T00:00:00Z', checks: CHECKS,
  },
  children: [
    { id: 'board-charts', state: 'staged', preview: preview(CHILD_TOKEN, 'board-charts', '1.0.0'), catalog: { version: '1.0.0', permissions: [] } },
    { id: 'gone-child', state: 'refused', code: 'revoked', message: 'gone-child@1.0.0 was revoked by the plugin catalog: malware', requires: null },
  ],
};
const EMPTY_SURFACE = { permissions: [], hosts: [], binaries: [], secrets: [], slots: [], publicRoutes: [], webhooks: [] };
const UPDATES = {
  channel: 'stable',
  count: 2,
  items: [
    { id: 'acme-notes', pkg: '@acme/notes', installed: '1.0.0', version: '1.1.0', channel: 'stable', publishedAt: '2026-12-09T00:00:00Z', consent: 'none', added: null, auto: false, held: false },
    { id: 'acme-mail', pkg: '@acme/mail', installed: '2.0.0', version: '2.1.0', channel: 'stable', publishedAt: '2026-12-09T00:00:00Z', consent: 'required', added: { ...EMPTY_SURFACE, hosts: ['mail.example.com'] }, auto: false, held: false },
  ],
  incompatible: [{ id: 'acme-old', installed: '1.0.0', version: '2.0.0', needs: { reason: 'api', apiVersion: 31 } }],
  plugins: [
    { id: 'acme-mail', version: '2.0.0', auto: false, rollback: null },
    { id: 'acme-notes', version: '1.0.0', auto: false, rollback: '0.9.0' },
  ],
};

function catalogDaemon(overrides: Record<string, Answer> = {}): Record<string, Answer> {
  return {
    'GET /api/marketplace/plugins?q=kanban': { status: 200, body: LISTING },
    'GET /api/marketplace/plugins': { status: 200, body: LISTING },
    'GET /api/marketplace/plugins/kanban-stats': { status: 200, body: PAGE },
    'GET /api/marketplace/plugins/down-plugin': { status: 502, body: { error: 'marketplace_unavailable', code: 'marketplace_unavailable', message: 'the plugin catalog cannot be reached' } },
    'GET /api/marketplace/plugins/nowhere-plugin': { status: 404, body: { error: 'marketplace_not_found', code: 'marketplace_not_found', message: 'not in the plugin catalog' } },
    'POST /api/marketplace/install': { status: 201, body: STAGED },
    'POST /api/plugins/-/install/confirm': { status: 200, body: { ok: true, id: 'kanban-stats', pkg: '@acme/kanban-stats', version: '1.4.1', refused: null } },
    [`DELETE /api/plugins/-/install/staged/${TOKEN}`]: { status: 204, body: '' },
    [`DELETE /api/plugins/-/install/staged/${CHILD_TOKEN}`]: { status: 204, body: '' },
    [`DELETE /api/plugins/-/install/staged/${MORE_TOKEN}`]: { status: 204, body: '' },
    'GET /api/marketplace/updates': { status: 200, body: UPDATES },
    'POST /api/marketplace/updates/acme-notes/prepare': {
      status: 201, body: { id: 'acme-notes', from: '1.0.0', to: '1.1.0', diff: { added: EMPTY_SURFACE, removed: EMPTY_SURFACE, requiresConsent: false }, preview: preview(UPDATE_TOKEN, 'acme-notes', '1.1.0', '1.0.0') },
    },
    'POST /api/marketplace/updates/acme-mail/prepare': {
      status: 201, body: { id: 'acme-mail', from: '2.0.0', to: '2.1.0', diff: { added: { ...EMPTY_SURFACE, hosts: ['mail.example.com'] }, removed: EMPTY_SURFACE, requiresConsent: true }, preview: preview(MORE_TOKEN, 'acme-mail', '2.1.0', '2.0.0') },
    },
    'POST /api/marketplace/updates/acme-notes/rollback': { status: 200, body: { id: 'acme-notes', from: '1.0.0', to: '0.9.0' } },
    ...overrides,
  };
}

async function withCatalog(answers: Record<string, Answer>, fn: (base: string, seen: Seen[]) => Promise<void>): Promise<void> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer | string) => { raw += String(c); });
    req.on('end', () => {
      const key = `${req.method} ${req.url}`;
      seen.push({ method: req.method ?? '', url: req.url ?? '', body: raw ? JSON.parse(raw) as Record<string, unknown> : {} });
      const answer = answers[key] ?? { status: 404, body: '<!DOCTYPE html><title>Not found</title>' };
      if (answer.status === 204) { res.writeHead(204); res.end(); return; }
      const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
      res.writeHead(answer.status, { 'content-type': typeof answer.body === 'string' ? 'text/html' : 'application/json' });
      res.end(text);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen); }
  finally { server.closeAllConnections(); server.close(); }
}

const calls = (seen: Seen[]) => seen.map((s) => `${s.method} ${s.url}`);

test('search prints the catalog held, with what is not offered here and why', async () => {
  await withCatalog(catalogDaemon(), async (base, seen) => {
    const run = await cli(base, ['plugin', 'search', 'kanban']);
    assert.equal(run.code, 0, run.out);
    assert.deepEqual(calls(seen), ['GET /api/marketplace/plugins?q=kanban']);
    assert.match(run.out, /kanban-stats {2}1\.4\.1 {2}verified publisher, by acme-tools {2}Kanban statistics/);
    assert.match(run.out, /Charts of your board\./);
    assert.match(run.out, /future-plugin .*\n {4}not offered here: future-plugin@3\.0\.0 requires a Timon newer than 0\.1\.15/);
    assert.match(run.out, /2 plugins\. Details: timon plugin info <id>/);
    const json = await cli(base, ['plugin', 'search', '--json']);
    assert.equal(JSON.parse(json.out).total, 2);
  });
});

test('search with no index ever verified says so, exit 1', async () => {
  const empty = { status: 200, body: { items: [], total: 0, index: { seq: null, expiresAt: null, expired: false, source: null } } };
  await withCatalog(catalogDaemon({ 'GET /api/marketplace/plugins?q=kanban': empty }), async (base) => {
    const run = await cli(base, ['plugin', 'search', 'kanban']);
    assert.equal(run.code, 1);
    assert.match(run.out, /no verified catalog index is held yet: the daemon has not reached the plugin catalog/);
  });
});

test('info prints the page and the signed versions; unreachable or unknown is a sentence', async () => {
  await withCatalog(catalogDaemon(), async (base) => {
    const run = await cli(base, ['plugin', 'info', 'kanban-stats']);
    assert.equal(run.code, 0, run.out);
    assert.match(run.out, /^Kanban statistics \(kanban-stats\)\nby Acme tools \(acme-tools, verified\) · verified publisher/);
    assert.match(run.out, /latest: 1\.4\.1 \(stable\), 2\.0\.0-beta\.1 \(beta\)/);
    assert.match(run.out, /permissions: usage:read\nlicense: MIT\ninstalls: 1234/);
    assert.match(run.out, / {2}2\.0\.0-beta\.1 {2}beta {2}plugin API 29 {2}2026-12-05/);
    assert.match(run.out, /install: timon plugin install kanban-stats/);

    const down = await cli(base, ['plugin', 'info', 'down-plugin']);
    assert.equal(down.code, 1);
    assert.match(down.out, /down-plugin: the plugin catalog cannot be reached right now/);
    const unknown = await cli(base, ['plugin', 'info', 'nowhere-plugin']);
    assert.equal(unknown.code, 1);
    assert.match(unknown.out, /nowhere-plugin: not in the plugin catalog\./);
    assert.equal((await cli(base, ['plugin', 'info', '../admin'])).code, 64);
  });
});

test('install asks first: with no answer, the staged previews are dropped and nothing is installed', async () => {
  await withCatalog(catalogDaemon(), async (base, seen) => {
    const run = await cli(base, ['plugin', 'install', 'kanban-stats']);
    assert.equal(run.code, 1, run.out);
    assert.match(run.out, /Kanban statistics — kanban-stats@1\.4\.1 \(stable, @acme\/kanban-stats\)/);
    assert.match(run.out, /publisher: acme-tools · verified publisher/);
    assert.match(run.out, /SENSITIVE: tasks:write/);
    assert.match(run.out, /checks: catalog index signed; archive matches the signed digest; package signed by the catalog \(timon-marketplace-2026-12\)/);
    assert.match(run.out, /with board-charts@1\.0\.0/);
    assert.match(run.out, /without gone-child: gone-child@1\.0\.0 was revoked/);
    assert.match(run.out, /Install and activate\? \[y\/N\]/);
    assert.match(run.out, /cancelled, nothing installed/);
    assert.deepEqual(calls(seen), [
      'POST /api/marketplace/install',
      `DELETE /api/plugins/-/install/staged/${TOKEN}`,
      `DELETE /api/plugins/-/install/staged/${CHILD_TOKEN}`,
    ]);
    assert.ok(!calls(seen).includes('POST /api/plugins/-/install/confirm'));
  });
});

test('install --yes confirms the bundle\'s children first, then the plugin, through the gallery\'s confirmation', async () => {
  await withCatalog(catalogDaemon(), async (base, seen) => {
    const run = await cli(base, ['plugin', 'install', 'kanban-stats@1.4.1', '--channel', 'beta', '--yes']);
    assert.equal(run.code, 0, run.out);
    assert.deepEqual(seen[0]?.body, { id: 'kanban-stats', version: '1.4.1', channel: 'beta' });
    const confirms = seen.filter((s) => s.url === '/api/plugins/-/install/confirm').map((s) => s.body);
    assert.deepEqual(confirms, [{ token: CHILD_TOKEN, confirm: true }, { token: TOKEN, confirm: true }]);
    assert.match(run.out, /kanban-stats@1\.4\.1 installed — the daemon loads it within the second, no restart/);
    assert.equal((await cli(base, ['plugin', 'install', 'https://evil.example/x.tgz', '--yes'])).code, 64);
    assert.equal((await cli(base, ['plugin', 'install', 'kanban-stats', '--channel', 'nightly'])).code, 64);
  });
});

test('install refused by the daemon (a mission token) prints why and how, exit 2', async () => {
  const refused = {
    status: 403,
    body: { error: 'forbidden', code: 'operator_only', reason: 'only a superadmin signed in to the app, or the operator\'s terminal, may install or update a plugin from the catalog', hint: 'an agent never installs a plugin: send the person to the plugin page of the app, where they confirm the install', caller: 'mission' },
  };
  await withCatalog(catalogDaemon({ 'POST /api/marketplace/install': refused }), async (base, seen) => {
    const run = await cli(base, ['plugin', 'install', 'kanban-stats', '--yes']);
    assert.equal(run.code, 2);
    assert.match(run.out, /cannot install kanban-stats: only a superadmin signed in to the app.*Hint: an agent never installs a plugin/);
    assert.deepEqual(calls(seen), ['POST /api/marketplace/install']);
  });
});

test('outdated lists the updates, what asks for more, and what this Timon cannot run', async () => {
  await withCatalog(catalogDaemon(), async (base, seen) => {
    const run = await cli(base, ['plugin', 'outdated']);
    assert.equal(run.code, 0, run.out);
    assert.deepEqual(calls(seen), ['GET /api/marketplace/updates']);
    assert.match(run.out, /acme-notes {2}1\.0\.0 → 1\.1\.0\n/);
    assert.match(run.out, /acme-mail {2}2\.0\.0 → 2\.1\.0 {2}\[asks for more: hosts mail\.example\.com\]/);
    assert.match(run.out, /acme-old {2}1\.0\.0 → 2\.0\.0 {2}not offered: needs plugin API 31, a newer Timon/);
  });
});

test('update --yes applies a version that asks for nothing new; one that asks for more is never covered by --yes', async () => {
  await withCatalog(catalogDaemon(), async (base, seen) => {
    const run = await cli(base, ['plugin', 'update', 'acme-notes', '--yes']);
    assert.equal(run.code, 0, run.out);
    assert.deepEqual(calls(seen), ['POST /api/marketplace/updates/acme-notes/prepare', 'POST /api/plugins/-/install/confirm']);
    assert.deepEqual(seen[1]?.body, { token: UPDATE_TOKEN, confirm: true });
    assert.match(run.out, /acme-notes updated to 1\.1\.0 — no restart/);

    seen.length = 0;
    const more = await cli(base, ['plugin', 'update', 'acme-mail', '--yes']);
    assert.equal(more.code, 0, more.out);
    assert.match(more.out, /adds: hosts mail\.example\.com/);
    assert.match(more.out, /asks for more than you consented to/);
    assert.match(more.out, /acme-mail left at 2\.0\.0/);
    assert.deepEqual(calls(seen), ['POST /api/marketplace/updates/acme-mail/prepare', `DELETE /api/plugins/-/install/staged/${MORE_TOKEN}`]);
  });
});

test('update --all goes through every update offered', async () => {
  await withCatalog(catalogDaemon(), async (base, seen) => {
    const run = await cli(base, ['plugin', 'update', '--all', '--yes']);
    assert.equal(run.code, 0, run.out);
    assert.deepEqual(calls(seen).filter((c) => c.endsWith('/prepare')), [
      'POST /api/marketplace/updates/acme-notes/prepare',
      'POST /api/marketplace/updates/acme-mail/prepare',
    ]);
    assert.equal((await cli(base, ['plugin', 'update'])).code, 64);
  });
});

test('rollback asks, then puts the kept version back; with nothing kept it says so', async () => {
  await withCatalog(catalogDaemon(), async (base, seen) => {
    const asked = await cli(base, ['plugin', 'rollback', 'acme-notes']);
    assert.equal(asked.code, 1);
    assert.match(asked.out, /Put acme-notes 0\.9\.0 back in place of 1\.0\.0\?/);
    assert.ok(!calls(seen).includes('POST /api/marketplace/updates/acme-notes/rollback'));

    const run = await cli(base, ['plugin', 'rollback', 'acme-notes', '--yes']);
    assert.equal(run.code, 0, run.out);
    assert.match(run.out, /acme-notes rolled back: 1\.0\.0 → 0\.9\.0/);
    const none = await cli(base, ['plugin', 'rollback', 'acme-mail', '--yes']);
    assert.equal(none.code, 1);
    assert.match(none.out, /no previous version of it is kept/);
  });
});

test('a daemon without the marketplace module, or no daemon at all: a sentence, not a stack', async () => {
  await withCatalog({}, async (base) => {
    const run = await cli(base, ['plugin', 'search', 'kanban']);
    assert.equal(run.code, 1);
    assert.match(run.out, /the plugin catalog is not available on this daemon \(module @timon\/marketplace off/);
  });
  const server = http.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const closed = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  server.close();
  await once(server, 'close');
  const run = await cli(closed, ['plugin', 'outdated']);
  assert.equal(run.code, 2);
  assert.match(run.out, /the Timon daemon cannot be reached at http:\/\/127\.0\.0\.1:\d+: is it running\?/);
  assert.doesNotMatch(run.out, /at fetch|TypeError/);
});
