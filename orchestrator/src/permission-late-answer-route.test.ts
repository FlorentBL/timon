/**
 * #142 through the REAL resolve route: an expired card is answered later by a
 * person (or the operator's token), never by the mission's own token or an
 * anonymous caller, and only once.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-late-answer-route-'));
process.env.TIMON_PERMISSION_AUTONOMOUS_TIMEOUT_MS = '30';
await import('../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { dbApi } = await import('./db.js');
const { createDaemonAuthMiddleware, ensureDaemonToken } = await import('./plugins-bundled/http/auth.js');
const { issueMissionApiToken } = await import('./users/api-tokens.js');
const { registerRoutes } = await import('./plugins-bundled/missions/routes.js');
const { requestPermission, setLateDeliveryForTests } = await import('./permissions.js');

const owner = createTestAccount(dbApi, { email: 'ops@example.test', name: 'Ops', passwordHash: 'x' });
const daemonToken = ensureDaemonToken();
const delivered: string[] = [];
setLateDeliveryForTests(async (_mission, message) => { delivered.push(message); return 'sent'; });

async function expired(): Promise<{ missionId: string; id: string; token: string }> {
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'acme.ops', 'nightly', { channel: 'routine' }, owner.id);
  await requestPermission({ mission_id: missionId, agent: 'acme.ops', tool_name: 'Bash', input: { command: 'make deploy' }, tool_use_id: `tu-${missionId}` });
  const request = dbApi.listEvents(missionId).find((e) => e.type === 'permission_request')!;
  return { missionId, id: (JSON.parse(request.payload) as { id: string }).id, token: issueMissionApiToken(missionId) };
}

async function listen() {
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: daemonToken, required: false }));
  app.use(express.json());
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((done, fail) => server.close((e) => e ? fail(e) : done())) };
}

async function answer(url: string, id: string, token: string | null, body: Record<string, unknown>) {
  const r = await fetch(`${url}/api/permissions/${id}/resolve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => ({})) as Record<string, unknown> };
}

test('an expired card is answered once by the operator, and refused to the mission itself and to anonymous callers', async () => {
  const server = await listen();
  try {
    const card = await expired();
    const body = { behavior: 'allow', mission_id: card.missionId, origin: 'ui_card_allow' };

    const anonymous = await answer(server.url, card.id, null, body);
    assert.ok(anonymous.status === 401 || anonymous.status === 403, `anonymous got ${anonymous.status}`);
    const own = await answer(server.url, card.id, card.token, body);
    assert.ok(own.status >= 400, `the mission's own token got ${own.status}`);
    const ownDeny = await answer(server.url, card.id, card.token, { ...body, behavior: 'deny' });
    assert.equal(ownDeny.status, 404, 'a mission token never answers late, even to deny');
    assert.equal(delivered.length, 0);

    const noMission = await answer(server.url, card.id, daemonToken, { behavior: 'allow' });
    assert.equal(noMission.status, 404, 'the card is found through the mission the caller names');

    const ok = await answer(server.url, card.id, daemonToken, body);
    assert.equal(ok.status, 200);
    assert.deepEqual({ late: ok.json.late, delivery: ok.json.delivery }, { late: true, delivery: 'sent' });
    assert.equal(delivered.length, 1);

    const again = await answer(server.url, card.id, daemonToken, body);
    assert.equal(again.status, 404, 'answered twice: refused, and delivered once');
    assert.equal(delivered.length, 1);
  } finally {
    await server.close();
  }
});
