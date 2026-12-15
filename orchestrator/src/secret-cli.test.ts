/**
 * `timon secret` — the CLI half of the vault (SECRETS-VAULT.md §9.3).
 *
 * The assertion that matters is the refusal: a value passed as an argument is
 * readable by any local process through /proc/<pid>/cmdline, so `set` must exit
 * non-zero rather than accept it "just this once". The rest of the suite checks
 * that the same value goes through on stdin, and that nothing the CLI prints
 * ever carries a stored value back.
 *
 * HTTP witness on 127.0.0.1:0, never the production :3000. Each case sets its
 * own TIMON_HOME. A child is only killed when it has a pid, never `0`.
 */
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-secret-cli-'));

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));
const VALUE = 'value-that-must-only-travel-on-stdin';

type Seen = { method: string; url: string; body: string };

function runTimon(args: string[], env: NodeJS.ProcessEnv, stdin?: string): Promise<{
  code: number | null; stdout: string; stderr: string;
}> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TIMON, ...args], {
      env,
      stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => { stdout += String(c); });
    child.stderr.on('data', (c: Buffer) => { stderr += String(c); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    if (stdin !== undefined) child.stdin!.end(stdin);
  });
}

function startMock(): Promise<{ url: string; seen: Seen[]; close: () => Promise<void> }> {
  const seen: Seen[] = [];
  const secrets = [
    { id: 'id-global', name: 'GITHUB_TOKEN', mode: 'inject', configured: true, note: null, broker_spec: null,
      grants: [{ scope_kind: 'everyone', scope_ref: null }], created_at: 1, updated_at: 1 },
    { id: 'id-broker', name: 'BROKERED_KEY', mode: 'broker', configured: true, note: null, broker_spec: '{}',
      grants: [{ scope_kind: 'everyone', scope_ref: null }], created_at: 1, updated_at: 1 },
    { id: 'id-daemon', name: 'VAPID_PRIVATE_KEY', mode: 'inject', configured: true, note: null, broker_spec: null,
      grants: [], created_at: 1, updated_at: 1 },
  ];
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => { body += String(c); });
      req.on('end', () => {
        const url = req.url ?? '';
        seen.push({ method: req.method ?? '', url, body });
        if (url === '/api/secrets/exec') {
          const names = (JSON.parse(body || '{}') as { names?: string[] }).names ?? [];
          if (names.includes('BROKER_ONLY')) {
            res.writeHead(403, { 'content-type': 'application/json' });
            return void res.end(JSON.stringify({
              error: 'BROKER_ONLY is a brokered secret', code: 'secret_broker_only',
              denied: [{ name: 'BROKER_ONLY', code: 'secret_broker_only', message: 'BROKER_ONLY is a brokered secret: use timon_http_call.' }],
            }));
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          return void res.end(JSON.stringify({ env: Object.fromEntries(names.map((n) => [n, `value-of-${n}`])) }));
        }
        if (url.includes('/conditions') && url.includes('id-broker') && req.method === 'POST') {
          res.writeHead(400, { 'content-type': 'application/json' });
          return void res.end(JSON.stringify({
            error: 'A secret used through the broker cannot be reserved to a backend: nothing could use it. Remove the backend condition, or switch the secret to inject.',
            code: 'secret_broker_backend_condition',
          }));
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        if (url.startsWith('/api/secrets?') || url === '/api/secrets') {
          if (req.method === 'GET') return void res.end(JSON.stringify({ secrets }));
          return void res.end(JSON.stringify({ ...secrets[0], name: JSON.parse(body || '{}').name }));
        }
        if (url.startsWith('/api/secrets/effective')) {
          return void res.end(JSON.stringify({
            effective: [{ name: 'GITHUB_TOKEN', secret_id: 'id-global', usage: 'inject', via: 'everyone', shadowed: [], configured: true, expired: false, expires_at: null, last_used_at: null }],
            not_received: [{ name: 'RESERVED_KEY', secret_id: 'id-r', usage: 'inject', reason: 'backend_condition', backends: ['claude'], configured: true, expires_at: null }],
          }));
        }
        if (url.includes('/conditions')) {
          return void res.end(JSON.stringify({ name: 'GITHUB_TOKEN', mode: 'inject', grants: [{ scope_kind: 'everyone', scope_ref: null }], conditions: [{ kind: 'backend', ref: 'claude' }], expired: false }));
        }
        if (url.includes('/grants')) {
          return void res.end(JSON.stringify({ name: 'GITHUB_TOKEN', grants: [{ scope_kind: 'agent', scope_ref: 'a.coder' }] }));
        }
        if (url.endsWith('/rekey')) return void res.end(JSON.stringify({ ok: true, rotated: 2 }));
        if (url.endsWith('/import-env')) {
          return void res.end(JSON.stringify({ ok: true, imported: ['TELEGRAM_BOT_TOKEN'], skipped: [], deletedSource: false }));
        }
        res.end(JSON.stringify({ ok: true, ...secrets[0] }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') return void reject(new Error('unexpected listen address'));
      assert.notEqual(addr.port, 3000, 'the witness must not take the production port');
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        seen,
        close: () => new Promise<void>((ok, ko) => server.close((e) => e ? ko(e) : ok())),
      });
    });
  });
}

