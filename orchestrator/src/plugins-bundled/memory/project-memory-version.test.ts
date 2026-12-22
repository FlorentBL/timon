/**
 * A project memory file carries a version: its read answers an `ETag`, and a
 * write that sends `If-Match` lands only on the version it names. Two windows
 * open on the same file then cannot erase each other's text silently: the
 * stale one gets a 409 and the file is left as it was. A write that sends no
 * version (an older client, the CLI, an agent) behaves exactly as before.
 * Access stays decided first: no version check answers a caller who may not
 * read or write.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import type { RequestAuth } from '../../users/identity.js';

await import('../../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { createProject } = await import('../../projects.js');
const { projectMemoryDir, projectMemoryFile } = await import('../../paths.js');
const { registerRoutes } = await import('./routes.js');

const writer = createTestAccount(dbApi, { email: 'memory-version-writer@test.local', name: 'Alex', passwordHash: 'unused' });
const reader = createTestAccount(dbApi, { email: 'memory-version-reader@test.local', name: 'Prune', passwordHash: 'unused' });
grantTestPermissions(dbApi, writer.id, ['agents:read', 'projects:manage']);
grantTestPermissions(dbApi, reader.id, ['agents:read']);

createProject('sable', { name: 'Sable', cwd: realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-memory-version-'))) });
mkdirSync(projectMemoryDir('sable'), { recursive: true });

const auths: Record<string, () => RequestAuth> = {
  writer: () => ({ kind: 'session', user: writer, isSuperadmin: false }),
  reader: () => ({ kind: 'session', user: reader, isSuperadmin: false }),
};

type Answer = { status: number; etag: string | null; json: Record<string, unknown>; text: string };
type Call = (method: string, path: string, who: string, opts?: { body?: string; ifMatch?: string }) => Promise<Answer>;

async function withServer(fn: (call: Call) => Promise<void>): Promise<void> {
  const app = express();
  app.use((req, _res, next) => { req.auth = auths[req.header('x-test-who') ?? '']?.(); next(); });
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(async (method, path, who, opts = {}) => {
      const headers: Record<string, string> = { 'content-type': 'text/plain; charset=utf-8' };
      if (who) headers['x-test-who'] = who;
      if (opts.ifMatch !== undefined) headers['if-match'] = opts.ifMatch;
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body: opts.body });
      const text = await res.text();
      let json: Record<string, unknown> = {};
      try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* a file read is plain text */ }
      return { status: res.status, etag: res.headers.get('etag'), json, text };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const URL_OF = (file: string) => `/api/projects/sable/memory/${file}`;
const onDisk = (file: string) => {
  const path = projectMemoryFile('sable', file);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
};

test('a read and a write each answer the version of the text they hold', async () => {
  await withServer(async (call) => {
    writeFileSync(projectMemoryFile('sable', 'instructions.md'), 'Sable: initial');
    const read = await call('GET', URL_OF('instructions.md'), 'writer');
    assert.equal(read.status, 200);
    assert.equal(read.text, 'Sable: initial');
    assert.match(read.etag ?? '', /^"[^"]+"$/, `a strong ETag: ${read.etag}`);
    assert.equal((await call('GET', URL_OF('instructions.md'), 'writer')).etag, read.etag, 'the same text, the same version');
    const wrote = await call('PUT', URL_OF('instructions.md'), 'writer', { body: 'Sable: Alex', ifMatch: read.etag! });
    assert.equal(wrote.status, 200);
    assert.notEqual(wrote.etag, read.etag);
    assert.equal(wrote.json.version, wrote.etag, 'the version is in the body too');
    assert.equal((await call('GET', URL_OF('instructions.md'), 'writer')).etag, wrote.etag);
  });
});

test('a write on a version that is no longer the file\'s is refused with 409, and the file is kept', async () => {
  await withServer(async (call) => {
    writeFileSync(projectMemoryFile('sable', 'instructions.md'), 'Sable: initial');
    const seen = (await call('GET', URL_OF('instructions.md'), 'writer')).etag!;
    const first = await call('PUT', URL_OF('instructions.md'), 'writer', { body: 'Sable: Alex', ifMatch: seen });
    assert.equal(first.status, 200);
    const stale = await call('PUT', URL_OF('instructions.md'), 'writer', { body: 'Sable: Mousse', ifMatch: seen });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, 'memory_file_conflict');
    assert.equal(stale.etag, first.etag, 'the refusal names the version now on disk');
    assert.equal(onDisk('instructions.md'), 'Sable: Alex');
    // Writing over the version the refusal named is accepted.
    const over = await call('PUT', URL_OF('instructions.md'), 'writer', { body: 'Sable: Mousse', ifMatch: stale.etag! });
    assert.equal(over.status, 200);
    assert.equal(onDisk('instructions.md'), 'Sable: Mousse');
  });
});

