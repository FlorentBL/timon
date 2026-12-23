/**
 * What a plugin brought: connectors and skills name it and lead to it, and the
 * confirmations name what agents lose with it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginView } from '@/lib/plugin-view';
import { setLocale } from '@/lib/i18n';
import { leavesWithPlugin, originOf, pluginOfServer, repairOf, type ServerSummary } from './connectors/model';
import { keptSkillsLine, lostConnectorsLine, readPluginLosses } from './plugin-losses';
import { providedBy, withProviders } from './provided-by';
import type { AreaItem } from './items/context';

const server = (id: string, agent: string | null, extra: Partial<ServerSummary> = {}): ServerSummary => ({
  id, name: id, transport_type: 'http', ...(agent ? { created_by: { agent } } : {}), ...extra,
} as ServerSummary);

test('the daemon\'s stamp names the plugin, and tells what leaves with it', () => {
  const declared = server('a', 'plugin:mail');
  const consented = server('b', 'plugin-consent:mail');
  const route = server('c', 'plugin:mail', { transport_type: 'plugin' });
  assert.deepEqual([declared, consented, route].map(pluginOfServer), ['mail', 'mail', 'mail']);
  assert.equal(pluginOfServer(server('d', 'nora')), null);
  assert.equal(pluginOfServer(server('e', null)), null);
  assert.deepEqual([declared, consented, route].map(leavesWithPlugin), [false, true, true]);
  assert.equal(originOf('a', declared, null), 'plugin');
  // Declared by address, it signs in like any other; only a route is repaired in the plugin.
  assert.equal(repairOf('signin', 'plugin', null, 'http'), repairOf('signin', 'manual', null, 'http'));
  assert.equal(repairOf('signin', 'plugin', null, 'plugin'), 'plugin');
});

test('an item names its plugin, and links only to a page this account has', () => {
  setLocale('en');
  const item: AreaItem = {
    kind: 'skill', id: 'triage', name: 'Triage', description: null, state: 'ready', note: null, usedBy: [], ...providedBy('mail'),
  };
  assert.deepEqual(item.providedBy, { id: 'mail', name: 'mail', href: null });
  const [known] = withProviders([{ item }], [{ id: 'mail', name: 'Mail' } as PluginView]);
  assert.equal(known!.item.author, 'Provided by Mail');
  assert.deepEqual(known!.item.providedBy, { id: 'mail', name: 'Mail', href: '/plugins/catalog/mail' });
  const [gone] = withProviders([{ item }], []);
  assert.equal(gone!.item, item, 'an uninstalled plugin is named, never linked');
});

test('the losses name the connectors withdrawn with their holders, and the skills that stay', async (t) => {
  setLocale('en');
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input), 'http://localhost/').pathname;
    if (path === '/api/ui/mcp') {
      return Response.json({
        servers: [
          server('mail-remote', 'plugin-consent:mail', { name: 'Mail remote' }),
          server('mail-kept', 'plugin:mail', { name: 'Kept' }),
          server('other', 'plugin-consent:other', { name: 'Other' }),
        ],
      });
    }
    if (path === '/api/ui/agents') return Response.json({ agents: [{ name: 'nora', display_name: 'Nora', mcp_servers: ['mail-remote'] }] });
    if (path === '/api/ui/skills') {
      return Response.json({ skills: [{ id: 'triage', title: 'Triage', description: '', source: 'timon', format: 'timon', path: '/s', editable: true, size: 1, updated_at: 0, provided_by: 'mail' }] });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;

  const losses = await readPluginLosses(['mail']);
  assert.deepEqual(losses, { connectors: [{ name: 'Mail remote', agents: ['Nora'], removed: true }], skills: ['Triage'] });
  assert.equal(lostConnectorsLine(losses), 'Your agents lose this connector: Mail remote (Nora).');
  assert.equal(keptSkillsLine(losses), 'Its skill stays, and agents keep it: Triage.');

  globalThis.fetch = (async () => Response.json({}, { status: 500 })) as typeof fetch;
  assert.deepEqual(await readPluginLosses(['mail']), { connectors: [], skills: [] }, 'unread: nothing is claimed');
});
