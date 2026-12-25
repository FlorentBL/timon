/**
 * An update's archive is the one the signed index names, byte for byte: its
 * size and SHA-256 are checked before it is read, it is fetched over https
 * only, and the package inside must be the plugin and version announced.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildTarGz } from '../tar-reader.js';
import { ArchiveError, fetchCatalogArchive, readArchivePackage } from './archive.js';

const BYTES = buildTarGz([
  { path: 'package/package.json', data: JSON.stringify({ name: '@acme/notes', version: '1.1.0', main: 'index.js', timon: { id: 'acme-notes', apiVersion: 29, kind: ['behavior'] } }) },
  { path: 'package/index.js', data: 'export function apply() {}\n' },
]);
const ENTRY = { url: 'https://cdn.example.com/acme-notes-1.1.0.tgz', size: BYTES.length, sha256: createHash('sha256').update(BYTES).digest('hex') };

function serve(body: Buffer, status = 200, headers: Record<string, string> = {}) {
  const requested: string[] = [];
  return {
    requested,
    fetch: async (url: string) => {
      requested.push(url);
      return new Response(status >= 300 && status < 400 ? null : new Uint8Array(body), { status, headers });
    },
  };
}

function rejectsWith(code: string) {
  return (error: unknown) => error instanceof ArchiveError && error.code === code;
}

test('the archive the index names is returned once its size and checksum match', async () => {
  const server = serve(BYTES);
  const bytes = await fetchCatalogArchive(ENTRY, { allowed: () => true, fetch: server.fetch });
  assert.deepEqual(bytes, BYTES);
  assert.deepEqual(server.requested, [ENTRY.url]);
  assert.deepEqual(readArchivePackage(bytes, { id: 'acme-notes', version: '1.1.0' }).pkg, '@acme/notes');
});

test('a wrong checksum or size is refused and the bytes thrown away', async () => {
  const altered = Buffer.from(BYTES);
  altered[altered.length - 1] = (altered[altered.length - 1] ?? 0) ^ 0xff;
  await assert.rejects(fetchCatalogArchive(ENTRY, { allowed: () => true, fetch: serve(altered).fetch }), rejectsWith('sha_mismatch'));
  await assert.rejects(fetchCatalogArchive(ENTRY, { allowed: () => true, fetch: serve(BYTES.subarray(1)).fetch }), rejectsWith('size_mismatch'));
  await assert.rejects(fetchCatalogArchive(ENTRY, { allowed: () => true, fetch: serve(Buffer.concat([BYTES, Buffer.from('x')])).fetch }), rejectsWith('too_large'));
});

test('offline nothing is requested; a plain-http address or a redirect off https is refused', async () => {
  const server = serve(BYTES);
  await assert.rejects(fetchCatalogArchive(ENTRY, { allowed: () => false, fetch: server.fetch }), rejectsWith('offline'));
  assert.deepEqual(server.requested, []);
  await assert.rejects(fetchCatalogArchive({ ...ENTRY, url: 'http://cdn.example.com/a.tgz' }, { allowed: () => true, fetch: server.fetch }), rejectsWith('redirect'));
  const redirect = serve(BYTES, 302, { location: 'http://evil.example.com/a.tgz' });
  await assert.rejects(fetchCatalogArchive(ENTRY, { allowed: () => true, fetch: redirect.fetch }), rejectsWith('redirect'));
  await assert.rejects(fetchCatalogArchive(ENTRY, { allowed: () => true, fetch: serve(BYTES, 500).fetch }), rejectsWith('http_status'));
});

test('an archive holding another plugin or another version is not the one announced', () => {
  assert.throws(() => readArchivePackage(BYTES, { id: 'acme-notes', version: '1.2.0' }), rejectsWith('wrong_package'));
  assert.throws(() => readArchivePackage(BYTES, { id: 'acme-other', version: '1.1.0' }), rejectsWith('wrong_package'));
  assert.throws(() => readArchivePackage(Buffer.from('not a tgz'), { id: 'acme-notes', version: '1.1.0' }), rejectsWith('not_a_package'));
});
