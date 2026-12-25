import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  catalogRequirementText,
  installErrorMessage,
  stageFromCatalog,
  stagedCatalogChildren,
  type PluginPreview,
} from './plugin-install';
import { permissionLineKey, plainPermissionLines } from './plugin-permissions';

type Call = { url: string; init: RequestInit | undefined };

function mockFetch(respond: (url: string) => Response): { calls: Call[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return respond(String(input));
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test('a catalog install sends an id (and a version or channel), never an address', async () => {
  const preview = { token: 'a'.repeat(48), origin: 'catalog', children: [] } as unknown as PluginPreview;
  const catalog = { id: 'kanban-stats', trust: 'verified' };
  const mock = mockFetch(() => Response.json({ preview, catalog, children: [] }, { status: 201 }));
  try {
    const staged = await stageFromCatalog('kanban-stats', { channel: 'beta' });
    assert.equal(mock.calls[0]?.url, '/api/ui/plugin-install/catalog');
    assert.equal(mock.calls[0]?.init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(mock.calls[0]?.init?.body)), { id: 'kanban-stats', channel: 'beta' });
    assert.deepEqual(staged.catalog, catalog);
    assert.deepEqual(staged.catalogChildren, []);
  } finally {
    mock.restore();
  }
});

test('a refusal reads as a sentence; an incompatible version says what it requires', () => {
  assert.equal(installErrorMessage(422, { error: 'sha256-mismatch', message: 'x' }), 'The download is not the one the catalog signed: it was discarded.');
  assert.equal(installErrorMessage(422, { error: 'revoked', message: 'x' }), 'The catalog revoked this plugin: it is not installed.');
  assert.equal(
    installErrorMessage(422, { error: 'incompatible', requires: { kind: 'api', apiVersion: 30, daemonApiVersion: 29, timonVersion: '0.1.15' } }),
    'Requires a Timon newer than 0.1.15.',
  );
  assert.equal(catalogRequirementText({ kind: 'node', range: '>=26', node: '24.11.0' }), 'Requires Node >=26; this Timon runs plugins on Node 24.11.0.');
  assert.equal(installErrorMessage(403, { error: 'forbidden' }), 'Only a superadmin signed in to Timon can install a plugin.');
});

test('the children a bundle resolved in the catalog: only the staged ones are confirmed', () => {
  const child = { token: 'b'.repeat(48) } as PluginPreview;
  const preview = {
    token: 'a'.repeat(48),
    catalogChildren: [
      { id: 'one', state: 'staged', preview: child, catalog: {} },
      { id: 'two', state: 'refused', code: 'revoked', message: 'x', requires: null },
      { id: 'three', state: 'absent' },
    ],
  } as unknown as PluginPreview;
  assert.deepEqual(stagedCatalogChildren(preview).map((c) => c.id), ['one']);
});

test('permissions in plain words: one line per family, the sensitive ones first, an unknown one by its id', () => {
  const lines = plainPermissionLines(['missions:read', 'usage:read', 'missions:spawn', 'host:exec', 'http:outbound', 'brand-new:thing'], ['host:exec']);
  assert.deepEqual(lines.map((line) => [line.key, line.permissions, line.sensitive]), [
    ['pluginsPage.catalog.permission.hostExec', ['host:exec'], true],
    ['pluginsPage.catalog.permission.missions', ['missions:read', 'missions:spawn'], false],
    ['pluginsPage.catalog.permission.usage', ['usage:read'], false],
    ['pluginsPage.catalog.permission.httpOutbound', ['http:outbound'], false],
    [null, ['brand-new:thing'], false],
  ]);
  assert.equal(permissionLineKey('http:public'), 'pluginsPage.catalog.permission.httpPublic');
});

test('every permission of the daemon has a plain sentence in English', () => {
  const manifest = readFileSync(join(process.cwd(), '..', 'orchestrator', 'src', 'plugins', 'manifest.ts'), 'utf8');
  const block = /export const PLUGIN_PERMISSIONS = \[([\s\S]*?)\] as const;/.exec(manifest)?.[1] ?? '';
  const permissions = [...block.matchAll(/'([a-z:*-]+)'/g)].map((match) => match[1] ?? '');
  assert.ok(permissions.length > 50, 'the list was read');
  const english = JSON.parse(readFileSync(join(process.cwd(), 'src', 'locales', 'en', 'plugins.json'), 'utf8')) as {
    pluginsPage: { catalog: { permission: Record<string, string> } };
  };
  for (const permission of permissions) {
    const key = permissionLineKey(permission);
    assert.ok(key, `${permission} has a line`);
    assert.ok(english.pluginsPage.catalog.permission[key.split('.').pop() ?? ''], `${permission}: ${key}`);
  }
});
