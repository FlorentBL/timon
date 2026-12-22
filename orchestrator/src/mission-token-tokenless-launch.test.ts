/**
 * SECURITY — a launch without `TIMON_API_TOKEN` (a third party's CLI, a remote
 * session, a read-only mission) revokes the tokens earlier launches of the mission
 * handed out, while a launch that gets one keeps them (#501): a background job a
 * previous turn left running still holds its token, and only a launch the
 * mission trusts with a token of its own may leave it alive.
 *
 * Real launch path (`respawnWithResume`, `switchMissionBackend`) with a recording
 * host; every verdict is the daemon's auth middleware answering over HTTP.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import './test-home.js';
import '../tests/helpers/paid-license.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { Dialect, RemoteDialect, SessionDriver } from './backends/types.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const { mountOfficialProviders, stubCodexSignIn } = await import('../tests/helpers/official-providers.js');
await mountOfficialProviders();
await stubCodexSignIn();
const { installedProgram } = await import('../tests/helpers/witness-cli.js');
// The third party's CLI is installed and authorized: its launch is compared with what was (TODO #531).
installedProgram('tokenless-witness');
const { dbApi } = await import('./db.js');
const { getHost } = await import('./host/index.js');
const { upsertAgent, switchMissionBackend, respawnWithResume, getTurnState, killAgent } = await import('./agent.js');
const { registerDialect, registerProfile } = await import('./backends/registry.js');
const { createDaemonAuthMiddleware } = await import('./plugins-bundled/http/auth.js');
const { issueMissionApiToken, issueMissionEgressToken, missionOfEgressToken } = await import('./users/api-tokens.js');
const { readOnlySourceMeta } = await import('./read-only-mission.js');

const admin = createTestAccount(dbApi, { email: 'tokenless@example.test', name: 'Admin', passwordHash: 'x', isSuperadmin: true });

type Spawned = { child: ChildProcessWithoutNullStreams; env: NodeJS.ProcessEnv; stdin: string };
const spawned: Spawned[] = [];
const host = getHost();
const originalSpawn = host.spawn;
host.spawn = ((_cmd: string, _args: string[], opts?: { env?: NodeJS.ProcessEnv }) => {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.exitCode = null; child.signalCode = null;
  child.pid = 4377;
  const record: Spawned = { child, env: (opts?.env ?? {}) as NodeJS.ProcessEnv, stdin: '' };
  child.stdin.on('data', (data: Buffer) => { record.stdin += data.toString('utf8'); });
  child.kill = () => { child.exitCode = 0; child.emit('exit', 0); child.emit('close', 0); return true; };
  spawned.push(record);
  return child;
}) as typeof host.spawn;

// A session dialect a plugin registered: its process gets no token in its environment, and its driver
// hands the MCP servers it declares the reference the daemon swaps on the pipe.
const thirdParty: Dialect = {
  defaultCmd: 'tokenless-witness',
  persistentProcess: true,
  finishMissionOnExit: true,
  sessionResumable: true,
  sessionStore: 'global',
  permissionModel: 'none',
  rateLimitReporting: 'none',
  hostedConnectors: false,
  async buildSpawn(opts, profile) {
    return { cmd: profile.cmd, args: [], env: { ...profile.env }, cwd: opts.cfg.cwd, initialStdin: null };
  },
  writeUserInput() { /* the driver owns the pipe */ },
  parseLine: () => [],
  extractSessionId: () => null,
  openSession(args): SessionDriver {
    args.io.stdin.write(`${JSON.stringify({ method: 'session/new', mcpServers: [{ name: 'timon', env: args.mcpEnv ?? {} }] })}\n`);
    return {
      info: null,
      start: async () => ({ sessionId: 's', capabilities: { image: false, cancel: false, mcp: true }, resumed: false }),
      prompt: async () => ({ stopReason: 'end_turn' }),
      cancel: async () => {},
      close: () => {},
    } as unknown as SessionDriver;
  },
};
const OWNER = 'tokenless-launch-test';
const disposers = [
  registerDialect(OWNER, 'tokenless-session', thirdParty),
  registerProfile(OWNER, { id: 'tokenless-provider', label: 'Tokenless', vendor: 'Witness', dialect: 'tokenless-session', models: [], defaultModel: null }),
];

const app = express();
app.use(createDaemonAuthMiddleware({ token: 'daemon-token-for-test', required: true }));
app.get('/api/whoami', (_req, res) => { res.json({ ok: true }); });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;

test.after(() => {
  server.close();
  for (const { child } of spawned) if (child.exitCode === null) child.kill();
  host.spawn = originalSpawn;
  for (const dispose of disposers.reverse()) dispose();
});

