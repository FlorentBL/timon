/**
 * Disconnecting a Google account and the 30-day retention, end to end on a
 * real database: Google revokes (token in the body, never the URL), the
 * account, its servers and the agents' links go, the content agents read is
 * erased in the events, the trace and the agent's archive while the rest of
 * the conversation stays, the summary, raw facts, CLI session files and
 * scratch derived from it go, plugins hear `removed`. A revocation Google
 * cannot be reached for does not hold the purge back and is retried; a
 * running mission keeps its files until it stops.
 */
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import '../../../tests/helpers/claude-provider.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { db, dbApi } from '../../db.js';
import { resolveMasterKey } from '../../secrets/key.js';
import { isSealed } from '../../secrets/box.js';
import { TIMON_HOME, agentLog } from '../../paths.js';
import { missionTmpDir } from '../../host/isolation.js';
import { getMcp, putGoogleMcpServer, upsertMcp } from '../../mcp.js';
import { loadConfig, patchAgentConfig, upsertAgent } from '../../agent.js';
import {
  GOOGLE_CONTENT_EXPIRED, googleTouches, markGoogleToolResults, noteGoogleToolUses, noteGoogleTouch,
  registerGoogleAccountList, registerGoogleAccountResolver, resetGoogleContentForTests,
} from '../../google-content.js';
import {
  accountId, clearGoogleAccountsForTests, GOOGLE_ACCOUNTS_STORE, listGoogleAccounts, saveGoogleConsent,
} from './accounts.js';
import { resetGoogleAgentClientForTests } from './client.js';
import { disconnectGoogleAccount } from './disconnect.js';
import {
  GOOGLE_REVOKE_ENDPOINT, resetGoogleRevocationsForTests, retryGoogleRevocations, sealGoogleRevocation,
} from '../../google-revocations.js';
import { onGoogleAccountChanged, onGoogleRetentionDue, type GoogleAccountChangedEvent, type GoogleRetentionDueEvent } from '../../google-events.js';
import { finishPendingGooglePurges, runGoogleRetention, runGoogleSweep } from '../../google-retention.js';
import type { GooglePurgeDeps } from '../../google-purge.js';

resolveMasterKey({ keyring: null });
process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = '1234-devclient.apps.googleusercontent.com';
process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = 'GOCSPX-not-a-real-secret';
resetGoogleAgentClientForTests();

const logged: string[] = [];
for (const level of ['log', 'warn', 'error', 'info'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); original(...args); };
}

/** Google's revocation endpoint, answered by each test. */
const revoked: { url: string; body: URLSearchParams }[] = [];
let revokeAnswer: () => Response | Promise<Response> = () => new Response('', { status: 200 });
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith(GOOGLE_REVOKE_ENDPOINT)) {
    revoked.push({ url, body: new URLSearchParams(String(init?.body ?? '')) });
    return revokeAnswer();
  }
  return realFetch(input, init);
};
test.after(() => { globalThis.fetch = realFetch; });

const DAY = 86_400_000;
const running = new Set<string>();
const sessionRoot = mkdtempSync(join(tmpdir(), 'google-sessions-'));
const deps: GooglePurgeDeps = { isRunning: (id) => running.has(id), sessionRoots: () => [sessionRoot] };

const changed: GoogleAccountChangedEvent[] = [];
const due: GoogleRetentionDueEvent[] = [];
onGoogleAccountChanged((ev) => changed.push(ev));
onGoogleRetentionDue((ev) => due.push(ev));

function connect(sub: string): string {
  const view = saveGoogleConsent({
    identity: { sub, email: `${sub}@example.com` },
    tokens: { access_token: `at-${sub}`, token_type: 'Bearer', refresh_token: `rt-${sub}`, expires_at: Date.now() + 3_600_000, scope: 'openid' },
    levels: { gmail: 'read', calendar: 'none', drive: 'none' },
    requestedScopes: [],
    connectedBy: null,
  });
  return view.id;
}

