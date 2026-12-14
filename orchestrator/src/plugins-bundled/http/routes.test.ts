/**
 * `GET /api/health` is a CONTRACT, not a formality (step 5.6.4).
 *
 * The desktop shell uses it to decide whether Timon is running before it opens
 * a window. On a machine where another daemon holds the port — the v1 on
 * :3000, with a health route of its own — an answer that does not name itself
 * made the shell open a window on an app port nobody served: a blank page and
 * no message. The daemon must say who it is.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HOME = mkdtempSync(join(tmpdir(), 'timon-routes-test-'));
process.env.TIMON_HOME = HOME;

const express = (await import('express')).default;
const { registerRoutes } = await import('./routes.js');
const { instanceId } = await import('../../host/packaged-service.js');
const { BRAND } = await import('../../brand.js');
const { installPlanFor } = await import('../../host/machine.js');
const { machineFromEnvironment } = await import('../../onboarding.js');

test('/api/health names the service that answers', async () => {
  const app = express();
  registerRoutes(app as never);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no address');
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, service: BRAND.id, instance: instanceId(HOME), packaged: false });
    const desktopModule = new URL('../../../../desktop/src/health.ts', import.meta.url).href;
    const desktop = await import(desktopModule);
    const health = await desktop.probeHealth(`http://127.0.0.1:${addr.port}`);
    assert.equal(desktop.isTimon(health, HOME), true);
    assert.equal(desktop.isTimon(health, join(HOME, 'another-home')), false);
    // TODO #477: a daemon run from the sources says so, and the desktop reads it.
    assert.equal(health.packaged, false);
  } finally {
    server.close();
  }
});

test('/api/health/resources reports the daemon heap next to the cgroup numbers', async () => {
  const app = express();
  registerRoutes(app as never);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no address');
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/health/resources`);
    assert.equal(res.status, 200);
    const body = await res.json() as { daemon?: { heapUsedMb: number; heapLimitMb: number; rssMb: number; sse: { clients: number; busEventListeners: number } } };
    assert.ok(body.daemon, 'a heap that grows has to be readable without attaching a debugger');
    assert.ok(body.daemon.heapUsedMb > 0 && body.daemon.heapUsedMb < body.daemon.heapLimitMb);
    assert.ok(body.daemon.rssMb > 0);
    assert.equal(body.daemon.sse.clients, 0);
  } finally {
    server.close();
  }
});

async function listening() {
  const app = express();
  app.use(express.json());
  registerRoutes(app as never);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no address');
  return { base: `http://127.0.0.1:${addr.port}`, server };
}

const CONFIG = join(HOME, 'timon.config.json');

/**
 * `POST /api/onboarding` (step 5.7.3) — the surface where a browser can make
 * this machine run something. What it refuses matters more than what it does.
 */
test('onboarding: only a named action gets through, never a command', async () => {
  const { base, server } = await listening();
  try {
    for (const body of [
      { action: 'run', command: 'rm -rf /' },
      { action: 'install-binary', name: 'curl && rm -rf ~' },
      { action: 'install-binary' },
      {},
    ]) {
      const res = await fetch(`${base}/api/onboarding`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, `refused: ${JSON.stringify(body)}`);
    }
  } finally {
    server.close();
  }
});

/**
 * The order this door imposes on the client: install the service FIRST,
 * write `timon.config.json` NEXT; writing that file ends the first
 * launch, and so closes this route.
 */
test('onboarding: refused as soon as a config exists, without advising a missing CLI', async () => {
  const { base, server } = await listening();
  writeFileSync(CONFIG, '{}\n');
  try {
    const res = await fetch(`${base}/api/onboarding`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'install-service' }),
    });
    assert.equal(res.status, 409);
    const body = await res.json() as { command?: string };
    assert.equal(body.command, null);
  } finally {
    rmSync(CONFIG, { force: true });
    server.close();
  }
});

