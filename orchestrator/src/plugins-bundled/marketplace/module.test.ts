/**
 * `@timon/marketplace` switched off is not mounted: no route answers and not
 * a single request reaches the catalog. Switched on, the same request goes to
 * the official catalog (`BRAND.catalogUrl`), and `TIMON_OFFLINE` stops it.
 *
 * The tree is composed the way `boot.ts` composes it, with this module alone;
 * `fetch` is spied on, and only requests leaving the loopback count.
 */
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import express from 'express';
import { Context } from '@deepseek-ai/cordis';
import Loader from '@deepseek-ai/cordis-plugin-loader';
import Timer from '@deepseek-ai/cordis-plugin-timer';
import type { ModuleDescriptor } from '../../kernel/registry.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createHttpPlugin } = await import('../../kernel/http-service.js');
const { planEntries, toLoaderEntries } = await import('../../kernel/registry.js');
const { CATALOG: FULL_CATALOG } = await import('../../kernel/catalog.js');
const { CONFIG_FILE, resetConfig, config } = await import('../../config/load.js');
const { invalidateSettingsCache } = await import('../../settings.js');
const { BRAND } = await import('../../brand.js');
const { collectActivationFailures } = await import('../../kernel/activation-audit.js');

const ENTRY = FULL_CATALOG.find((entry) => entry.id === '@timon/marketplace');
const CATALOG: readonly ModuleDescriptor[] = ENTRY ? [ENTRY] : [];

const outbound: string[] = [];
const loopbackFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('http://127.0.0.1:')) return loopbackFetch(input, init);
  outbound.push(url);
  return Response.json({
    id: 'kanban-stats',
    publisher: { handle: 'acme-tools', displayName: 'Acme tools' },
    trust: 'verified',
    label: 'Kanban statistics',
    latest: { stable: '1.4.1', beta: null },
  });
};
test.after(() => { globalThis.fetch = loopbackFetch; });

async function withModule(enabled: boolean, body: (url: (path: string) => string, ctx: Context) => Promise<void>): Promise<void> {
  writeFileSync(CONFIG_FILE, `${JSON.stringify({ modules: { '@timon/marketplace': enabled } })}\n`);
  resetConfig();
  invalidateSettingsCache();
  const app = express();
  // A person, as the auth middleware would set it for a browser session.
  app.use((req, _res, next) => { req.auth = { kind: 'session', user: null, isSuperadmin: true }; next(); });
  const ctx = new Context();
  ctx.baseUrl = new URL('../../', import.meta.url).href;
  await ctx.plugin(Timer);
  await ctx.plugin(createHttpPlugin(app));
  await ctx.plugin(Loader);
  const decisions = planEntries(CATALOG, { config: config(), capabilities: [], licensed: [] });
  assert.equal(decisions[0]?.disabled ?? false, !enabled);
  for (const entry of toLoaderEntries(decisions)) await ctx.loader.create(entry);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await body((path) => `http://127.0.0.1:${port}${path}`, ctx);
  } finally {
    await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
    await ctx.fiber.dispose();
  }
}

test('the module is in the catalogue, std and switchable', () => {
  assert.ok(ENTRY, 'catalogued');
  assert.equal(ENTRY.tier, 'std');
  assert.equal(ENTRY.offByDefault, undefined, 'on by default');
});

test('off: no route, not a single request to the catalog', async () => {
  outbound.length = 0;
  await withModule(false, async (url) => {
    assert.equal((await fetch(url('/api/marketplace/plugins/kanban-stats'))).status, 404);
    assert.equal((await fetch(url('/api/marketplace'))).status, 404);
  });
  assert.deepEqual(outbound, []);
});

test('on: a plugin page comes from the official catalog', async () => {
  outbound.length = 0;
  await withModule(true, async (url, ctx) => {
    // Every service it injects is there: the fiber is ACTIVE, not silently PENDING.
    assert.deepEqual(await collectActivationFailures(ctx), []);
    const res = await fetch(url('/api/marketplace/plugins/kanban-stats'));
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { page: { label: string } }).page.label, 'Kanban statistics');
  });
  assert.deepEqual(outbound, [`${BRAND.catalogUrl}/api/v1/plugins/kanban-stats`]);
});

test('on but offline: the routes answer, nothing leaves', async () => {
  outbound.length = 0;
  process.env.TIMON_OFFLINE = '1';
  invalidateSettingsCache();
  try {
    await withModule(true, async (url) => {
      assert.equal((await fetch(url('/api/marketplace/publishers/acme-tools'))).status, 503);
      const status = await (await fetch(url('/api/marketplace'))).json() as { online: boolean };
      assert.equal(status.online, false);
    });
  } finally {
    delete process.env.TIMON_OFFLINE;
    invalidateSettingsCache();
  }
  assert.deepEqual(outbound, []);
});
