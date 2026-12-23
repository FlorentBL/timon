/**
 * A workspace's own logo: what the routes accept, who may set it, and what
 * happens to the file once a workspace stops using it.
 *
 * `npm test -- src/workspace-logo.test.ts`
 */
import './test-home.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';

const { dbApi } = await import('./db.js');
await import('../tests/helpers/claude-provider.js');

const { agentDir, TIMON_HOME } = await import('./paths.js');
const { registerRoutes } = await import('./plugins-bundled/projects/routes.js');
const { createDaemonAuthMiddleware } = await import('./plugins-bundled/http/auth.js');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const DAEMON = 'logo-daemon-token';

async function withServer(fn: (call: (method: string, path: string, body?: unknown, token?: string | null) => Promise<Response>) => Promise<void>) {
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: DAEMON, required: true }));
  app.use(express.json({ limit: '10mb' }));
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await fn((method, path, body, token = DAEMON) => fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

type Call = Parameters<Parameters<typeof withServer>[0]>[0];
type Ws = { slug: string; logo: string | null; color: string | null };

async function upload(call: Call, bytes: Buffer, mime: string): Promise<string> {
  const res = await call('POST', '/api/uploads/projects', { dataUrl: `data:${mime};base64,${bytes.toString('base64')}` });
  assert.equal(res.status, 200, `upload of ${mime}`);
  return ((await res.json()) as { url: string }).url;
}

const fileOf = (url: string) => join(TIMON_HOME, 'uploads', 'projects', url.slice(url.lastIndexOf('/') + 1));
const workspaceOf = async (res: Response) => ((await res.json()) as { workspace: Ws }).workspace;

test('a logo is set, replaced and removed, and the file left behind is deleted', async () => {
  await withServer(async (call) => {
    const created = await workspaceOf(await call('POST', '/api/workspaces', { name: 'Atelier', color: '#112233' }));
    assert.equal(created.logo, null, 'no logo until one is set');

    const png = await upload(call, PNG, 'image/png');
    const set = await workspaceOf(await call('PATCH', '/api/workspaces/atelier', { logo: png }));
    assert.equal(set.logo, png);
    assert.equal(set.color, '#112233', 'the colour is its own setting');

    // A patch that does not name the logo leaves it.
    assert.equal((await workspaceOf(await call('PATCH', '/api/workspaces/atelier', { color: null }))).logo, png);

    const webp = await upload(call, WEBP, 'image/webp');
    assert.equal((await workspaceOf(await call('PATCH', '/api/workspaces/atelier', { logo: webp }))).logo, webp);
    assert.equal(existsSync(fileOf(png)), false, 'the replaced file is deleted');
    assert.equal(existsSync(fileOf(webp)), true);

    assert.equal((await workspaceOf(await call('PATCH', '/api/workspaces/atelier', { logo: null }))).logo, null);
    assert.equal(existsSync(fileOf(webp)), false, 'the removed file is deleted');
  });
});

test('deleting a workspace deletes its logo, but never a file something else shows', async () => {
  await withServer(async (call) => {
    const own = await upload(call, PNG, 'image/png');
    const created = await workspaceOf(await call('POST', '/api/workspaces', { name: 'Studio', logo: own }));
    assert.equal(created.logo, own);
    assert.equal((await call('DELETE', '/api/workspaces/studio')).status, 200);
    assert.equal(existsSync(fileOf(own)), false);

    const project = await upload(call, PNG, 'image/png');
    const agent = await upload(call, PNG, 'image/png');
    const sibling = await upload(call, PNG, 'image/png');
    dbApi.upsertProject('mirror', { icon: project });
    mkdirSync(agentDir('painter'), { recursive: true });
    writeFileSync(join(agentDir('painter'), 'config.json'), JSON.stringify({ cwd: TIMON_HOME, icon_url: agent }));
    await call('POST', '/api/workspaces', { name: 'Twin', logo: sibling });
    for (const [index, url] of [project, agent, sibling].entries()) {
      await call('POST', '/api/workspaces', { name: `Borrow ${index}`, logo: url });
      assert.equal((await call('DELETE', `/api/workspaces/borrow-${index}`)).status, 200);
      assert.equal(existsSync(fileOf(url)), true, `${url} is still shown elsewhere`);
    }
  });
});

test('only a real PNG or WebP uploaded to Timon is a logo', async () => {
  await withServer(async (call) => {
    await call('POST', '/api/workspaces', { name: 'Strict' });
    const disguised = await upload(call, JPEG, 'image/png');
    const jpeg = await upload(call, JPEG, 'image/jpeg');
    for (const logo of [
      disguised,
      jpeg,
      'https://example.com/logo.png',
      'data:image/png;base64,AAAA',
      '/api/uploads/projects/../../timon.db',
      '/api/uploads/projects/0000.svg',
      '/api/uploads/projects/00000000-0000.png',
    ]) {
      assert.equal((await call('PATCH', '/api/workspaces/strict', { logo })).status, 400, logo);
      assert.equal((await call('POST', '/api/workspaces', { name: 'Other', logo })).status, 400, logo);
    }
    assert.equal(dbApi.getWorkspaceRow('strict')?.logo, null);
    assert.equal(dbApi.getWorkspaceRow('other'), undefined);

    const svg = await call('POST', '/api/uploads/projects', { dataUrl: `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}` });
    assert.equal(svg.status, 400);
    const huge = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]);
    const large = await call('POST', '/api/uploads/projects', { dataUrl: `data:image/png;base64,${huge.toString('base64')}` });
    assert.equal(large.status, 400);
  });
});

test('an anonymous request cannot set, remove or read a logo', async () => {
  await withServer(async (call) => {
    const url = await upload(call, PNG, 'image/png');
    await call('POST', '/api/workspaces', { name: 'Private', logo: url });
    const data = { dataUrl: `data:image/png;base64,${PNG.toString('base64')}` };
    assert.equal((await call('POST', '/api/uploads/projects', data, null)).status, 401);
    assert.equal((await call('POST', '/api/workspaces', { name: 'Anon', logo: url }, null)).status, 401);
    assert.equal((await call('PATCH', '/api/workspaces/private', { logo: null }, null)).status, 401);
    assert.equal((await call('DELETE', '/api/workspaces/private', undefined, null)).status, 401);
    assert.equal((await call('GET', url, undefined, null)).status, 401);
    assert.equal(dbApi.getWorkspaceRow('private')?.logo, url);
    assert.equal(existsSync(fileOf(url)), true);
  });
});