async function status(token?: string): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${port}/api/whoami`, token ? { headers: { authorization: `Bearer ${token}` } } : {});
  return res.status;
}

/** A conversation on claude, resumable, with nothing running yet. */
function fixture(source?: { channel: string; meta?: unknown }): string {
  const id = randomUUID();
  const name = `tokenless-${id.slice(0, 8)}`;
  upsertAgent({ name, system_prompt: 'Test tokens.', config: {
    cwd: process.env.TIMON_HOME, backend: 'claude', model: 'sonnet', skills: [], mcp_servers: [], memory_scope: 'NONE',
  } });
  dbApi.createMission(id, name, 'Remember the release plan.', source, admin.id);
  dbApi.setMissionSession(id, 'original-session');
  dbApi.insertEvent(id, 'user', { type: 'user', message: { role: 'user', content: 'Remember the release plan.' } });
  return id;
}

/** Launch A: claude, whose process environment carries the mission's token. The turn then ends, the CLI idle. */
async function launchWithToken(id: string): Promise<string> {
  assert.equal(await respawnWithResume(id, 'Continue.'), true);
  const launch = spawned.at(-1)!;
  const token = launch.env.TIMON_API_TOKEN;
  assert.ok(token, 'a product dialect gets the token in its environment');
  launch.child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: 'original-session' })}\n`);
  for (let i = 0; i < 100 && getTurnState(id)?.turnActive; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  return token;
}

test('a launch on a third party\'s backend revokes the token an earlier launch handed out, egress kept', async () => {
  const id = fixture();
  const egress = issueMissionEgressToken(id);
  const earlier = await launchWithToken(id);
  assert.equal(await status(earlier), 200);

  await switchMissionBackend(id, { backend: 'tokenless-provider', contextMode: 'transcript' });
  const launch = spawned.at(-1)!;
  assert.equal(launch.env.TIMON_API_TOKEN, undefined, 'the third party\'s process gets no token');
  // Its MCP servers still get one, issued after the revocation: the reference swapped on the pipe.
  const own = /"TIMON_API_TOKEN":"([^"]+)"/.exec(launch.stdin)?.[1];
  assert.ok(own && !own.startsWith('timon-seal-'));

  assert.equal(await status(earlier), 401, 'the earlier launch\'s token no longer authenticates');
  assert.equal(await status(own), 200, 'the launch\'s own sealed token does');
  assert.equal(await status(), 401, 'an anonymous request is still refused');
  assert.equal(missionOfEgressToken(egress), id, 'the egress credential survives');
  await killAgent(id, { source: 'test' });
});

test('opening a remote session revokes earlier tokens and keeps egress and new credentials', async (t) => {
  const { memoryDialect } = await import('../tests/helpers/example-dialects.js');
  const id = fixture();
  const earlier = await launchWithToken(id);
  const egress = issueMissionEgressToken(id);
  assert.equal(await status(earlier), 200);

  let current: string | undefined;
  const remote: RemoteDialect = {
    ...memoryDialect,
    openSession(args) {
      // Probe the revocation boundary on the host. A remote driver receives no Timon token.
      assert.ok(!('TIMON_API_TOKEN' in args.env));
      assert.equal(args.spawn.missionId, id);
      current = issueMissionApiToken(id);
      return memoryDialect.openSession(args);
    },
  };
  disposers.push(registerDialect(OWNER, remote.id, remote), registerProfile(OWNER, {
    id: 'tokenless-remote', dialect: remote.id, label: 'Remote', models: [], defaultModel: null,
  }));
  t.after(() => { killAgent(id, { source: 'test' }); });
  await switchMissionBackend(id, { backend: 'tokenless-remote', contextMode: 'transcript' });

  assert.ok(current, 'the remote session opened');
  assert.equal(await status(earlier), 401);
  assert.equal(await status(current), 200);
  assert.equal(await status(), 401);
  assert.equal(missionOfEgressToken(egress), id);
});

test('#501: a launch that gets a token leaves the earlier one valid until the mission ends', async () => {
  const id = fixture();
  const earlier = await launchWithToken(id);

  await switchMissionBackend(id, { backend: 'codex', contextMode: 'transcript' });
  const later = spawned.at(-1)!.env.TIMON_API_TOKEN;
  assert.ok(later && later !== earlier);

  assert.equal(await status(earlier), 200, 'a background job of the earlier launch keeps its token');
  assert.equal(await status(later), 200);
  assert.equal(await status(), 401);
  await killAgent(id, { source: 'test' });
  assert.equal(await status(earlier), 401, 'every token dies with the mission');
  assert.equal(await status(later), 401);
});

test('a read-only launch leaves no earlier mission token alive, egress kept', async () => {
  const id = fixture({ channel: 'plugin:acme-support', meta: readOnlySourceMeta({ job: 'j1' }) });
  // What an earlier launch handed out, before this one.
  const earlier = issueMissionApiToken(id);
  const egress = issueMissionEgressToken(id);
  assert.equal(await status(earlier), 200);

  assert.equal(await respawnWithResume(id, 'Continue.'), true);
  assert.equal(spawned.at(-1)!.env.TIMON_API_TOKEN, undefined, 'a read-only process gets no token');
  assert.equal(await status(earlier), 401);
  assert.equal(await status(), 401);
  assert.equal(missionOfEgressToken(egress), id);
  await killAgent(id, { source: 'test' });
});