let agentCount = 0;
/** An agent with the account's Gmail server and another server attached. */
function agentWith(account: string): { agent: string; server: string } {
  const agent = `google-agent-${++agentCount}`;
  const server = `google-gmail-${account.slice(0, 8)}`;
  upsertAgent({ name: agent, system_prompt: '# x\n', config: { memory_scope: 'NONE' } });
  putGoogleMcpServer({ id: server, name: 'Gmail (rom@example.com)', description: 'Gmail', binding: { account, service: 'gmail' } });
  upsertMcp({ id: 'unrelated-server', transport: { type: 'http', url: 'https://mcp.example.test/x' } });
  patchAgentConfig(agent, { mcp_servers: [server, 'unrelated-server'] });
  return { agent, server };
}

type Seeded = { mission: string; toolUseId: string; sessionFile: string; otherFile: string; scratch: string; resultEvent: number };

/** A mission that read one mail, as the stream stores it: call, marked result, the model's answer. */
function seedMission(agent: string, server: string, at: number = Date.now()): Seeded {
  const mission = randomUUID();
  dbApi.createMission(mission, agent, 'read my mail');
  const session = randomUUID();
  dbApi.setMissionSession(mission, session);
  const toolUseId = `toolu_${randomUUID().replace(/-/g, '')}`;
  const callPayload = { type: 'assistant', message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__${server}__get_thread`, input: { id: 't1' } }] } };
  noteGoogleToolUses(mission, callPayload);
  dbApi.insertEvent(mission, 'assistant', callPayload);
  const stored = markGoogleToolResults(mission, {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text: 'From Paul: the invoice is 4 200 EUR' }] }] },
    tool_use_result: 'From Paul: the invoice is 4 200 EUR',
  }, at);
  const resultEvent = dbApi.insertEvent(mission, 'user', stored).id;
  db.prepare(`INSERT INTO trace_spans (id, trace_id, mission_id, seq, kind, name, status, started_at, output) VALUES (?, ?, ?, 1, 'tool', ?, 'ok', ?, ?)`)
    .run(toolUseId, mission, mission, `mcp__${server}__get_thread`, at, '"From Paul: the invoice is 4 200 EUR"');
  dbApi.insertEvent(mission, 'assistant', { type: 'assistant', message: { content: [{ type: 'text', text: 'Paul sent an invoice.' }] } });
  mkdirSync(join(agentLog(agent), '..'), { recursive: true });
  writeFileSync(agentLog(agent), `${JSON.stringify({ missionId: mission, type: 'user', ts: at, payload: stored })}\n${JSON.stringify({ missionId: 'other', type: 'user', ts: at, payload: { message: { content: [] } } })}\n`, { flag: 'a' });
  dbApi.setMissionSummary(mission, 'Paul sent a 4 200 EUR invoice', resultEvent + 1);
  dbApi.insertLearning({ missionId: mission, agent, kind: 'decision', text: 'Paul invoices 4 200 EUR', ts: Date.now() + 1_000 });
  const project = join(sessionRoot, 'projects', `p-${mission.slice(0, 4)}`);
  mkdirSync(project, { recursive: true });
  const sessionFile = join(project, `${session}.jsonl`);
  writeFileSync(sessionFile, 'invoice 4 200 EUR\n');
  const otherFile = join(project, `${randomUUID()}.jsonl`);
  writeFileSync(otherFile, 'another session\n');
  const scratch = missionTmpDir(TIMON_HOME, mission);
  mkdirSync(scratch, { recursive: true });
  writeFileSync(join(scratch, 'download.eml'), 'invoice');
  return { mission, toolUseId, sessionFile, otherFile, scratch, resultEvent };
}

function eventPayloads(mission: string): string {
  return dbApi.listEvents(mission).map((e) => e.payload).join('\n');
}

function reset(): void {
  clearGoogleAccountsForTests();
  resetGoogleContentForTests();
  // As the module registers them.
  registerGoogleAccountResolver((prefix) => listGoogleAccounts().find((a) => a.id.startsWith(prefix))?.id ?? null);
  registerGoogleAccountList(() => listGoogleAccounts().map((a) => a.id));
  db.prepare(`DELETE FROM google_touches`).run();
  for (const row of dbApi.pluginKvList(GOOGLE_ACCOUNTS_STORE, '@settings/revocations/')) dbApi.pluginKvDelete(GOOGLE_ACCOUNTS_STORE, row.key);
  revoked.length = 0;
  changed.length = 0;
  due.length = 0;
  running.clear();
  resetGoogleRevocationsForTests();
  revokeAnswer = () => new Response('', { status: 200 });
}

test('a disconnect revokes at Google, removes the account and its servers, and erases what agents read', async () => {
  reset();
  const id = connect('sub-rom');
  assert.equal(id, accountId('sub-rom'));
  const { agent, server } = agentWith(id);
  const seeded = seedMission(agent, server);
  assert.equal(googleTouches(id).length, 1);

  const out = await disconnectGoogleAccount(id, deps);

  // Revoked once, the refresh token in the form body, never in the URL.
  assert.equal(revoked.length, 1);
  assert.equal(revoked[0]?.url, GOOGLE_REVOKE_ENDPOINT);
  assert.equal(revoked[0]?.body.get('token'), 'rt-sub-rom');
  assert.deepEqual(out.revocation, { ok: true, error: null, retrying: false });

  // The account, its server and the agent's link are gone; the other server stays.
  assert.equal(listGoogleAccounts().length, 0);
  assert.equal(getMcp(server), null);
  assert.deepEqual(loadConfig(agent).mcp_servers, ['unrelated-server']);
  assert.equal(out.servers, 1);
  assert.equal(out.agents, 1);

  // The content is erased everywhere the daemon kept it; the conversation stays.
  const events = eventPayloads(seeded.mission);
  assert.equal(events.includes('4 200 EUR'), false);
  assert.equal(events.includes(GOOGLE_CONTENT_EXPIRED), true);
  assert.equal(events.includes('Paul sent an invoice.'), true, "the model's own message stays");
  assert.equal(events.includes('"erased_reason":"disconnected"'), true);
  const span = db.prepare(`SELECT output FROM trace_spans WHERE id = ?`).get(seeded.toolUseId) as { output: string };
  assert.equal(span.output.includes('4 200'), false);
  const archive = readFileSync(agentLog(agent), 'utf8');
  assert.equal(archive.includes('4 200 EUR'), false);
  assert.equal(archive.includes('"missionId":"other"'), true);

  // What was derived from it goes.
  assert.equal(dbApi.getMission(seeded.mission)?.summary ?? null, null);
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM learnings WHERE mission_id = ?`).get(seeded.mission) as { n: number }).n, 0);
  assert.equal(existsSync(seeded.sessionFile), false);
  assert.equal(existsSync(seeded.otherFile), true, "another session's file stays");
  assert.equal(existsSync(seeded.scratch), false);
  assert.equal(out.purge.results, 1);

  // Plugins are told; the ledger forgets the account.
  assert.deepEqual(changed, [{ account: id, email: 'sub-rom@example.com', change: 'removed' }]);
  assert.equal(googleTouches(id).length, 0);
  assert.equal(logged.some((l) => l.includes('rt-sub-rom') || l.includes('at-sub-rom')), false, 'no token in a log');
});