function env(url: string): NodeJS.ProcessEnv {
  return { ...process.env, TIMON_API: url, TIMON_HOME: mkdtempSync(join(tmpdir(), 'timon-secret-home-')) };
}

test('set refuses a value passed as an argument, and says why', async () => {
  const mock = await startMock();
  try {
    const r = await runTimon(['secret', 'set', 'GITHUB_TOKEN', VALUE, '--scope', 'global'], env(mock.url), '');
    assert.notEqual(r.code, 0, 'a value on the command line was accepted');
    assert.match(r.stderr, /never passed as an argument/);
    assert.match(r.stderr, /cmdline/, 'the refusal must explain the reason, not just refuse');
    assert.equal(mock.seen.some((s) => s.body.includes(VALUE)), false, 'the value reached the daemon anyway');
  } finally { await mock.close(); }
});

test('set refuses to read a pipe it was not told about', async () => {
  const mock = await startMock();
  try {
    // The value IS on stdin, and stdin is not a TTY — the shape a cron job or a
    // here-doc takes. Without the explicit flag it must still be refused: the
    // command must never pick a value up by accident.
    const r = await runTimon(['secret', 'set', 'NO_FLAG', '--scope', 'global'], env(mock.url), VALUE);
    assert.notEqual(r.code, 0, 'the value was read without --stdin');
    assert.match(r.stderr, /--stdin/);
    assert.equal(mock.seen.some((s) => s.body.includes(VALUE)), false, 'the value reached the daemon anyway');
  } finally { await mock.close(); }
});

test('set accepts the value on stdin and creates the secret', async () => {
  const mock = await startMock();
  try {
    const r = await runTimon(['secret', 'set', 'NEW_TOKEN', '--scope', 'project:initech', '--stdin'], env(mock.url), `${VALUE}\n`);
    assert.equal(r.code, 0, r.stderr);
    const post = mock.seen.find((s) => s.method === 'POST' && s.url === '/api/secrets');
    assert.ok(post, 'no creation was sent');
    const sent = JSON.parse(post.body) as { name: string; value: string; grants: string[] };
    assert.equal(sent.name, 'NEW_TOKEN');
    // The trailing newline the shell adds is stripped; the value itself is not touched.
    assert.equal(sent.value, VALUE);
    assert.deepEqual(sent.grants, ['project:initech']);
  } finally { await mock.close(); }
});

test('set without --scope creates a daemon-only secret', async () => {
  const mock = await startMock();
  try {
    const r = await runTimon(['secret', 'set', 'DAEMON_ONLY', '--stdin'], env(mock.url), VALUE);
    assert.equal(r.code, 0, r.stderr);
    const post = mock.seen.find((s) => s.method === 'POST' && s.url === '/api/secrets')!;
    assert.deepEqual((JSON.parse(post.body) as { grants: string[] }).grants, []);
  } finally { await mock.close(); }
});

test('list prints scopes and never a value', async () => {
  const mock = await startMock();
  try {
    const r = await runTimon(['secret', 'list'], env(mock.url));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /GITHUB_TOKEN\s+inject\s+set\s+everyone/);
    assert.match(r.stdout, /VAPID_PRIVATE_KEY.*daemon only/);
    assert.ok(!r.stdout.includes(VALUE));
  } finally { await mock.close(); }
});

test('grant and revoke act on the named secret', async () => {
  const mock = await startMock();
  try {
    const granted = await runTimon(['secret', 'grant', 'GITHUB_TOKEN', '--scope', 'agent:a.coder'], env(mock.url));
    assert.equal(granted.code, 0, granted.stderr);
    assert.ok(mock.seen.some((s) => s.method === 'POST' && s.url === '/api/secrets/id-global/grants'));

    const revoked = await runTimon(['secret', 'revoke', 'GITHUB_TOKEN', '--scope', 'agent:a.coder'], env(mock.url));
    assert.equal(revoked.code, 0, revoked.stderr);
    assert.ok(mock.seen.some((s) => s.method === 'DELETE' && s.url.startsWith('/api/secrets/id-global/grants?scope=')));
  } finally { await mock.close(); }
});

