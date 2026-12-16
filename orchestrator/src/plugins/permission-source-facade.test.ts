import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestAccount } from '../../tests/helpers/accounts.js';

const { dbApi } = await import('../db.js');
const { createPermissionSourceFacade, PermissionSourceError } = await import('./permission-source-facade.js');
const { permissionSourceHolder } = await import('../users/permission-source.js');
const { PluginPermissionError } = await import('./context.js');
const { grantsAllow } = await import('../users/permissions.js');

function facade(pluginId: string, opts: { trusted?: boolean; granted?: boolean } = {}) {
  const disposers: Array<() => void> = [];
  const source = createPermissionSourceFacade({
    pluginId,
    assertPermission: () => { if (opts.granted === false) throw new PluginPermissionError(pluginId, 'accounts:permissions-source'); },
    trusted: opts.trusted ?? true,
    onUnload: (fn) => { disposers.push(fn); },
  });
  return { source, unload: () => { for (const fn of disposers.splice(0)) fn(); } };
}

const member = createTestAccount(dbApi, { email: 'member@example.com', name: 'Member', passwordHash: 'x' });
test('without a source, an account holds no right: refused by default', () => {
  assert.equal(permissionSourceHolder(), null);
  assert.deepEqual(dbApi.listPermissionsForUser(member.id), []);
});

test('a source that throws grants nothing', () => {
  const { source, unload } = facade('broken-directory');
  source.register(() => { throw new Error('directory unreadable'); });
  assert.deepEqual(dbApi.listPermissionsForUser(member.id), []);
  unload();
  assert.deepEqual(dbApi.listPermissionsForUser(member.id), [], 'released at unload: back to nothing');
});

test('a registered source answers, cached until invalidated', () => {
  const { source, unload } = facade('team-directory');
  let rights = ['missions:read', 'kanban:write', 'missions:read', '', 42 as unknown as string];
  let calls = 0;
  const handle = source.register((userId) => { calls++; return userId === member.id ? rights : []; });
  assert.deepEqual(dbApi.listPermissionsForUser(member.id), ['kanban:write', 'missions:read'], 'deduplicated, sorted, strings only');
  assert.deepEqual(dbApi.listPermissionsForUser(member.id), ['kanban:write', 'missions:read']);
  assert.equal(calls, 1, 'the auth path does not ask the plugin on every request');
  rights = ['notify'];
  handle.invalidate(member.id);
  assert.deepEqual(dbApi.listPermissionsForUser(member.id), ['notify']);
  rights = ['storage'];
  handle.invalidate();
  assert.deepEqual(dbApi.listPermissionsForUser(member.id), ['storage']);
  assert.equal(calls, 3);
  unload();
});

test('one source at a time, and never from an unsigned plugin or without the permission', () => {
  const first = facade('directory-a');
  first.source.register(() => []);
  const second = facade('directory-b');
  assert.throws(() => second.source.register(() => ['*']), (err: unknown) => err instanceof PermissionSourceError && err.code === 'held');
  first.unload();
  const unsigned = facade('unsigned-directory', { trusted: false });
  assert.throws(() => unsigned.source.register(() => ['*']), (err: unknown) => err instanceof PermissionSourceError && err.code === 'not_trusted');
  const denied = facade('denied-directory', { granted: false });
  assert.throws(() => denied.source.register(() => ['*']), PluginPermissionError);
  assert.equal(permissionSourceHolder(), null);
  assert.deepEqual(dbApi.listPermissionsForUser(member.id), [], 'no refused registration changed anyone\'s rights');
});

test('the source reads the catalogue of rights the core checks, never from an unsigned plugin', () => {
  const { source, unload } = facade('catalogue-reader');
  const catalogue = source.catalog();
  const permissions = catalogue.actions.map((a) => a.permission);
  assert.ok(permissions.includes('*'));
  assert.ok(permissions.includes('missions:spawn'));
  assert.ok(Array.isArray(catalogue.plugins));
  unload();
  assert.throws(() => facade('unsigned-catalogue', { trusted: false }).source.catalog(),
    (err: unknown) => err instanceof PermissionSourceError && err.code === 'not_trusted');
  assert.throws(() => facade('denied-catalogue', { granted: false }).source.catalog(), PluginPermissionError);
});

test('explain answers what the core answers for an account holding that list', () => {
  const { source, unload } = facade('rights-explainer');
  const groups = ['plugins:*', 'missions:read', '-plugins:manage', 'missions:read', 'users:*', '-users:manage'];
  const requests = ['plugins:read', 'plugins:manage', 'plugins:manage:all', 'missions:read', 'missions:read:all',
    'users:read', 'users:manage:all', 'kanban:write'];
  // An account whose source answers this list: the core's own check is the reference.
  source.register((userId) => (userId === member.id ? groups : []));
  const all = source.explainAll(groups, requests);
  for (const [i, request] of requests.entries()) {
    const held = dbApi.listPermissionsForUser(member.id);
    assert.equal(source.explain(groups, request).allowed, grantsAllow(held, request), request);
    assert.deepEqual(all[i], source.explain(groups, request));
  }
  assert.deepEqual(source.explain(groups, 'plugins:manage:all'), {
    request: 'plugins:manage:all', allowed: false, grantedBy: ['plugins:*'], deniedBy: ['-plugins:manage'], ignored: [],
  }, 'the deny wins, on the scopes of its action too');
  assert.deepEqual(source.explain(['*'], 'users:manage:all').grantedBy, ['*']);
  assert.equal(source.explain(['missions:read'], 'missions:read:all').allowed, false, 'own does not cover all');
  assert.deepEqual(source.explain(['missions:read:all'], 'missions:read').grantedBy, ['missions:read:all'], 'all covers own');
  assert.deepEqual(source.explain(['kanban:write', 'two words'], 'kanban:write').ignored, ['two words']);
  unload();
  assert.equal(facade('no-source-needed').source.explain(['*'], 'notify').allowed, true, 'pure: works without a registered source');
});

test('explain refuses an invalid input, an unsigned plugin and a plugin without the permission', () => {
  const { source } = facade('strict-explainer');
  const invalid = (err: unknown) => err instanceof PermissionSourceError && err.code === 'invalid';
  for (const request of ['', ' ', '-missions:read', 'two words', 'missions::read', 42 as unknown as string]) {
    assert.throws(() => source.explain(['*'], request), invalid, JSON.stringify(request));
  }
  assert.throws(() => source.explain('*' as unknown as string[], 'notify'), invalid);
  assert.throws(() => source.explain([7 as unknown as string], 'notify'), invalid);
  assert.throws(() => source.explain(['x'.repeat(201)], 'notify'), invalid);
  assert.throws(() => source.explain(Array.from({ length: 5001 }, () => 'notify'), 'notify'), invalid);
  assert.throws(() => source.explainAll(['*'], ['notify', '-notify']), invalid);
  assert.throws(() => source.explainAll(['*'], Array.from({ length: 1001 }, () => 'notify')), invalid);
  assert.throws(() => facade('unsigned-explainer', { trusted: false }).source.explain(['*'], 'notify'),
    (err: unknown) => err instanceof PermissionSourceError && err.code === 'not_trusted');
  assert.throws(() => facade('denied-explainer', { granted: false }).source.explain(['*'], 'notify'), PluginPermissionError);
  assert.throws(() => facade('denied-explainer-all', { granted: false }).source.explainAll(['*'], ['notify']), PluginPermissionError);
});
