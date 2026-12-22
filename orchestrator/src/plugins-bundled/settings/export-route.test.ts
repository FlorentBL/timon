/**
 * `POST /api/admin/export`, the export a superadmin starts from Settings. What
 * it must keep: the archive restores the same data, the secrets stay out, the
 * file is the owner's alone, and a failed export leaves a previous archive of
 * the same name as it was. And what it must not do: hold the daemon's event
 * loop for the whole copy and compression.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import express from 'express';
import { removeHomeOnExit } from '../../../tests/helpers/test-home.js';

const HOME = mkdtempSync(join(tmpdir(), 'timon-export-route-'));
process.env.TIMON_HOME = HOME;
removeHomeOnExit(HOME);
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { dbApi } = await import('../../db.js');
const { config } = await import('../../config/load.js');
const { importTimon } = await import('../../export.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes } = await import('./routes.js');

const app = express();
app.use(createDaemonAuthMiddleware({ token: 'test-admin', required: false }));
app.use(express.json());
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

async function exportCall(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${base}/api/admin/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-admin' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

test('the archive restores the data, leaves the secrets out and is readable by its owner only', async () => {
  dbApi.setSetting('export.witness', 'Sable keeps the studio notes');
  writeFileSync(join(HOME, 'secrets.env'), 'SOME_KEY=never-exported\n');

  const { status, body } = await exportCall({ out: 'witness.tar.gz' });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.out, join(HOME, 'witness.tar.gz'));
  assert.equal(body.bytes, statSync(String(body.out)).size);
  const manifest = body.manifest as Record<string, unknown>;
  assert.equal(manifest.version, 1);
  assert.equal(manifest.withArchive, false);
  assert.equal(manifest.profile, config().profile);
  assert.equal(typeof body.rewritten, 'number');
  if (process.platform !== 'win32') assert.equal(statSync(String(body.out)).mode & 0o077, 0, 'group and others read nothing');

  const restored = mkdtempSync(join(tmpdir(), 'timon-export-route-restored-'));
  importTimon({ file: String(body.out), to: restored, force: true });
  assert.equal(existsSync(join(restored, 'secrets.env')), false);
  const Database = createRequire(import.meta.url)('better-sqlite3');
  const handle = new Database(join(restored, 'timon.db'), { readonly: true });
  try {
    const row = handle.prepare(`SELECT value FROM settings WHERE key = 'export.witness'`).get() as { value: string } | undefined;
    assert.equal(row?.value, 'Sable keeps the studio notes');
  } finally {
    handle.close();
  }
});

test('a failed export answers 500 and leaves the previous archive of that name untouched', async () => {
  const out = join(HOME, 'kept.tar.gz');
  const first = await exportCall({ out: 'kept.tar.gz' });
  assert.equal(first.status, 200);
  const before = readFileSync(out);

  const binaries = config().host.binaries;
  const pin = binaries.tar;
  binaries.tar = join(HOME, 'no-such-tar');
  try {
    const failed = await exportCall({ out: 'kept.tar.gz' });
    assert.equal(failed.status, 500, JSON.stringify(failed.body));
    assert.equal(failed.body.code, 'export_failed');
  } finally {
    binaries.tar = pin;
  }
  assert.deepEqual(readFileSync(out), before);
  assert.deepEqual(readdirSync(HOME).filter((name) => name.endsWith('.tmp')), [], 'no half-written file is left behind');
});

test('the export hands the event loop back while it copies and compresses', async () => {
  // A timer ticking all along: its longest gap is the longest time nothing else could run.
  let last = performance.now();
  let longestBlockMs = 0;
  const tick = (): void => {
    const now = performance.now();
    longestBlockMs = Math.max(longestBlockMs, now - last);
    last = now;
  };
  const timer = setInterval(tick, 2);
  const started = performance.now();
  const { status } = await exportCall({ out: 'responsive.tar.gz' });
  const elapsed = performance.now() - started;
  // One more tick, so a block that ended with the response is counted.
  await new Promise((r) => setTimeout(r, 10));
  clearInterval(timer);
  assert.equal(status, 200);
  // Run on the daemon's thread, the export is one block as long as the request.
  assert.ok(longestBlockMs < elapsed / 2, `longest block ${longestBlockMs.toFixed(0)} ms of a ${elapsed.toFixed(0)} ms export`);
});