test('import-env says the file is kept unless --delete-source', async () => {
  const mock = await startMock();
  try {
    const r = await runTimon(['secret', 'import-env'], env(mock.url));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /NO grant \(daemon only\)/);
    assert.match(r.stdout, /secrets\.env kept/);
    const post = mock.seen.find((s) => s.url === '/api/secrets/import-env')!;
    assert.equal((JSON.parse(post.body) as { deleteSource: boolean }).deleteSource, false);
  } finally { await mock.close(); }
});

test('rekey reports the rotation', async () => {
  const mock = await startMock();
  try {
    const r = await runTimon(['secret', 'rekey'], env(mock.url));
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /rekeyed 2 secret\(s\)/);
  } finally { await mock.close(); }
});

test('the new syntax: everyone, plugin:, --only-backend and --expires reach the daemon as conditions', async () => {
  const mock = await startMock();
  try {
    const set = await runTimon(
      ['secret', 'set', 'NEW_TOKEN', '--scope', 'everyone', '--only-backend', 'claude', '--expires', '2031-01-31T00:00:00Z', '--stdin'],
      env(mock.url), `${VALUE}\n`,
    );
    assert.equal(set.code, 0, set.stderr);
    const post = mock.seen.find((s) => s.method === 'POST' && s.url === '/api/secrets')!;
    const sent = JSON.parse(post.body) as { grants: string[]; conditions: { kind: string; ref: string }[] };
    assert.deepEqual(sent.grants, ['everyone']);
    assert.deepEqual(sent.conditions, [
      { kind: 'backend', ref: 'claude' },
      { kind: 'expires_at', ref: String(Date.parse('2031-01-31T00:00:00Z')) },
    ]);

    // The old spelling still matches the row that holds `everyone`: it is replaced, not duplicated.
    const again = await runTimon(['secret', 'set', 'GITHUB_TOKEN', '--scope', 'global', '--stdin'], env(mock.url), VALUE);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /replaced GITHUB_TOKEN/);

    const bad = await runTimon(['secret', 'set', 'BAD_DATE', '--expires', 'next week', '--stdin'], env(mock.url), VALUE);
    assert.equal(bad.code, 64);
    assert.match(bad.stderr, /ISO date/);

    const cond = await runTimon(['secret', 'grant', 'GITHUB_TOKEN', '--only-backend', 'claude'], env(mock.url));
    assert.equal(cond.code, 0, cond.stderr);
    const addCondition = mock.seen.find((s) => s.method === 'POST' && s.url === '/api/secrets/id-global/conditions')!;
    assert.deepEqual(JSON.parse(addCondition.body), { kind: 'backend', ref: 'claude' });
    assert.match(cond.stdout, /only on claude/);

    const lift = await runTimon(['secret', 'revoke', 'GITHUB_TOKEN', '--expires'], env(mock.url));
    assert.equal(lift.code, 0, lift.stderr);
    assert.ok(mock.seen.some((s) => s.method === 'DELETE' && s.url === '/api/secrets/id-global/conditions?kind=expires_at'));
  } finally { await mock.close(); }
});

test('effective asks the route for the target and prints names and reasons, nothing else', async () => {
  const mock = await startMock();
  try {
    const r = await runTimon(['secret', 'effective', '--agent', 'acme.coder', '--project', 'acme', '--backend', 'codex'], env(mock.url));
    assert.equal(r.code, 0, r.stderr);
    const get = mock.seen.find((s) => s.url.startsWith('/api/secrets/effective'))!;
    assert.equal(get.method, 'GET');
    assert.equal(get.url, '/api/secrets/effective?agent=acme.coder&project=acme&backend=codex');
    assert.match(r.stdout, /GITHUB_TOKEN\s+variable · via everyone/);
    assert.match(r.stdout, /RESERVED_KEY\s+only on another backend \(claude\)/);
    const json = await runTimon(['secret', 'effective', '--plugin', 'acme', '--json'], env(mock.url));
    assert.equal(json.code, 0, json.stderr);
    assert.equal((JSON.parse(json.stdout) as { effective: unknown[] }).effective.length, 1);
    assert.ok(mock.seen.some((s) => s.url === '/api/secrets/effective?plugin=acme'));
  } finally { await mock.close(); }
});

