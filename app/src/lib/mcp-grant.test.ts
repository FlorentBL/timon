import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpGiven, toggledMcp, type GrantServer } from './mcp-grant';

const own: GrantServer = { id: 'files', transport_type: 'stdio' };
const everyone: GrantServer = { id: 'docs', transport_type: 'http', scope: 'all' };

test('a server of all of Timon is on until the agent is excluded', () => {
  assert.equal(mcpGiven(everyone, {}), true);
  assert.deepEqual(toggledMcp(everyone, {}), { excluded_mcp_servers: ['docs'] });
  assert.equal(mcpGiven(everyone, { excluded_mcp_servers: ['docs'] }), false);
  assert.deepEqual(toggledMcp(everyone, { excluded_mcp_servers: ['docs', 'x'] }), { excluded_mcp_servers: ['x'] });
});

test('giving a server to one agent lifts an exclusion that would win', () => {
  assert.deepEqual(toggledMcp(own, {}), { mcp_servers: ['files'] });
  assert.deepEqual(toggledMcp(own, { mcp_servers: ['files'] }), { mcp_servers: [] });
  const excluded = { mcp_servers: ['files'], excluded_mcp_servers: ['files'] };
  assert.equal(mcpGiven(own, excluded), false);
  assert.deepEqual(toggledMcp(own, excluded), { mcp_servers: ['files'], excluded_mcp_servers: [] });
});