test('an unknown account is refused; a second disconnect too', async () => {
  reset();
  await assert.rejects(disconnectGoogleAccount('0123456789abcdef', deps), { code: 'not_connected' });
  const id = connect('sub-twice');
  await disconnectGoogleAccount(id, deps);
  await assert.rejects(disconnectGoogleAccount(id, deps), { code: 'not_connected' });
});

test('Google unreachable: the local purge still happens, the revocation is kept sealed and retried', async () => {
  reset();
  const id = connect('sub-offline');
  const { agent, server } = agentWith(id);
  const seeded = seedMission(agent, server);
  revokeAnswer = () => { throw new TypeError('fetch failed'); };

  const out = await disconnectGoogleAccount(id, deps);
  assert.deepEqual(out.revocation, { ok: false, error: 'network', retrying: true });
  assert.equal(listGoogleAccounts().length, 0);
  assert.equal(eventPayloads(seeded.mission).includes('4 200 EUR'), false);
  assert.equal(existsSync(seeded.sessionFile), false);
  assert.equal(dbApi.listNotifications({ limit: 200 }).some((n) => n.anchor === `google-revocation:${id}`), true);

  const rows = dbApi.pluginKvList(GOOGLE_ACCOUNTS_STORE, '@settings/revocations/');
  assert.equal(rows.length, 1);
  assert.equal(isSealed(rows[0]!.value), true);
  assert.equal(rows[0]!.value.includes('rt-sub-offline'), false);

  // Not due yet: nothing sent.
  revoked.length = 0;
  revokeAnswer = () => new Response('', { status: 200 });
  assert.deepEqual(await retryGoogleRevocations(Date.now()), { revoked: 0, left: 1 });
  assert.equal(revoked.length, 0);
  // Due: revoked, the row goes.
  assert.deepEqual(await retryGoogleRevocations(Date.now() + DAY), { revoked: 1, left: 0 });
  assert.equal(revoked[0]?.body.get('token'), 'rt-sub-offline');
  assert.equal(dbApi.pluginKvList(GOOGLE_ACCOUNTS_STORE, '@settings/revocations/').length, 0);
});

