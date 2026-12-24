/**
 * `ctx.google` as the connector implements it, against a local stand-in for
 * Google's MCP servers (Streamable HTTP, JSON and event-stream answers).
 *
 * What a plugin sees (only granted accounts, only the caller's), what it may
 * call (declared ∩ granted to it ∩ granted by Google, per tool level), the
 * token kept in the daemon, the result marked as Google content, the touch
 * ledger, the endpoint gate, and the confirmation invariants: decline at once
 * with nobody to ask, accept only from a person's request on this very id.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { db, dbApi } from '../../db.js';
import { resolveMasterKey } from '../../secrets/key.js';
import { googleTouches } from '../../google-content.js';
import {
  PluginGoogleError, subscribePluginGoogleEvent, type GoogleCallerScope,
} from '../../plugins/google-facade.js';
import type {
  PluginGoogleAccountChangedEvent, PluginGoogleElicitation, PluginGoogleScope,
} from '../../plugins/sdk-contract/google.js';
import { accountId, clearGoogleAccountsForTests, getGoogleAccount, saveGoogleConsent } from './accounts.js';
import { resetGoogleAgentClientForTests } from './client.js';
import { pendingPluginGoogleElicitationsForTests } from './elicitations.js';
import { emitGoogleAccountChanged } from './events.js';
import {
  googlePluginApi, relayGoogleEventsToPlugins, setGoogleMcpBaseForTests, withdrawGooglePluginGrant,
} from './plugin-api.js';
import { addGooglePluginGrant, getGooglePluginGrant, listGooglePluginGrants } from './plugin-grants.js';
import { NO_LEVELS } from './scopes.js';

resolveMasterKey({ keyring: null });
process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = '1234-devclient.apps.googleusercontent.com';
process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = 'GOCSPX-not-a-real-secret';
resetGoogleAgentClientForTests();

const A = 'https://www.googleapis.com/auth/';
const TMAIL: PluginGoogleScope[] = ['gmail.readonly', 'gmail.compose', 'gmail.modify'];

/** Google's token endpoint, for the refresh after a 401. */
let refreshAnswer: () => Response = () => Response.json({ access_token: 'at-new', expires_in: 3600, token_type: 'Bearer' });
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url === 'https://oauth2.googleapis.com/token') return refreshAnswer();
  return realFetch(input, init);
};

type Seen = { path: string; auth: string | undefined; body: Record<string, unknown> };
const seen: Seen[] = [];
/** Tokens the fake server refuses with a 401. */
const refused = new Set<string>();
let insufficient = false;
/** The answer the fake server got to its last elicitation. */
let elicitationAnswer: unknown = null;
const waiting = new Map<number, (result: unknown) => void>();

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = '';
  for await (const chunk of req) text += String(chunk);
  return text ? JSON.parse(text) as Record<string, unknown> : {};
}

function sse(res: ServerResponse, messages: unknown[]): void {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const m of messages) res.write(`event: message\ndata: ${JSON.stringify(m)}\n\n`);
}

