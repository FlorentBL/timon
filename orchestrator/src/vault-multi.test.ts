/**
 * Several vaults: the migration of the single-path setting, the path check,
 * the exclusions, the per-vault root and the refusal of an anonymous write.
 */
import './test-home.js';
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const { setSetting } = await import('./settings.js');
const root = await import('./vault-root.js');
const { getVaultGraph, getVaultNote, closeVaultGraphWatchers } = await import('./vault-graph.js');
const { getVaultDisc, closeVaultDiscWatchers } = await import('./vault-disc.js');
const { registerRoutes } = await import('./plugins-bundled/vault/routes.js');

function makeVault(name: string, files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `timon-vault-${name}-`)));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  }
  return dir;
}

// The recursive watchers opened on the temporary vaults must not outlive the
// file: on Linux they keep the process alive and the run times out.
after(() => {
  closeVaultGraphWatchers();
  closeVaultDiscWatchers();
});

beforeEach(() => {
  setSetting('TIMON_BRAIN_VAULT', null);
  setSetting('TIMON_BRAIN_VAULTS', null);
});

test('an existing TIMON_BRAIN_VAULT becomes the first vault', () => {
  const legacy = makeVault('legacy', { 'a.md': '# a' });
  setSetting('TIMON_BRAIN_VAULT', legacy);
  const added = makeVault('second', { 'b.md': '# b' });
  const out = root.addVault({ name: 'Work', path: added });
  assert.ok(out.ok);
  const vaults = root.configuredVaults();
  assert.equal(vaults.length, 2);
  assert.equal(vaults[0]!.id, root.LEGACY_VAULT_ID);
  assert.equal(vaults[0]!.root, legacy);
  assert.equal(vaults[1]!.name, 'Work');
  assert.equal(root.configuredVaultRoot(), legacy);
});

test('editing the legacy vault exclusions keeps it the first vault', () => {
  const legacy = makeVault('legacy-ex', { 'a.md': '# a' });
  setSetting('TIMON_BRAIN_VAULT', legacy);
  assert.ok(root.addVault({ name: 'B', path: makeVault('b-ex', { 'b.md': '# b' }) }).ok);
  assert.ok(root.setVaultExcludes(root.LEGACY_VAULT_ID, ['x']).ok);
  const declared = root.declaredVaults();
  assert.equal(declared.length, 2);
  assert.equal(declared[0]!.id, root.LEGACY_VAULT_ID);
  assert.deepEqual(declared[0]!.exclude, ['x']);
  assert.equal(root.configuredVaultRoot(), legacy);
});

test('a single-path configuration keeps working unchanged', () => {
  const legacy = makeVault('solo', { 'a.md': '[[b]]', 'b.md': '# b' });
  setSetting('TIMON_BRAIN_VAULT', legacy);
  assert.equal(root.configuredVaults().length, 1);
  const g = getVaultGraph();
  assert.equal(g.stats.noteCount, 2);
  assert.equal(g.stats.linkCount, 1);
});

test('an empty configuration detects nothing', () => {
  assert.equal(root.configuredVaults().length, 0);
  assert.equal(getVaultGraph().stats.noteCount, 0);
});

test('checkVaultPath refuses missing, relative and non-folder paths', () => {
  const dir = makeVault('chk', { 'file.md': 'x' });
  assert.ok(root.checkVaultPath(dir).ok);
  assert.equal(root.checkVaultPath(join(dir, 'nope')).ok, false);
  assert.equal(root.checkVaultPath('relative/path').ok, false);
  assert.equal(root.checkVaultPath('').ok, false);
  assert.equal(root.checkVaultPath(join(dir, 'file.md')).ok, false);
  const refused = root.addVault({ path: join(dir, 'nope') });
  assert.equal(refused.ok, false);
});

test('the same folder cannot be added twice', () => {
  const dir = makeVault('dup', { 'a.md': 'x' });
  assert.ok(root.addVault({ path: dir }).ok);
  assert.equal(root.addVault({ path: dir }).ok, false);
});

test('several vaults: each has its own notes, "all" combines them', () => {
  const one = makeVault('one', { 'n.md': '# one', 'x/deep.md': '# deep' });
  const two = makeVault('two', { 'm.md': '# two' });
  const a = root.addVault({ name: 'Personal', path: one });
  const b = root.addVault({ name: 'Work', path: two });
  assert.ok(a.ok && b.ok);
  const idA = a.ok ? a.vault.id : '';
  const idB = b.ok ? b.vault.id : '';
  assert.equal(getVaultGraph(idA).stats.noteCount, 2);
  assert.equal(getVaultGraph(idB).stats.noteCount, 1);
  const all = getVaultGraph('all');
  assert.equal(all.stats.noteCount, 3);
  assert.ok(all.nodes.every((n) => n.id.startsWith(`${n.vault}::`)));
  assert.equal(getVaultNote(`${idB}::m`)?.title, 'm');
  // The note of another vault is never reachable through this vault's root.
  assert.equal(getVaultNote('m', idA), null);
  const disc = getVaultDisc('all');
  assert.equal(disc.nodes.length, 3);
  assert.deepEqual([...new Set(disc.nodes.map((n) => n.folder))].sort(), ['Personal', 'Work']);
});

