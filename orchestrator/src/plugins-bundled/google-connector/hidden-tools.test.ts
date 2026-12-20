/**
 * The Google tools a mission does not see (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §1, §5).
 *
 * Proved: `create_filter` and Drive's comment tools are hidden at every level,
 * a read-only account hides every writing tool, a higher level shows more, a
 * tool of the table is never hidden at or below its level, and the rules a
 * launch gets name the server by its id (the key a CLI knows it by), for
 * Google's servers only.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { missionToolRules } from '../../agent.js';
import { dbApi } from '../../db.js';
import { agentConfig } from '../../paths.js';
import { resolveMasterKey } from '../../secrets/key.js';
import { registerGoogleMcpCredentials, type GoogleMcpCredentials } from '../../mcp-google.js';
import { getMcp, googleHiddenToolRules, refreshToolsCacheFromInit, upsertMcp } from '../../mcp.js';
import { clearGoogleAccountsForTests, saveGoogleConsent } from './accounts.js';
import { resetGoogleAgentClientForTests } from './client.js';
import { googleMcpProvider, googleServerId, syncGoogleMcpServers } from './servers.js';
import { resetGoogleMcpVariantsForTests } from './servers.js';
import { toolsHiddenAtLevel } from './tools.js';

resolveMasterKey({ keyring: null });

process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = '1234-devclient.apps.googleusercontent.com';
process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = 'GOCSPX-not-a-real-secret';
resetGoogleAgentClientForTests();

const A ='https://www.googleapis.com/auth/';

test('create_filter and Drive comment tools are hidden at every level', () => {
  for (const level of ['none', 'read', 'draft', 'organize'] as const) {
    assert.ok(toolsHiddenAtLevel('gmail', level).includes('create_filter'), `gmail ${level}`);
    for (const tool of ['add_comment_reply', 'resolve_comment_thread']) {
      assert.ok(toolsHiddenAtLevel('drive', level).includes(tool), `drive ${level} ${tool}`);
    }
  }
});

test('a read-only level hides every writing tool and shows the reading ones', () => {
  const gmail = toolsHiddenAtLevel('gmail', 'read');
  for (const tool of ['create_draft', 'update_draft', 'send_message', 'reply', 'forward', 'create_label', 'update_label']) {
    assert.ok(gmail.includes(tool), `gmail read hides ${tool}`);
  }
  for (const tool of ['search_threads', 'get_thread', 'list_labels', 'list_drafts']) {
    assert.equal(gmail.includes(tool), false, `gmail read keeps ${tool}`);
  }
  const calendar = toolsHiddenAtLevel('calendar', 'read');
  for (const tool of ['create_event', 'update_event', 'delete_event', 'respond_to_event']) assert.ok(calendar.includes(tool), tool);
  assert.equal(calendar.includes('list_events'), false);
  const drive = toolsHiddenAtLevel('drive', 'read');
  for (const tool of ['create_file', 'update_file', 'trash_file', 'share_file']) assert.ok(drive.includes(tool), tool);
  assert.equal(drive.includes('search_files'), false);
});

test('a higher level shows what the lower one hid', () => {
  const draft = toolsHiddenAtLevel('gmail', 'draft');
  assert.equal(draft.includes('create_draft'), false);
  assert.ok(draft.includes('create_label'), 'organizing is above drafting');
  const organize = toolsHiddenAtLevel('gmail', 'organize');
  assert.deepEqual(organize, ['create_filter'], 'only what no scope serves is left');
  assert.deepEqual(toolsHiddenAtLevel('calendar', 'draft'), [], 'calendar has nothing above draft');
});

test('a launch hides the tools above the account\'s level, by server id, for Google servers only', () => {
  clearGoogleAccountsForTests();
  const reader = saveGoogleConsent({
    identity: { sub: 'reader-1', email: 'reader@example.com' },
    tokens: {
      access_token: 'access-0123456789', token_type: 'Bearer', refresh_token: 'refresh-0123456789',
      expires_at: Date.now() + 3600_000,
      scope: `openid ${A}userinfo.email ${A}gmail.readonly ${A}calendar.calendarlist.readonly ${A}calendar.events.freebusy ${A}calendar.events.readonly`,
    },
    levels: { gmail: 'organize', calendar: 'draft', drive: 'read' },
    requestedScopes: [],
    connectedBy: null,
  });
  syncGoogleMcpServers();
  const unregister = registerGoogleMcpCredentials(googleMcpProvider);
  try {
    const gmail = googleServerId(reader.id, 'gmail');
    const calendar = googleServerId(reader.id, 'calendar');
    upsertMcp({ id: 'plain-http', transport: { type: 'http', url: 'https://example.com/mcp' } });
    const rules = googleHiddenToolRules([gmail, calendar, 'plain-http', 'not-a-server']);
    assert.ok(rules.includes(`mcp__${gmail}__create_draft`), 'read-only Gmail: no drafting');
    assert.ok(rules.includes(`mcp__${gmail}__send_message`));
    assert.ok(rules.includes(`mcp__${gmail}__create_filter`));
    assert.ok(rules.includes(`mcp__${calendar}__create_event`), 'read-only Calendar: no writing');
    assert.equal(rules.includes(`mcp__${gmail}__search_threads`), false, 'reading stays');
    assert.equal(rules.includes(`mcp__${calendar}__list_events`), false);
    assert.equal(rules.some((r) => r.includes('plain-http')), false, 'a server that is not Google\'s is left alone');
    assert.deepEqual(googleHiddenToolRules([]), []);
  } finally {
    unregister();
  }
  assert.deepEqual(googleHiddenToolRules([googleServerId(reader.id, 'gmail')]), [], 'connector off: nothing to hide');
});

const readerConsent = (sub: string) => saveGoogleConsent({
  identity: { sub, email: `${sub}@example.com` },
  tokens: {
    access_token: 'access-0123456789', token_type: 'Bearer', refresh_token: 'refresh-0123456789',
    expires_at: Date.now() + 3600_000,
    scope: `openid ${A}userinfo.email ${A}gmail.readonly`,
  },
  levels: { gmail: 'read', calendar: 'none', drive: 'none' },
  requestedScopes: [],
  connectedBy: null,
});

/** A `system:init` payload as the CLI writes it: the tools of one server, as `mcp__<key>__<tool>`. */
const initOf = (serverId: string, tools: string[]) => ({
  tools: tools.map((t) => `mcp__${serverId}__${t}`),
  mcp_servers: [{ name: serverId, status: 'connected' }],
});