// Where the install needs no administrator rights (Homebrew on macOS) the
// route really runs it: a test must not install git on the machine it runs on.
const gitPlan = installPlanFor('git', machineFromEnvironment());
const installsForReal = gitPlan !== null && !gitPlan.elevated;
test('onboarding: a privileged prerequisite returns the command to paste', { skip: installsForReal && 'this machine installs git without privileges' }, async () => {
  const { base, server } = await listening();
  try {
    const res = await fetch(`${base}/api/onboarding`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'install-binary', name: 'git' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { ok: boolean; command: string | null; reason: string | null };
    // On this machine (apt): refused and shown. On a machine without a
    // known manager: refused without a command. Never run in either case.
    assert.equal(body.ok, false);
    assert.ok(body.reason);
  } finally {
    server.close();
  }
});

test('/api/doctor: the paths searched are for the operator, never for a member', async () => {
  // A pin names the home folder: the report lists it among the paths searched.
  const pinned = join(HOME, 'pinned bin', 'claude');
  const { config, setConfig } = await import('../../config/load.js');
  const saved = config();
  setConfig({ ...saved, host: { ...saved.host, binaries: { ...saved.host.binaries, claude: pinned } } });
  const app = express();
  app.use((req, _res, next) => {
    const role = req.headers['x-test-role'];
    if (role === 'superadmin' || role === 'member') {
      req.auth = { kind: 'session', user: null, isSuperadmin: role === 'superadmin' } as unknown as NonNullable<typeof req.auth>;
    }
    next();
  });
  registerRoutes(app as never);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no address');
  type Report = { binaries: { name: string; attemptedPaths?: string[] }[] };
  const read = async (role: string) => {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/doctor`, { headers: { 'x-test-role': role } });
    assert.equal(res.status, 200);
    const text = await res.text();
    return { text, json: JSON.parse(text) as Report };
  };
  try {
    const operator = await read('superadmin');
    assert.ok(operator.json.binaries.find((b) => b.name === 'claude')?.attemptedPaths?.includes(pinned), operator.text);
    for (const role of ['member', 'anonymous']) {
      const viewer = await read(role);
      assert.ok(viewer.json.binaries.length > 0);
      for (const binary of viewer.json.binaries) assert.equal('attemptedPaths' in binary, false, `${role}: ${binary.name}`);
      assert.equal(viewer.text.includes(pinned), false, `${role}: the pin leaked`);
    }
  } finally {
    server.close();
    setConfig(saved);
  }
});

test('/api/health/resources lists only the backend cooldowns still ahead (#283)', async () => {
  const { dbApi } = await import('../../db.js');
  dbApi.setBackendCooldown('cooldown-test-live', Date.now() + 3_600_000, 'five_hour', true, 'rate_limit');
  dbApi.setBackendCooldown('cooldown-test-past', Date.now() - 1_000, null, false, 'exhausted');
  const app = express();
  registerRoutes(app as never);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no address');
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/health/resources`);
    const body = await res.json() as { backendCooldowns: Array<{ backend: string; kind: string; window: string | null; until: number; exact: boolean }> };
    const live = body.backendCooldowns.find((c) => c.backend === 'cooldown-test-live');
    assert.ok(live);
    assert.equal(live.kind, 'rate_limit');
    assert.equal(live.window, 'five_hour');
    assert.equal(live.exact, true);
    assert.ok(live.until > Date.now());
    assert.equal(body.backendCooldowns.some((c) => c.backend === 'cooldown-test-past'), false);
  } finally {
    server.close();
    dbApi.clearBackendCooldown('cooldown-test-live');
    dbApi.clearBackendCooldown('cooldown-test-past');
  }
});

test('/api/health/resources hides the cooldown of an account the caller is not granted (#283)', async () => {
  await import('../../../tests/helpers/paid-license.js');
  const { dbApi } = await import('../../db.js');
  const { createTestAccount } = await import('../../../tests/helpers/accounts.js');
  const { createBackendAccount, grantBackendAccount } = await import('../../backends/accounts.js');
  const { accountInstanceId } = await import('../../backends/instance-id.js');
  const ada = createTestAccount(dbApi, { email: 'ada-cd@example.test', name: 'Ada', passwordHash: 'x', isSuperadmin: false });
  const bob = createTestAccount(dbApi, { email: 'bob-cd@example.test', name: 'Bob', passwordHash: 'x', isSuperadmin: false });
  const granted = createBackendAccount({ backend: 'claude', name: 'cd-granted', ownerUserId: bob.id });
  grantBackendAccount(granted.id, ada.id, bob.id);
  const hidden = createBackendAccount({ backend: 'claude', name: 'cd-hidden', ownerUserId: bob.id });
  const grantedInstance = accountInstanceId('claude', granted.id);
  const hiddenInstance = accountInstanceId('claude', hidden.id);
  const until = Date.now() + 3_600_000;
  for (const name of ['cooldown-test-plain', grantedInstance, hiddenInstance]) {
    dbApi.setBackendCooldown(name, until, 'five_hour', true, 'rate_limit');
  }
  const express2 = express();
  express2.use((req, _res, next) => {
    const as = req.header('x-test-as');
    req.auth = as === 'ada'
      ? { kind: 'session', user: ada, isSuperadmin: false } as never
      : { kind: 'daemon-token', user: null, isSuperadmin: true } as never;
    next();
  });
  registerRoutes(express2 as never);
  const server = express2.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no address');
  const names = async (as: string) => {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/health/resources`, { headers: { 'x-test-as': as } });
    const body = await res.json() as { backendCooldowns: Array<{ backend: string }> };
    return body.backendCooldowns.map((c) => c.backend);
  };
  try {
    const member = await names('ada');
    assert.ok(member.includes('cooldown-test-plain'));
    assert.ok(member.includes(grantedInstance));
    assert.equal(member.includes(hiddenInstance), false);
    const operator = await names('operator');
    for (const n of ['cooldown-test-plain', grantedInstance, hiddenInstance]) assert.ok(operator.includes(n), n);
  } finally {
    server.close();
    for (const name of ['cooldown-test-plain', grantedInstance, hiddenInstance]) dbApi.clearBackendCooldown(name);
  }
});
