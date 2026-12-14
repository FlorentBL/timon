/**
 * The address the MCP page shows: the web app's tailnet name first, the
 * daemon's own next, nothing when neither is published and no public URL is
 * configured. Read off `tailscale serve` handlers, never guessed.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-remote-mcp-address-'));

const { config } = await import('../config/load.js');
const { mcpAddress } = await import('./address.js');

const cfg = config();
const appPort = cfg.app.listen.port;
const daemonPort = cfg.daemon.listen.port;

test('nothing published: no address, but the local one for a client on this machine', () => {
  const out = mcpAddress([]);
  assert.equal(out.url, null);
  assert.equal(out.source, null);
  assert.equal(out.localUrl, `http://127.0.0.1:${daemonPort}/mcp`);
});

test("the web app's tailnet address wins over the daemon's", () => {
  const out = mcpAddress([
    { host: 'box.tail1.ts.net:8443', target: `http://127.0.0.1:${daemonPort}` },
    { host: 'box.tail1.ts.net:443', target: `http://127.0.0.1:${appPort}` },
  ]);
  assert.deepEqual([out.url, out.source], ['https://box.tail1.ts.net/mcp', 'tailnet']);
});

test("the daemon's tailnet address when only it is published", () => {
  const out = mcpAddress([{ host: 'box.tail1.ts.net:8443', target: `http://127.0.0.1:${daemonPort}` }]);
  assert.equal(out.url, 'https://box.tail1.ts.net:8443/mcp');
});

test('a path handler or a handler to another port is not an address', () => {
  const out = mcpAddress([
    { host: 'box.tail1.ts.net:8443/hook', target: `http://127.0.0.1:${daemonPort}` },
    { host: 'box.tail1.ts.net:443', target: 'http://127.0.0.1:1' },
  ]);
  assert.equal(out.url, null);
});