test('a file changed on disk by someone else (an agent, the CLI) makes the old version stale', async () => {
  await withServer(async (call) => {
    writeFileSync(projectMemoryFile('sable', 'decisions.md'), 'Sable: decisions');
    const seen = (await call('GET', URL_OF('decisions.md'), 'writer')).etag!;
    writeFileSync(projectMemoryFile('sable', 'decisions.md'), 'Sable: decisions + Indigo');
    const stale = await call('PUT', URL_OF('decisions.md'), 'writer', { body: 'Sable: decisions + Cannelle', ifMatch: seen });
    assert.equal(stale.status, 409);
    assert.equal(onDisk('decisions.md'), 'Sable: decisions + Indigo');
  });
});

test('a write that sends no version behaves as before: it lands whatever the file holds', async () => {
  await withServer(async (call) => {
    writeFileSync(projectMemoryFile('sable', 'instructions.md'), 'Sable: initial');
    const res = await call('PUT', URL_OF('instructions.md'), 'writer', { body: 'Sable: from the CLI' });
    assert.equal(res.status, 200);
    assert.equal(res.json.name, 'instructions.md');
    assert.equal(typeof res.json.size, 'number');
    assert.equal(typeof res.json.modified, 'number');
    assert.equal(onDisk('instructions.md'), 'Sable: from the CLI');
  });
});

test('a missing file has a version of its own: creating it over a read that found nothing', async () => {
  await withServer(async (call) => {
    const missing = await call('GET', URL_OF('notes-sable.md'), 'writer');
    assert.equal(missing.status, 404);
    assert.ok(missing.etag, 'even a missing file answers its version');
    const created = await call('PUT', URL_OF('notes-sable.md'), 'writer', { body: 'Sable: first note', ifMatch: missing.etag! });
    assert.equal(created.status, 200);
    // A second window that also read "nothing" no longer matches.
    const late = await call('PUT', URL_OF('notes-sable.md'), 'writer', { body: 'Sable: another note', ifMatch: missing.etag! });
    assert.equal(late.status, 409);
    assert.equal(onDisk('notes-sable.md'), 'Sable: first note');
  });
});

test('If-Match "*" and a list of versions follow HTTP', async () => {
  await withServer(async (call) => {
    writeFileSync(projectMemoryFile('sable', 'instructions.md'), 'Sable: initial');
    const seen = (await call('GET', URL_OF('instructions.md'), 'writer')).etag!;
    assert.equal((await call('PUT', URL_OF('instructions.md'), 'writer', { body: 'Sable: list', ifMatch: `"other", ${seen}` })).status, 200);
    assert.equal((await call('PUT', URL_OF('instructions.md'), 'writer', { body: 'Sable: any', ifMatch: '*' })).status, 200);
    assert.equal((await call('PUT', URL_OF('absent-sable.md'), 'writer', { body: 'Sable: any', ifMatch: '*' })).status, 409, '"*" needs an existing file');
    assert.equal(onDisk('absent-sable.md'), null);
  });
});

// The anonymous caller never reaches these routes: the daemon's
// authentication answers 401 before them (route-auth tests).
test('access is decided before any version: no 409 and no version for a caller who may not write', async () => {
  await withServer(async (call) => {
    writeFileSync(projectMemoryFile('sable', 'instructions.md'), 'Sable: initial');
    const readOnly = await call('PUT', URL_OF('instructions.md'), 'reader', { body: 'Sable: planted', ifMatch: '"stale"' });
    assert.equal(readOnly.status, 403);
    // Express tags any body with a weak ETag of its own; a file version is strong.
    assert.ok(readOnly.etag === null || readOnly.etag.startsWith('W/'), `a refused writer learns no version: ${readOnly.etag}`);
    const fresh = (await call('GET', URL_OF('instructions.md'), 'reader')).etag!;
    assert.equal((await call('PUT', URL_OF('instructions.md'), 'reader', { body: 'Sable: planted', ifMatch: fresh })).status, 403, 'a matching version opens nothing');
    assert.equal(onDisk('instructions.md'), 'Sable: initial');
  });
});