test('a tool Google added, that the table lacks, is hidden once a mission has seen it', () => {
  assert.equal(toolsHiddenAtLevel('gmail', 'organize').includes('brand_new_tool'), false, 'unseen: nothing to name');
  assert.ok(toolsHiddenAtLevel('gmail', 'organize', ['search_threads', 'brand_new_tool']).includes('brand_new_tool'));
  assert.equal(toolsHiddenAtLevel('gmail', 'organize', ['search_threads']).includes('search_threads'), false, 'a known tool follows its level');
});

test('an unknown tool is hidden from the next launch, warned once, and stays hidden', () => {
  clearGoogleAccountsForTests();
  resetGoogleMcpVariantsForTests();
  const account = readerConsent('unknown-1');
  syncGoogleMcpServers();
  const id = googleServerId(account.id, 'gmail');
  const unregister = registerGoogleMcpCredentials(googleMcpProvider);
  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
  try {
    // First mission: Google lists a tool the table does not know.
    refreshToolsCacheFromInit(initOf(id, ['search_threads', 'brand_new_tool']), 'm-unknown-1');
    const rules = googleHiddenToolRules([id]);
    assert.ok(rules.includes(`mcp__${id}__brand_new_tool`), 'hidden at the next launch');
    assert.equal(rules.includes(`mcp__${id}__search_threads`), false);
    googleHiddenToolRules([id]);
    assert.equal(warnings.filter((w) => w.includes('brand_new_tool')).length, 1, 'said once');
    // The next mission no longer lists it (it was hidden): it must stay hidden.
    refreshToolsCacheFromInit(initOf(id, ['search_threads']), 'm-unknown-2');
    assert.ok(googleHiddenToolRules([id]).includes(`mcp__${id}__brand_new_tool`));
  } finally {
    console.warn = warn;
    unregister();
  }
});