test('exec puts the daemon\'s values in the command\'s environment, and returns its exit code', async () => {
  const mock = await startMock();
  try {
    const script = "process.stdout.write(`${process.env.API_KEY}|${process.env.DB_PASSWORD}`); process.exit(7)";
    const r = await runTimon(['secret', 'exec', 'API_KEY', 'DB_PASSWORD', '--', process.execPath, '-e', script], { ...env(mock.url), TIMON_MISSION_ID: 'm1' });
    assert.equal(r.code, 7, r.stderr);
    assert.equal(r.stdout, 'value-of-API_KEY|value-of-DB_PASSWORD');
    const post = mock.seen.find((s) => s.url === '/api/secrets/exec')!;
    assert.equal(post.method, 'POST');
    assert.deepEqual(JSON.parse(post.body), { names: ['API_KEY', 'DB_PASSWORD'] });
    // Names only travel to the daemon; the values never leave the child's environment.
    assert.equal(mock.seen.some((s) => s.url.includes('value-of') || s.body.includes('value-of')), false);
  } finally { await mock.close(); }
});

test('exec runs nothing when the daemon refuses, and prints the action to take', async () => {
  const mock = await startMock();
  try {
    const r = await runTimon(['secret', 'exec', 'BROKER_ONLY', '--', process.execPath, '-e', "process.stdout.write('ran')"], { ...env(mock.url), TIMON_MISSION_ID: 'm1' });
    assert.notEqual(r.code, 0);
    assert.equal(r.stdout, '', 'the command ran although a secret was refused');
    assert.match(r.stderr, /BROKER_ONLY: BROKER_ONLY is a brokered secret.*timon_http_call.*\[secret_broker_only\]/);
  } finally { await mock.close(); }
});

test('exec needs names, a command and a mission', async () => {
  const mock = await startMock();
  try {
    const noCommand = await runTimon(['secret', 'exec', 'API_KEY'], { ...env(mock.url), TIMON_MISSION_ID: 'm1' });
    assert.equal(noCommand.code, 64);
    assert.match(noCommand.stderr, /usage: timon secret exec/);
    const noMission = await runTimon(['secret', 'exec', 'API_KEY', '--', 'true'], { ...env(mock.url), TIMON_MISSION_ID: '' });
    assert.equal(noMission.code, 64);
    assert.match(noMission.stderr, /inside a mission/);
    assert.equal(mock.seen.some((s) => s.url === '/api/secrets/exec'), false);
  } finally { await mock.close(); }
});

test('--expires: a date alone is the end of that day in local time, a date-time keeps its instant', async () => {
  const mock = await startMock();
  try {
    const sentRef = async (flag: string, tz: string): Promise<string | undefined> => {
      mock.seen.length = 0;
      const r = await runTimon(
        ['secret', 'set', 'DATED_TOKEN', '--scope', 'everyone', '--expires', flag, '--stdin'],
        { ...env(mock.url), TZ: tz }, VALUE,
      );
      assert.equal(r.code, 0, r.stderr);
      const post = mock.seen.find((s) => s.method === 'POST' && s.url === '/api/secrets')!;
      return (JSON.parse(post.body) as { conditions: { kind: string; ref: string }[] }).conditions.find((c) => c.kind === 'expires_at')?.ref;
    };
    // Paris is UTC+1 in winter: 23:59:59.999 local is 22:59:59.999Z.
    assert.equal(await sentRef('2026-12-31', 'Europe/Paris'), String(Date.parse('2026-12-31T22:59:59.999Z')));
    // New York is UTC-5: the same date is five hours later in UTC.
    assert.equal(await sentRef('2026-12-31', 'America/New_York'), String(Date.parse('2027-01-01T04:59:59.999Z')));
    assert.equal(await sentRef('2026-12-31T12:00:00Z', 'Europe/Paris'), String(Date.parse('2026-12-31T12:00:00Z')));

    const nope = await runTimon(['secret', 'set', 'DATED_TOKEN', '--expires', '2027-02-31', '--stdin'], env(mock.url), VALUE);
    assert.equal(nope.code, 64, 'a day that does not exist is refused, not rolled over');
  } finally { await mock.close(); }
});

test('the help says what a date alone means', async () => {
  const r = await runTimon(['help'], env('http://127.0.0.1:1'));
  assert.match(r.stdout + r.stderr, /end of that day/);
});

test('grant --only-backend on a brokered secret shows the daemon refusal and exits non-zero', async () => {
  const mock = await startMock();
  try {
    const r = await runTimon(['secret', 'grant', 'BROKERED_KEY', '--only-backend', 'codex'], env(mock.url));
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /cannot be reserved to a backend/);
    assert.match(r.stderr, /switch the secret to inject/);
  } finally { await mock.close(); }
});