test('default exclusions leave out .git, node_modules, .venv and .obsidian', () => {
  const dir = makeVault('excl', {
    'keep.md': '# keep',
    'node_modules/pkg/README.md': '# pkg',
    '.venv/lib/doc.md': '# venv',
    '.git/x.md': '# git',
    '.obsidian/n.md': '# obs',
    'sub/node_modules/y.md': '# y',
  });
  const out = root.addVault({ path: dir });
  assert.ok(out.ok);
  const id = out.ok ? out.vault.id : '';
  assert.deepEqual(getVaultGraph(id).nodes.map((n) => n.id), ['keep']);
  assert.equal(getVaultNote('node_modules/pkg/README', id), null);
});

test('custom exclusions: a folder name at any depth and a path from the root', () => {
  const dir = makeVault('custom', {
    'a.md': '# a', 'archive/old.md': '# old', 'work/archive/x.md': '# x', 'work/keep.md': '# k', 'drafts/d.md': '# d',
  });
  const out = root.addVault({ path: dir, exclude: ['archive', 'drafts/'] });
  assert.ok(out.ok);
  const id = out.ok ? out.vault.id : '';
  assert.deepEqual(getVaultGraph(id).nodes.map((n) => n.id).sort(), ['a', 'work/keep']);
  assert.ok(root.setVaultExcludes(id, ['work/archive']).ok);
  const ids = getVaultGraph(id).nodes.map((n) => n.id).sort();
  assert.ok(ids.includes('archive/old') && !ids.includes('work/archive/x'));
  assert.equal(root.isExcluded('work/archive/x.md', ['work/archive']), true);
  assert.equal(root.isExcluded('archive.md', ['archive']), false);
});

test('a symbolic link out of the vault is not read, in the graph or as a note', () => {
  const secret = makeVault('secret', { 'private.md': '# secret' });
  const dir = makeVault('linked', { 'ok.md': '# ok' });
  symlinkSync(join(secret, 'private.md'), join(dir, 'escape.md'));
  symlinkSync(secret, join(dir, 'folder'));
  const out = root.addVault({ path: dir });
  assert.ok(out.ok);
  const id = out.ok ? out.vault.id : '';
  assert.deepEqual(getVaultGraph(id).nodes.map((n) => n.id), ['ok']);
  assert.equal(getVaultNote('escape', id), null);
  assert.equal(getVaultNote('folder/private', id), null);
  assert.equal(getVaultNote('../../etc/passwd', id), null);
});

test('removing a vault, including the legacy one', () => {
  const legacy = makeVault('rm-legacy', { 'a.md': '# a' });
  setSetting('TIMON_BRAIN_VAULT', legacy);
  const extra = makeVault('rm-extra', { 'b.md': '# b' });
  const out = root.addVault({ path: extra });
  assert.ok(out.ok);
  assert.ok(root.removeVault(out.ok ? out.vault.id : '').ok);
  assert.equal(root.configuredVaults().length, 1);
  assert.ok(root.removeVault(root.LEGACY_VAULT_ID).ok);
  assert.equal(root.configuredVaults().length, 0);
  assert.equal(root.removeVault('ghost').ok, false);
});

test('a write route refuses an anonymous caller and a read route stays open', async () => {
  const dir = makeVault('route', { 'a.md': '# a' });
  const app = express();
  app.use(express.json());
  registerRoutes(app);
  const server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const post = await fetch(`${base}/api/vault/vaults`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: dir }),
    });
    assert.equal(post.status, 401);
    assert.equal((await fetch(`${base}/api/vault/vaults/default`, { method: 'DELETE' })).status, 401);
    assert.equal((await fetch(`${base}/api/vault/vaults/default/exclude`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"exclude":[]}',
    })).status, 401);
    assert.equal(root.configuredVaults().length, 0);
    assert.equal((await fetch(`${base}/api/vault/vaults`)).status, 200);
  } finally {
    // fetch keeps its sockets alive: without this the process never exits.
    server.closeAllConnections();
    server.close();
  }
});