test('the tools cache is kept per variant: v1\'s list does not stand for v1self\'s', () => {
  clearGoogleAccountsForTests();
  const account = readerConsent('variant-1');
  syncGoogleMcpServers();
  const id = googleServerId(account.id, 'gmail');
  const unregister = registerGoogleMcpCredentials({
    ...googleMcpProvider,
    variantOf: (missionId) => (missionId === 'm-v1' ? 'v1' : 'v1self'),
  } satisfies GoogleMcpCredentials);
  try {
    refreshToolsCacheFromInit(initOf(id, ['search_threads', 'get_thread', 'reply']), 'm-v1');
    let server = getMcp(id)!;
    assert.deepEqual(server.tools_cache, undefined, 'only v1 known: nothing passed off as the narrower list');
    assert.deepEqual(JSON.parse(JSON.stringify(server)).tools_cache_by_variant.v1, ['get_thread', 'reply', 'search_threads']);
    refreshToolsCacheFromInit(initOf(id, ['search_threads', 'get_thread']), 'm-self');
    server = getMcp(id)!;
    assert.deepEqual(server.tools_cache, ['get_thread', 'search_threads']);
    // A later v1 mission leaves the v1self list as it is.
    refreshToolsCacheFromInit(initOf(id, ['search_threads', 'get_thread', 'reply', 'forward']), 'm-v1');
    server = getMcp(id)!;
    assert.deepEqual(server.tools_cache, ['get_thread', 'search_threads']);
    const variants = JSON.parse(JSON.stringify(server)).tools_cache_by_variant;
    assert.deepEqual(variants.v1self, ['get_thread', 'search_threads']);
    assert.deepEqual(variants.v1, ['forward', 'get_thread', 'reply', 'search_threads']);
    // Without a mission the variant is unknown: the cache is not touched.
    refreshToolsCacheFromInit(initOf(id, ['only_this']));
    assert.deepEqual(getMcp(id)!.tools_cache, ['get_thread', 'search_threads']);
  } finally {
    unregister();
  }
});

test('an ACP mission\'s tool rules carry the hidden Google tools, for the servers it runs with', () => {
  clearGoogleAccountsForTests();
  resetGoogleMcpVariantsForTests();
  const account = readerConsent('acp-1');
  syncGoogleMcpServers();
  const id = googleServerId(account.id, 'gmail');
  mkdirSync(dirname(agentConfig('acp-agent')), { recursive: true });
  writeFileSync(agentConfig('acp-agent'), JSON.stringify({ backend: 'claude', mcp_servers: [], disallowed_tools: ['Bash'] }));
  dbApi.createMission('m-acp', 'acp-agent', 'task', { channel: 'chat' });
  const unregister = registerGoogleMcpCredentials(googleMcpProvider);
  try {
    assert.deepEqual(missionToolRules('m-acp', 'acp-agent').disallowed, ['Bash'], 'no Google server: nothing added');
    dbApi.setMissionMcpOverride('m-acp', [id]);
    const { disallowed } = missionToolRules('m-acp', 'acp-agent');
    assert.ok(disallowed.includes('Bash'), 'the agent\'s own rules stay');
    assert.ok(disallowed.includes(`mcp__${id}__create_draft`), 'above the granted level');
    assert.ok(disallowed.includes(`mcp__${id}__create_filter`), 'never served');
    assert.equal(disallowed.includes(`mcp__${id}__search_threads`), false);
  } finally {
    unregister();
  }
  assert.deepEqual(missionToolRules('m-acp', 'acp-agent').disallowed, ['Bash'], 'connector off: nothing to hide');
});