const server = createServer((req, res) => {
  void (async () => {
    if (req.method === 'DELETE') { res.writeHead(204).end(); return; }
    const body = await readBody(req);
    const auth = req.headers.authorization;
    seen.push({ path: req.url ?? '', auth, body });
    if (auth && refused.has(auth.replace(/^Bearer /, ''))) { res.writeHead(401).end(); return; }
    if (insufficient) {
      res.writeHead(403, { 'www-authenticate': 'Bearer error="insufficient_scope", scope="https://www.googleapis.com/auth/gmail.modify"' }).end();
      return;
    }
    // The client's answer to a request this server made.
    if (body.method === undefined && typeof body.id === 'number' && waiting.has(body.id)) {
      waiting.get(body.id)!(body.result);
      waiting.delete(body.id);
      res.writeHead(202).end();
      return;
    }
    if (body.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake' } } }));
      return;
    }
    if (body.method === 'notifications/initialized') { res.writeHead(202).end(); return; }
    if (body.method !== 'tools/call') { res.writeHead(400).end(); return; }
    const params = body.params as { name: string; arguments: Record<string, unknown> };
    const result = (text: string) => ({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text }] } });
    if (params.name === 'search_threads') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result(`threads for ${String(params.arguments.query)}`)));
      return;
    }
    if (params.name === 'get_thread') {
      sse(res, [{ jsonrpc: '2.0', method: 'notifications/progress', params: {} }, result('a thread')]);
      res.end();
      return;
    }
    if (params.name === 'unknown_thing') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'Unknown tool: secret detail' } }));
      return;
    }
    if (params.name === 'send_message') {
      // Google asks the person to confirm, then answers with what it was told.
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const askId = 900;
      const answered = new Promise<unknown>((resolve) => waiting.set(askId, resolve));
      res.write(`data: ${JSON.stringify({
        jsonrpc: '2.0', id: askId, method: 'elicitation/create',
        params: { message: 'Send to paul@example.com?', requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean' } }, required: ['confirm'] } },
      })}\n\n`);
      elicitationAnswer = await answered;
      const action = (elicitationAnswer as { action: string }).action;
      res.write(`data: ${JSON.stringify(result(`send: ${action}`))}\n\n`);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(result('ok')));
  })();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
setGoogleMcpBaseForTests(() => base);
test.after(() => { server.close(); globalThis.fetch = realFetch; setGoogleMcpBaseForTests(null); });

const owner = randomUUID();
const stranger = randomUUID();

function connect(sub: string, scopes: string[], opts: { connectedBy?: string | null; accessToken?: string } = {}) {
  return saveGoogleConsent({
    identity: { sub, email: `${sub}@example.com` },
    tokens: {
      access_token: opts.accessToken ?? `at-${sub}`, refresh_token: `rt-${sub}`, token_type: 'Bearer',
      expires_at: Date.now() + 3600_000, scope: ['openid', `${A}userinfo.email`, ...scopes.map((s) => A + s)].join(' '),
    },
    levels: NO_LEVELS,
    requestedScopes: [],
    connectedBy: opts.connectedBy === undefined ? owner : opts.connectedBy,
  });
}

function scopeOf(over: Partial<GoogleCallerScope> = {}): GoogleCallerScope {
  return { pluginId: 'tmail', pluginLabel: 'Tmail', declared: TMAIL, ownerUserId: null, person: false, ...over };
}

function reset(): void {
  clearGoogleAccountsForTests();
  for (const g of listGooglePluginGrants()) withdrawGooglePluginGrant(g.account, g.plugin);
  seen.length = 0;
  refused.clear();
  insufficient = false;
}

async function rejects(p: Promise<unknown>, code: string): Promise<PluginGoogleError> {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof PluginGoogleError, String(err));
    assert.equal(err.code, code, err.message);
    return err;
  }
  assert.fail(`expected ${code}`);
}

