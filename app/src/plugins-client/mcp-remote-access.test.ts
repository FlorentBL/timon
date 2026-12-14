/**
 * The address section of the MCP page follows the daemon's switch
 * (`TIMON_REMOTE_MCP`, off by default): off, absent from an older daemon's
 * capabilities, or not loaded yet, the half registers nothing at all.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Capabilities } from '@/lib/capabilities';
import type { BundledClientContext } from '@/plugins-client/types';

function caps(extra: Partial<Capabilities>): Capabilities {
  return {
    edition: 'free', profile: 'expert', capabilities: [], modules: [], ui: { hidden: [], home: '/' },
    kernel: true, developer: { unsignedPlugins: false }, ...extra,
  };
}

// Imported inside the tests: the test runner compiles to CommonJS, where a
// top-level await does not exist.
async function registered(c: Capabilities | null): Promise<string[]> {
  const { remoteAccessClient } = await import('@/plugins-client/mcp-remote-access');
  const slots: string[] = [];
  const ctx = {
    id: remoteAccessClient.module,
    caps: c,
    options: {},
    zoneVisible: () => true,
    register: (options: { slot: string }) => { slots.push(options.slot); return () => {}; },
    onDispose: () => {},
  } as unknown as BundledClientContext;
  remoteAccessClient.apply(ctx);
  return slots;
}

test('switched off, absent or not loaded: no section is registered', async () => {
  assert.deepEqual(await registered(caps({ remoteMcp: false })), []);
  assert.deepEqual(await registered(caps({})), []);
  assert.deepEqual(await registered(null), []);
});

test('switched on: the section takes its place on the MCP page', async () => {
  assert.equal((await registered(caps({ remoteMcp: true }))).length, 1);
});