test('a daemon stopping while Google is asked: the sealed revocation is sent after the restart', async () => {
  reset();
  const id = connect('sub-crash');
  const { agent, server } = agentWith(id);
  seedMission(agent, server);
  const owed = (): string[] => dbApi.pluginKvList(GOOGLE_ACCOUNTS_STORE, '@settings/revocations/').map((r) => r.value);

  // Google never answers: the daemon stops right there, with the request out.
  let seenAtCall: { accounts: number; owed: number } | null = null;
  let answer: (res: Response) => void = () => undefined;
  revokeAnswer = () => {
    seenAtCall = { accounts: listGoogleAccounts().length, owed: owed().length };
    return new Promise<Response>((resolve) => { answer = resolve; });
  };
  const interrupted = disconnectGoogleAccount(id, deps);
  await new Promise((r) => setImmediate(r));

  // What the stopped daemon left: the tokens gone from the account, owed in a sealed entry.
  assert.deepEqual(seenAtCall, { accounts: 0, owed: 1 }, 'sealed BEFORE the network call');
  assert.equal(owed().length, 1);
  assert.equal(isSealed(owed()[0]!), true);
  assert.equal(owed()[0]!.includes('rt-sub-crash'), false);

  // The restart: a new process, whose sweep's first tick sends what is owed.
  resetGoogleRevocationsForTests();
  revoked.length = 0;
  revokeAnswer = () => new Response('', { status: 200 });
  await runGoogleSweep({ lastRetentionDay: '' }, Date.now(), deps);
  assert.deepEqual(revoked.map((r) => r.body.get('token')), ['rt-sub-crash']);
  assert.equal(owed().length, 0, 'revoked: the entry goes');

  // Let the request of the "stopped" process end, so the test leaves nothing behind.
  answer(new Response('', { status: 200 }));
  await interrupted;
  assert.equal(owed().length, 0);
});

test('a second disconnect of the same account keeps the tokens still owed from the first', async () => {
  reset();
  const id = connect('sub-again');
  sealGoogleRevocation({ account: id, email: 'sub-again@example.com', connected_by: null, tokens: ['rt-earlier'] });
  revokeAnswer = () => { throw new TypeError('fetch failed'); };
  const out = await disconnectGoogleAccount(id, deps);
  assert.equal(out.revocation.retrying, true);
  assert.deepEqual(revoked.map((r) => r.body.get('token')).sort(), ['rt-earlier', 'rt-sub-again']);

  revoked.length = 0;
  revokeAnswer = () => new Response('', { status: 200 });
  assert.deepEqual(await retryGoogleRevocations(Date.now() + DAY), { revoked: 1, left: 0 });
  assert.deepEqual(revoked.map((r) => r.body.get('token')).sort(), ['rt-earlier', 'rt-sub-again']);
});