test('a plugin sees only the accounts granted to it, and its usable scopes', async () => {
  reset();
  const rom = connect('rom', ['gmail.readonly', 'gmail.compose', 'gmail.modify', 'drive.readonly']);
  connect('paul', ['gmail.readonly']);
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`, `${A}gmail.compose`, `${A}gmail.modify`], owner);
  const google = googlePluginApi.open(scopeOf());
  const list = await google.accounts();
  assert.equal(list.length, 1, 'paul never granted to tmail: unknown to it');
  assert.equal(list[0]!.email, 'rom@example.com');
  assert.deepEqual(list[0]!.scopes, ['gmail.compose', 'gmail.modify', 'gmail.readonly']);
  assert.deepEqual(list[0]!.grantedScopes, ['drive.readonly', 'gmail.compose', 'gmail.modify', 'gmail.readonly']);
  assert.deepEqual(list[0]!.services, ['gmail'], 'drive granted by Google but not to the plugin');
  assert.equal((await google.account('ROM@example.com'))?.id, rom.id);
  assert.equal(await google.account('paul@example.com'), undefined);
  assert.equal(JSON.stringify(list).includes('at-rom'), false);

  // In a request, only the accounts the caller connected.
  assert.equal((await googlePluginApi.open(scopeOf({ ownerUserId: stranger, person: true })).accounts()).length, 0);
  assert.equal((await googlePluginApi.open(scopeOf({ ownerUserId: owner, person: true })).accounts()).length, 1);
});

test('requestScopes hands out Timon\'s confirmation page, never Google\'s, and only declared scopes', async () => {
  reset();
  const google = googlePluginApi.open(scopeOf());
  const first = await google.requestScopes({ email: 'rom@example.com' });
  assert.match(String(first.url), /^\/connectors\/google\?consent=[A-Za-z0-9_-]{22}$/);
  assert.equal(first.account, null);
  const again = await google.requestScopes({ email: 'rom@example.com', scopes: [...TMAIL].reverse() });
  assert.equal(again.url, first.url, 'the same request comes back');
  await rejects(google.requestScopes({ scopes: ['drive.readonly'] }), 'forbidden');
  await rejects(google.requestScopes({ scopes: ['mail.google.com/' as PluginGoogleScope] }), 'invalid');
  assert.equal(getGooglePluginGrant(accountId('rom'), 'tmail'), null, 'no grant without the person\'s click');

  const rom = connect('rom', ['gmail.readonly', 'gmail.compose', 'gmail.modify']);
  addGooglePluginGrant(rom.id, 'tmail', TMAIL.map((s) => A + s), owner);
  const done = await google.requestScopes({ email: 'rom@example.com' });
  assert.equal(done.url, null, 'already granted: nothing to do');
  assert.equal(done.account?.id, rom.id);
});

test('callTool: the token stays here, the result is marked Google content, the ledger notes the plugin', async () => {
  reset();
  const rom = connect('rom', ['gmail.readonly']);
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`], owner);
  const google = googlePluginApi.open(scopeOf());
  const before = Date.now();
  const r = await google.callTool({ account: rom.id, server: 'gmail', tool: 'search_threads', args: { query: 'from:paul' } });
  assert.deepEqual(r.content, [{ type: 'text', text: 'threads for from:paul' }]);
  assert.equal(r.isError, false);
  assert.equal(r.source, 'google');
  assert.equal(r.account, rom.id);
  assert.ok(r.expires_at >= before + 30 * 86_400_000 - 1000 && r.expires_at <= Date.now() + 30 * 86_400_000);
  assert.ok(seen.every((s) => s.path === '/mcp/v1self'), 'v1self by default');
  assert.ok(seen.every((s) => s.auth === 'Bearer at-rom'));
  assert.ok(googleTouches(rom.id).some((t) => t.holder === 'plugin:tmail'));

  const streamed = await google.callTool({ account: rom.id, server: 'gmail', tool: 'get_thread', args: { id: 't1' } });
  assert.deepEqual(streamed.content, [{ type: 'text', text: 'a thread' }]);

  const err = await rejects(google.callTool({ account: rom.id, server: 'gmail', tool: 'list_labels', args: {}, missionId: 'nope' }), 'invalid');
  assert.match(err.message, /mission/);
});

