/**
 * `exportInChild`, the Settings export run in a child process: what it must
 * keep when the worker misbehaves. A worker that hangs is given up and the
 * queue moves on; a worker that dies, times out or never starts leaves no
 * temporary archive (a copy of the whole database) behind; an earlier archive
 * of the same name stays byte for byte. And when all goes well, the archive
 * holds what the in-process export holds.
 *
 * The misbehaving workers are small scripts in a temporary folder, passed
 * through the test seam: the real worker file is never touched.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { removeHomeOnExit } from '../tests/helpers/test-home.js';

const HOME = mkdtempSync(join(tmpdir(), 'timon-export-child-'));
process.env.TIMON_HOME = HOME;
removeHomeOnExit(HOME);
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { exportInChild, exportTimon, EXPORT_WORKER_TIMEOUT_MS } = await import('./export.js');

const WORKERS = mkdtempSync(join(tmpdir(), 'timon-export-child-workers-'));
test.after(() => { rmSync(WORKERS, { recursive: true, force: true }); });

/** A worker script of its own: it receives the same request as the real one. */
function worker(name: string, body: string): URL {
  const file = join(WORKERS, name);
  writeFileSync(file, `import { writeFileSync } from 'node:fs';\nprocess.once('message', (request) => {\n${body}\n});\n`);
  return pathToFileURL(file);
}

const tmpLeft = (): string[] => readdirSync(HOME).filter((n) => n.endsWith('.tmp'));
const listArchive = (f: string): string[] =>
  execFileSync('tar', ['-tzf', f], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean).map((l) => l.replace(/^\.\//, '')).sort();

mkdirSync(join(HOME, 'agents', 'Sable'), { recursive: true });
writeFileSync(join(HOME, 'agents', 'Sable', 'SOUL.md'), 'Sable keeps notes\n');
writeFileSync(join(HOME, 'secrets.env'), 'SOME_KEY=never-exported\n');
writeFileSync(join(HOME, 'remote.key'), 'never-exported\n');

test('the worker gets a generous time limit by default', () => {
  assert.equal(EXPORT_WORKER_TIMEOUT_MS, 30 * 60_000);
});

test('the archive from the child lists the same entries as the in-process export, secrets left out', async () => {
  const a = join(HOME, 'inproc.tar.gz');
  exportTimon({ out: a, profile: 'x' });
  const b = join(HOME, 'child.tar.gz');
  await exportInChild({ out: b, withArchive: false, profile: 'x' });
  assert.deepEqual(listArchive(b), listArchive(a));
  assert.ok(!listArchive(b).some((n) => /secrets\.env|remote\.key/.test(n)), 'no secret in the archive');
});

test('two exports at once on the same name both finish, one after the other, and leave no temporary file', async () => {
  const out = join(HOME, 'twice.tar.gz');
  const [x, y, z] = await Promise.all([
    exportInChild({ out, withArchive: false, profile: 'x' }),
    exportInChild({ out, withArchive: false, profile: 'x' }),
    exportInChild({ out: join(HOME, 'other.tar.gz'), withArchive: false, profile: 'x' }),
  ]);
  assert.equal(x.out, out);
  assert.equal(y.out, out);
  assert.ok(z.bytes > 0);
  assert.deepEqual(tmpLeft(), []);
});

test('a worker that hangs is stopped at the time limit, its temporary file removed, and the next export runs', async () => {
  const out = join(HOME, 'hang.tar.gz');
  await exportInChild({ out, withArchive: false, profile: 'x' });
  const before = readFileSync(out);
  const hanging = worker('hang.mjs', `writeFileSync(request.partial, 'half an archive');\nsetInterval(() => {}, 1000);`);

  const started = Date.now();
  await assert.rejects(
    exportInChild({ out, withArchive: false, profile: 'x' }, { timeoutMs: 1500, worker: hanging }),
    /Export worker gave no answer within 2 s and was stopped/,
  );
  assert.ok(Date.now() - started < 15_000, 'given up near the limit');
  assert.deepEqual(tmpLeft(), [], 'the temporary archive is removed');
  assert.deepEqual(readFileSync(out), before, 'the earlier archive is untouched');

  // The queue moved on: the next export is not stuck behind the hung one.
  const next = await exportInChild({ out, withArchive: false, profile: 'x' });
  assert.equal(next.out, out);
});

test('a worker killed in the middle of writing leaves no temporary file and the earlier archive as it was', async () => {
  const out = join(HOME, 'crash.tar.gz');
  await exportInChild({ out, withArchive: false, profile: 'x' });
  const before = readFileSync(out);
  const crashing = worker('crash.mjs', `writeFileSync(request.partial, 'half an archive');\nprocess.kill(process.pid, 'SIGKILL');`);

  await assert.rejects(
    exportInChild({ out, withArchive: false, profile: 'x' }, { worker: crashing }),
    /Export worker exited without proof/,
  );
  assert.deepEqual(tmpLeft(), [], 'no copy of the database is left in the Timon home');
  assert.deepEqual(readFileSync(out), before);
});

test('a worker that cannot start fails the export with a clear error and writes nothing', async () => {
  const out = join(HOME, 'nostart.tar.gz');
  await assert.rejects(
    exportInChild({ out, withArchive: false, profile: 'x' }, { worker: pathToFileURL(join(WORKERS, 'missing.mjs')) }),
    /Export worker exited without proof/,
  );
  assert.equal(existsSync(out), false);
  assert.deepEqual(tmpLeft(), []);
});

test('an archive held open by another program (Windows): the old one stays, the new one is cleaned', { skip: process.platform !== 'win32' }, async () => {
  const out = join(HOME, 'held.tar.gz');
  await exportInChild({ out, withArchive: false, profile: 'x' });
  const before = readFileSync(out);
  // Shared for reading but not for deletion: what a viewer or an antivirus scan holds.
  const holder = spawn('powershell', ['-NoProfile', '-Command', // portability: this case only exists on Windows
    `$f=[System.IO.File]::Open('${out}','Open','Read','Read'); 'held'; Start-Sleep 40; $f.Close()`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => holder.stdout.once('data', r));
  try {
    await assert.rejects(exportInChild({ out, withArchive: false, profile: 'x' }), /EPERM|EBUSY|EACCES/);
    assert.deepEqual(readFileSync(out), before, 'the earlier archive is intact');
    assert.deepEqual(tmpLeft(), [], 'no temporary file is left');
  } finally {
    holder.kill();
  }
});

test('a name close to the Windows path limit still exports (the temporary name is 41 characters longer)', { skip: process.platform !== 'win32' }, async () => {
  const stem = join(HOME, 'q');
  const out = `${stem}${'a'.repeat(235 - stem.length - '.tar.gz'.length)}.tar.gz`;
  assert.ok(out.length === 235 && out.length + 41 > 260, `out length ${out.length}`);
  const res = await exportInChild({ out, withArchive: false, profile: 'x' });
  assert.equal(res.out, out);
});
