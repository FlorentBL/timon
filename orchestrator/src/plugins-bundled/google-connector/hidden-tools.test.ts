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
import { resolveMasterKey } from '../../secrets/key.js';
import { registerGoogleMcpCredentials } from '../../mcp-google.js';
import { googleHiddenToolRules, upsertMcp } from '../../mcp.js';
import { clearGoogleAccountsForTests, saveGoogleConsent } from './accounts.js';
import { resetGoogleAgentClientForTests } from './client.js';
import { googleMcpProvider, googleServerId, syncGoogleMcpServers } from './servers.js';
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