test('callTool refuses what the plugin may not do, before Google is called', async () => {
  reset();
  const rom = connect('rom', ['gmail.readonly', 'gmail.compose']);
  connect('paul', ['gmail.readonly']);
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`], owner);
  const google = googlePluginApi.open(scopeOf());
  await rejects(google.callTool({ account: accountId('paul'), server: 'gmail', tool: 'search_threads' }), 'not_connected');
  await rejects(google.callTool({ account: rom.id, server: 'gmail', tool: 'create_filter' }), 'tool_not_allowed');
  await rejects(google.callTool({ account: rom.id, server: 'gmail', tool: 'send_message' }), 'tool_not_allowed');
  await rejects(google.callTool({ account: rom.id, server: 'drive', tool: 'search_files' }), 'forbidden');
  await rejects(google.callTool({ account: rom.id, server: 'gmail', tool: '../admin' }), 'invalid');
  const missing = await rejects(google.callTool({ account: rom.id, server: 'gmail', tool: 'create_draft' }), 'scope_missing');
  assert.deepEqual(missing.details.missing, ['gmail.compose']);
  assert.match(String(missing.details.consentUrl), /^\/connectors\/google\?consent=/);
  // A tool missing from Timon's table needs the service's highest level.
  await rejects(google.callTool({ account: rom.id, server: 'gmail', tool: 'archive_thread' }), 'scope_missing');
  assert.equal(seen.length, 0, 'Google never called');
});

test('endpoint v1 needs someone to ask', async () => {
  reset();
  const rom = connect('rom', ['gmail.readonly', 'gmail.compose']);
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`, `${A}gmail.compose`], owner);
  const person = googlePluginApi.open(scopeOf({ ownerUserId: owner, person: true }));
  await rejects(googlePluginApi.open(scopeOf()).callTool({ account: rom.id, server: 'gmail', endpoint: 'v1', tool: 'send_message' }), 'elicitation_unavailable');
  const autonomous = randomUUID();
  dbApi.createMission(autonomous, 'agent', 'test', undefined, owner);
  db.prepare('UPDATE missions SET source_channel = ? WHERE id = ?').run('routine', autonomous);
  await rejects(person.callTool({ account: rom.id, server: 'gmail', endpoint: 'v1', tool: 'send_message', missionId: autonomous }), 'elicitation_unavailable');
  assert.equal(seen.length, 0);
});

test('a confirmation with nobody to show it is declined at once', async () => {
  reset();
  const rom = connect('rom', ['gmail.readonly', 'gmail.compose']);
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`, `${A}gmail.compose`], owner);
  const person = googlePluginApi.open(scopeOf({ ownerUserId: owner, person: true }));
  const r = await person.callTool({ account: rom.id, server: 'gmail', endpoint: 'v1', tool: 'send_message', args: {} });
  assert.deepEqual(r.content, [{ type: 'text', text: 'send: decline' }]);
  assert.ok(seen.some((s) => s.path === '/mcp/v1'));
  assert.equal(pendingPluginGoogleElicitationsForTests().length, 0);
});

test('accept only from a person\'s request naming this confirmation; the handler\'s word counts for nothing', async () => {
  reset();
  const rom = connect('rom', ['gmail.readonly', 'gmail.compose']);
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`, `${A}gmail.compose`], owner);
  const person = googlePluginApi.open(scopeOf({ ownerUserId: owner, person: true }));
  let shown: PluginGoogleElicitation | null = null;
  const call = person.callTool({
    account: rom.id, server: 'gmail', endpoint: 'v1', tool: 'send_message', args: {},
    // A handler that claims to accept: ignored.
    onElicitation: (request) => { shown = request; return { action: 'accept' } as unknown as void; },
  });
  while (!shown) await new Promise((r) => setTimeout(r, 5));
  const request = shown as PluginGoogleElicitation;
  assert.equal(request.message, 'Send to paul@example.com?');
  assert.equal(request.tool, 'send_message');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(elicitationAnswer === null || (elicitationAnswer as { action?: string }).action !== 'accept', true);

  // A job, a token, another account, another plugin, an unknown id: no accept.
  assert.equal(await googlePluginApi.open(scopeOf()).answerElicitation(request.id, { action: 'accept', content: { confirm: true } }), false);
  assert.equal(await googlePluginApi.open(scopeOf({ ownerUserId: owner, person: false })).answerElicitation(request.id, { action: 'accept', content: { confirm: true } }), false);
  assert.equal(await googlePluginApi.open(scopeOf({ ownerUserId: stranger, person: true })).answerElicitation(request.id, { action: 'accept', content: { confirm: true } }), false);
  assert.equal(await googlePluginApi.open(scopeOf({ pluginId: 'other', ownerUserId: owner, person: true })).answerElicitation(request.id, { action: 'accept' }), false);
  assert.equal(await person.answerElicitation('not-an-id', { action: 'accept' }), false);
  // A field the form did not ask for: refused, still open.
  assert.equal(await person.answerElicitation(request.id, { action: 'accept', content: { bcc: 'x' } }), false);
  assert.equal(pendingPluginGoogleElicitationsForTests().length, 1);

  assert.equal(await person.answerElicitation(request.id, { action: 'accept', content: { confirm: true } }), true);
  const r = await call;
  assert.deepEqual(r.content, [{ type: 'text', text: 'send: accept' }]);
  assert.deepEqual(elicitationAnswer, { action: 'accept', content: { confirm: true } });
  assert.equal(await person.answerElicitation(request.id, { action: 'accept' }), false, 'used once');
});