test('Google answering that the token is already invalid counts as revoked; a 5xx does not', async () => {
  reset();
  revokeAnswer = () => Response.json({ error: 'invalid_token' }, { status: 400 });
  assert.equal((await disconnectGoogleAccount(connect('sub-dead'), deps)).revocation.ok, true);
  revokeAnswer = () => new Response('oops', { status: 503 });
  const out = await disconnectGoogleAccount(connect('sub-5xx'), deps);
  assert.deepEqual(out.revocation, { ok: false, error: 'http_503', retrying: true });
});

test('a running mission is erased in the database at once, its files once it stopped', async () => {
  reset();
  const id = connect('sub-live');
  const { agent, server } = agentWith(id);
  const seeded = seedMission(agent, server);
  running.add(seeded.mission);

  const out = await disconnectGoogleAccount(id, deps);
  assert.equal(out.purge.deferred, 1);
  assert.equal(eventPayloads(seeded.mission).includes('4 200 EUR'), false);
  assert.equal(existsSync(seeded.sessionFile), true, 'its CLI still holds the session');
  assert.equal(googleTouches(id)[0]?.purge_pending, 1);

  assert.equal(finishPendingGooglePurges(Date.now(), deps), 0, 'still running');
  running.delete(seeded.mission);
  assert.equal(finishPendingGooglePurges(Date.now(), deps), 1);
  assert.equal(existsSync(seeded.sessionFile), false);
  assert.equal(existsSync(seeded.scratch), false);
  assert.equal(googleTouches(id).length, 0, 'the account is gone: the row closes');
});

test('the retention erases what expired, keeps what did not, and tells the plugins the cutoff', () => {
  reset();
  const id = connect('sub-retain');
  const { agent, server } = agentWith(id);
  const now = Date.now();
  const old = seedMission(agent, server, now - 40 * DAY);
  const fresh = seedMission(agent, server, now - 2 * DAY);
  // The ledger as it would read: the old mission touched the account 40 days ago.
  db.prepare(`UPDATE google_touches SET first_touch_at = ?, last_touch_at = ? WHERE mission_id = ?`).run(now - 40 * DAY, now - 40 * DAY, old.mission);
  db.prepare(`UPDATE google_touches SET first_touch_at = ?, last_touch_at = ? WHERE mission_id = ?`).run(now - 2 * DAY, now - 2 * DAY, fresh.mission);

  const out = runGoogleRetention(now, deps);
  assert.equal(out.counts.results, 1);
  const oldEvents = eventPayloads(old.mission);
  assert.equal(oldEvents.includes('4 200 EUR'), false);
  assert.equal(oldEvents.includes('"erased_reason":"retention"'), true);
  assert.equal(eventPayloads(fresh.mission).includes('4 200 EUR'), true, 'two days old: kept');
  assert.equal(existsSync(old.sessionFile), false);
  assert.equal(existsSync(fresh.sessionFile), true);
  assert.equal(googleTouches(id).some((t) => t.mission_id === old.mission), false, 'all it read expired: its row closes');
  assert.equal(googleTouches(id).some((t) => t.mission_id === fresh.mission), true);
  assert.deepEqual(due.filter((d) => d.account === id), [{ account: id, cutoff: now - 30 * DAY }]);

  // A month later the fresh one goes too.
  runGoogleRetention(now + 31 * DAY, deps);
  assert.equal(eventPayloads(fresh.mission).includes('4 200 EUR'), false);
  assert.equal(googleTouches(id).length, 0);
});

test('a plugin touch is recorded and closed by the retention like a mission one', () => {
  reset();
  const id = connect('sub-plugin');
  const now = Date.now();
  noteGoogleTouch(id, { kind: 'plugin', id: 'timon-mail' }, now - 40 * DAY);
  assert.equal(googleTouches(id)[0]?.plugin_id, 'timon-mail');
  runGoogleRetention(now, deps);
  assert.equal(googleTouches(id).length, 0);
});
