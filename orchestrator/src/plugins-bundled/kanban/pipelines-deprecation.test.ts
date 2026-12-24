/**
 * The legacy `/api/pipelines*` routes are deprecated, not changed: they answer
 * exactly as before, plus a `Deprecation: true` header and a `Link` to the
 * Kanban pipelines documentation. Access checks do not move: an anonymous
 * write is still refused, and carries the headers too. The Kanban pipelines
 * routes get neither header.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import express from 'express';
import { seedBundledPipelines } from '../../pipelines.js';
import type { RequestAuth } from '../../users/identity.js';
import { LEGACY_PIPELINES_SUCCESSOR_DOCS, registerRoutes } from './routes.js';
await import('../../../tests/helpers/claude-provider.js');

const READER: RequestAuth = { kind: 'api-token', user: null, isSuperadmin: false, actorId: randomUUID(), permissions: ['kanban:read'] };

seedBundledPipelines();

const app = express();
app.use((req, _res, next) => {
  if (req.header('x-test-as') === 'reader') req.auth = READER;
  next();
});
app.use(express.json());
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => server.close());
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

function assertDeprecated(r: Response): void {
  assert.equal(r.headers.get('deprecation'), 'true');
  assert.equal(r.headers.get('link'), `<${LEGACY_PIPELINES_SUCCESSOR_DOCS}>; rel="deprecation"; type="text/html"`);
}

test('GET /api/pipelines answers as before, with the deprecation headers', async () => {
  const r = await fetch(`${base}/api/pipelines`, { headers: { 'x-test-as': 'reader' } });
  assert.equal(r.status, 200);
  assertDeprecated(r);
  const { pipelines } = (await r.json()) as { pipelines: Array<{ name: string }> };
  assert.ok(pipelines.some((p) => p.name === 'feature-flow'), 'the seeded system pipeline is still listed');
});

test('an anonymous write is still refused, and says the route is deprecated', async () => {
  const r = await fetch(`${base}/api/pipelines`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'anon', definition: { steps: [] } }),
  });
  assert.equal(r.status, 401);
  assertDeprecated(r);
});

test('the Kanban pipelines routes are not marked deprecated', async () => {
  const r = await fetch(`${base}/api/kanban/pipelines`, { headers: { 'x-test-as': 'reader' } });
  assert.equal(r.headers.get('deprecation'), null);
});