/** A chat mission: a person is in front of it, so a job of the plugin may follow it on `v1`. */
function attendedMission(): string {
  const id = randomUUID();
  dbApi.createMission(id, 'agent', 'send the quote', { channel: 'chat' }, owner);
  return id;
}

test('v1 on a followed chat mission: a job reaches Google and the ledger notes the mission', async () => {
  reset();
  const rom = connect('rom', ['gmail.readonly', 'gmail.compose']);
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`, `${A}gmail.compose`], owner);
  const missionId = attendedMission();
  const job = googlePluginApi.open(scopeOf());
  // No handler to show the question: declined at once, Google still finishes the call.
  const r = await job.callTool({ account: rom.id, server: 'gmail', endpoint: 'v1', tool: 'send_message', args: {}, missionId });
  assert.deepEqual(r.content, [{ type: 'text', text: 'send: decline' }]);
  assert.ok(seen.some((s) => s.path === '/mcp/v1' && s.auth === 'Bearer at-rom'));
  assert.ok(googleTouches(rom.id).some((t) => t.holder === `mission:${missionId}`));
  assert.equal(pendingPluginGoogleElicitationsForTests().length, 0);
});

test('v1 on a followed chat mission: a job cannot accept, the person can, and a decline needs no person', async () => {
  reset();
  const rom = connect('rom', ['gmail.readonly', 'gmail.compose']);
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`, `${A}gmail.compose`], owner);
  const job = googlePluginApi.open(scopeOf({ ownerUserId: owner }));
  const person = googlePluginApi.open(scopeOf({ ownerUserId: owner, person: true }));
  const ask = async (): Promise<{ call: Promise<{ content: readonly unknown[] }>; id: string }> => {
    let shown: PluginGoogleElicitation | null = null;
    const call = job.callTool({
      account: rom.id, server: 'gmail', endpoint: 'v1', tool: 'send_message', args: {}, missionId: attendedMission(),
      onElicitation: (request) => { shown = request; },
    });
    while (!shown) await new Promise((r) => setTimeout(r, 5));
    return { call, id: (shown as PluginGoogleElicitation).id };
  };

  // Accept: refused for a job, even the owner's, and the confirmation stays open.
  const first = await ask();
  assert.equal(await job.answerElicitation(first.id, { action: 'accept', content: { confirm: true } }), false);
  assert.equal(pendingPluginGoogleElicitationsForTests().length, 1);
  // Accept by a person on this very id: Google finishes with it.
  assert.equal(await person.answerElicitation(first.id, { action: 'accept', content: { confirm: true } }), true);
  assert.deepEqual((await first.call).content, [{ type: 'text', text: 'send: accept' }]);

  // Decline: taken from the job, with no person behind the request.
  const second = await ask();
  assert.equal(await job.answerElicitation(second.id, { action: 'decline' }), true);
  assert.deepEqual((await second.call).content, [{ type: 'text', text: 'send: decline' }]);
  assert.equal(pendingPluginGoogleElicitationsForTests().length, 0);
});

test('a refused token is refreshed once; refused again, the account must be reconnected', async () => {
  reset();
  const rom = connect('rom', ['gmail.readonly'], { accessToken: 'at-old' });
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`], owner);
  const google = googlePluginApi.open(scopeOf());
  refused.add('at-old');
  const r = await google.callTool({ account: rom.id, server: 'gmail', tool: 'search_threads', args: { query: 'x' } });
  assert.equal(r.isError, false);
  assert.ok(seen.some((s) => s.auth === 'Bearer at-new'));

  refused.add('at-new');
  refreshAnswer = () => Response.json({ access_token: 'at-new', expires_in: 3600, token_type: 'Bearer' });
  await rejects(google.callTool({ account: rom.id, server: 'gmail', tool: 'search_threads' }), 'reconnect_required');
  assert.equal(getGoogleAccount(rom.id)?.state, 'reconnect_required');
  await rejects(google.callTool({ account: rom.id, server: 'gmail', tool: 'search_threads' }), 'reconnect_required');
});

test('Google\'s own refusals come back typed, without its words', async () => {
  reset();
  const rom = connect('rom', ['gmail.readonly', 'gmail.compose', 'gmail.modify']);
  addGooglePluginGrant(rom.id, 'tmail', TMAIL.map((s) => A + s), owner);
  const google = googlePluginApi.open(scopeOf());
  const rpc = await rejects(google.callTool({ account: rom.id, server: 'gmail', tool: 'unknown_thing' }), 'invalid');
  assert.equal(rpc.message.includes('secret detail'), false);
  insufficient = true;
  const scope = await rejects(google.callTool({ account: rom.id, server: 'gmail', tool: 'search_threads' }), 'scope_missing');
  assert.match(String(scope.details.consentUrl), /^\/connectors\/google\?consent=/);
});

test('account events reach the plugins granted the account only; removed drops the grants', async () => {
  reset();
  const off = relayGoogleEventsToPlugins();
  const rom = connect('rom', ['gmail.readonly']);
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`], owner);
  const got: Record<string, PluginGoogleAccountChangedEvent[]> = { tmail: [], other: [] };
  const offs = ['tmail', 'other'].map((p) => subscribePluginGoogleEvent(p, 'google.account.changed', (ev) => { got[p]!.push(ev); }));
  emitGoogleAccountChanged({ account: rom.id, change: 'reconnect_required' });
  emitGoogleAccountChanged({ account: rom.id, change: 'removed' });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(got.tmail!.map((e) => e.change), ['reconnect_required', 'removed']);
  assert.equal(got.other!.length, 0);
  assert.equal(getGooglePluginGrant(rom.id, 'tmail'), null);

  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`], owner);
  assert.equal(withdrawGooglePluginGrant(rom.id, 'tmail'), true);
  await new Promise((r) => setImmediate(r));
  assert.equal(got.tmail!.at(-1)?.change, 'removed');
  for (const o of offs) o();
  off();
});

test('no Google client in this install: ctx.google is off, as with the module switched off', async () => {
  const id = process.env.TIMON_GOOGLE_AGENT_CLIENT_ID;
  const secret = process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET;
  delete process.env.TIMON_GOOGLE_AGENT_CLIENT_ID;
  delete process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET;
  resetGoogleAgentClientForTests();
  try {
    const google = googlePluginApi.open(scopeOf());
    const off = await rejects(google.accounts(), 'unavailable');
    assert.match(off.message, /not running on this Timon/);
    await rejects(google.account('rom@example.com'), 'unavailable');
    await rejects(google.requestScopes({ scopes: ['gmail.readonly'] }), 'unavailable');
    await rejects(google.callTool({ account: 'ffffffffffffffff', server: 'gmail', endpoint: 'v1self', tool: 'search_threads' }), 'unavailable');
    await rejects(google.answerElicitation('x', { action: 'cancel' }), 'unavailable');
  } finally {
    process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = id;
    process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = secret;
    resetGoogleAgentClientForTests();
  }
});
