import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { apiError } from '../../api-error.js';
import { bus } from '../../bus.js';
import { db, dbApi } from '../../db.js';
import { NativeComputerError, parseRefusedApp, type RefusedApp } from '../../native-computer-provider.js';
import { agentConfig, agentDir } from '../../paths.js';
import { issueMissionApiToken } from '../../users/api-tokens.js';
import { hashSessionToken, SESSION_COOKIE } from '../../users/session.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { registerLayoutProposalRoutes } from '../settings/layout-proposals.js';
import { registerComputerRoutes } from './routes.js';
import { COMPUTER_USE_PROPOSAL_KIND } from './proposals.js';
import { conversationGrants, withConversationGrants } from './conversation-grants.js';

const alice = createTestAccount(dbApi, { email: 'cu-conv-alice@example.test', name: 'Alice', passwordHash: 'unused', isSuperadmin: true });
const cookie = randomUUID();
dbApi.createSession({ tokenHash: hashSessionToken(cookie), userId: alice.id, expiresAt: Date.now() + 60_000 });

function writeAgent(name: string, config: object): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(agentConfig(name), JSON.stringify(config));
}
const configOf = (name: string): { computer_use_apps?: unknown[] } => JSON.parse(readFileSync(agentConfig(name), 'utf8'));

/** A conversation of `agent`: its id and its token. */
function conversation(agent: string): { id: string; token: string } {
  const id = randomUUID();
  dbApi.createMission(id, agent, 'drive Discord', undefined, alice.id);
  db.prepare(`UPDATE missions SET status = 'running' WHERE id = ?`).run(id);
  return { id, token: issueMissionApiToken(id) };
}

const DISCORD: RefusedApp = { name: 'Discord', bundle: 'com.hnc.Discord', exe: null, needs: 'foreground' };
/** What the fake desktop refuses next, and the lists it was handed. */
let refuse: { code: string; app: RefusedApp | undefined } | null = null;
const seen: unknown[] = [];

const delivered: { missionId: string; text: string }[] = [];
const app = express();
app.use(createDaemonAuthMiddleware({ required: true, token: 'cu-conv-daemon' }));
app.use(express.json());
registerComputerRoutes(app, {
  call: async (_command, _args, _actor, options) => {
    seen.push(options?.allowedApps);
    if (refuse) throw new NativeComputerError(apiError(refuse.code as 'computer_app_not_allowed', 'The foreground application is Discord.'), 403, refuse.app);
    return {};
  },
});
registerLayoutProposalRoutes(app, { deliver: (missionId, text) => { delivered.push({ missionId, text }); } });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
test.after(() => server.close());
const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function post(path: string, auth: { cookie?: string; bearer?: string }, body: object): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (auth.cookie) headers.cookie = `${SESSION_COOKIE}=${auth.cookie}`;
  if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
  const res = await fetch(`${root}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() as any };
}
// A move, not a click: a click with no action rule is refused by default before the application check these tests are about.
const click = (token: string) => post('/api/computer/move', { bearer: token }, { x: 10, y: 10 });
const decide = (id: string, auth: { cookie?: string; bearer?: string }, decision: 'applied' | 'dismissed', choice?: string) =>
  post(`/api/layout/proposals/${id}/resolve`, auth, { decision, ...(choice ? { choice } : {}) });
const cards = (missionId: string) => dbApi.listLayoutProposals({ ownerUserId: alice.id, missionId }).filter((row) => row.kind === COMPUTER_USE_PROPOSAL_KIND);

writeAgent('cu-conv', { backend: 'claude', computer_use: true, computer_use_apps: [{ app: 'Notes', mode: 'background' }] });

test('the desktop\'s app field is read strictly', () => {
  assert.deepEqual(parseRefusedApp({ name: 'Discord', bundle: 'com.hnc.Discord', needs: 'foreground' }), DISCORD);
  assert.deepEqual(parseRefusedApp({ bundle: 'com.hnc.Discord' }), { name: 'com.hnc.Discord', bundle: 'com.hnc.Discord', exe: null, needs: 'any' });
  assert.equal(parseRefusedApp({ name: 'a\nb' }), undefined);
  assert.equal(parseRefusedApp('Discord'), undefined);
});

test('a refusal in a conversation puts one card in it, prefilled, and tells the agent to wait', async () => {
  const conv = conversation('cu-conv');
  refuse = { code: 'computer_app_not_allowed', app: DISCORD };
  const first = await click(conv.token);
  assert.equal(first.status, 403);
  assert.equal(first.json.code, 'computer_app_not_allowed');
  assert.match(first.json.error, /card in this conversation asking the user to allow Discord/);
  const [card] = cards(conv.id);
  assert.ok(card);
  assert.equal(card.status, 'pending');
  const payload = JSON.parse(card.payload);
  assert.deepEqual(payload.addApps, [{ app: 'Discord', mode: 'foreground' }]);
  assert.deepEqual(payload.auto, { app: 'Discord', bundle: 'com.hnc.Discord', exe: null });
  assert.deepEqual(configOf('cu-conv').computer_use_apps, [{ app: 'Notes', mode: 'background' }], 'nothing changes before the click');
  // No duplicate: the same application refused again, even by another of its names.
  const again = await click(conv.token);
  assert.match(again.json.error, /already has a card/);
  refuse = { code: 'computer_app_not_allowed', app: { ...DISCORD, name: 'com.hnc.Discord' } };
  await click(conv.token);
  assert.equal(cards(conv.id).length, 1);
});

test('"For this conversation" holds while the conversation runs, never in another one, and ends with it', async () => {
  const conv = conversation('cu-conv');
  const other = conversation('cu-conv');
  refuse = { code: 'computer_app_not_allowed', app: DISCORD };
  await click(conv.token);
  const id = cards(conv.id)[0]!.id;
  // An agent's token never allows, whatever the scope.
  assert.equal((await decide(id, { bearer: conv.token }, 'applied', 'conversation')).status, 403);
  assert.equal((await decide(id, { bearer: 'cu-conv-daemon' }, 'applied', 'conversation')).status, 403);
  assert.equal(dbApi.getLayoutProposal(id)?.status, 'pending');
  const res = await decide(id, { cookie }, 'applied', 'conversation');
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.proposal.payload.scope, 'conversation', 'the card says how it was allowed');
  assert.deepEqual(configOf('cu-conv').computer_use_apps, [{ app: 'Notes', mode: 'background' }], 'the agent\'s list is untouched');
  const told = delivered.find((d) => d.missionId === conv.id);
  assert.match(told?.text ?? '', /for this conversation only/);
  assert.match(told?.text ?? '', /carry on with your task now/);
  const journal = dbApi.listComputerJournal('cu-conv', 10).find((entry) => entry.command === 'app_allowed_conversation');
  assert.deepEqual(journal?.args, { app: 'Discord', mode: 'foreground' });

  refuse = null;
  seen.length = 0;
  await click(conv.token);
  assert.deepEqual(seen.at(-1), [{ app: 'Notes', mode: 'background' }, { app: 'Discord', mode: 'foreground' }]);
  await click(other.token);
  assert.deepEqual(seen.at(-1), [{ app: 'Notes', mode: 'background' }], 'another conversation of the same agent does not get it');

  db.prepare(`UPDATE missions SET status = 'completed' WHERE id = ?`).run(conv.id);
  bus.publish({ kind: 'mission_complete', missionId: conv.id, status: 'completed', exitCode: 0 });
  db.prepare(`UPDATE missions SET status = 'running' WHERE id = ?`).run(conv.id);
  assert.deepEqual(conversationGrants(conv.id, 'cu-conv'), [], 'a reopened conversation starts without it');
});

test('a grant read after its mission ended is erased, and a grant replaces a listed alias', () => {
  assert.deepEqual(withConversationGrants([{ app: 'com.hnc.discord', mode: 'background' }, { app: 'Notes', mode: 'background' }], [
    { mission_id: 'm', agent: 'a', app: 'Discord', aliases: ['com.hnc.Discord'], mode: 'foreground', granted_at: 0, granted_by: null },
  ]), [{ app: 'Notes', mode: 'background' }, { app: 'Discord', mode: 'foreground' }]);
  assert.deepEqual(conversationGrants(randomUUID(), 'cu-conv'), []);
});

test('"Always" adds it to the agent\'s list, its alias set to the mode asked; a background-only refusal asks for the foreground', async () => {
  writeAgent('cu-always', { backend: 'claude', computer_use: true, computer_use_apps: [{ app: 'com.hnc.Discord', mode: 'background' }] });
  const conv = conversation('cu-always');
  refuse = { code: 'computer_background_only', app: DISCORD };
  await click(conv.token);
  const card = cards(conv.id)[0]!;
  assert.deepEqual(JSON.parse(card.payload).addApps, [{ app: 'Discord', mode: 'foreground' }]);
  const res = await decide(card.id, { cookie }, 'applied', 'always');
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.proposal.payload.scope, 'always');
  assert.deepEqual(configOf('cu-always').computer_use_apps, [{ app: 'Discord', mode: 'foreground' }]);
  assert.equal(conversationGrants(conv.id, 'cu-always').length, 0);
});

test('refusing changes nothing, and an unknown scope is refused', async () => {
  writeAgent('cu-refuse', { backend: 'claude', computer_use: true, computer_use_apps: [] });
  const conv = conversation('cu-refuse');
  refuse = { code: 'computer_app_not_allowed', app: DISCORD };
  await click(conv.token);
  const id = cards(conv.id)[0]!.id;
  assert.equal((await decide(id, { cookie }, 'applied', 'forever')).status, 409);
  assert.equal((await decide(id, { cookie }, 'dismissed')).status, 200);
  assert.deepEqual(configOf('cu-refuse').computer_use_apps, []);
  assert.deepEqual(conversationGrants(conv.id, 'cu-refuse'), []);
});

test('nothing is offered for an exclusion, for Timon itself, or to a mission nobody watches', async () => {
  const conv = conversation('cu-conv');
  refuse = { code: 'computer_app_excluded', app: undefined };
  assert.doesNotMatch((await click(conv.token)).json.error, /card/);
  refuse = { code: 'computer_app_not_allowed', app: { name: 'Timon', bundle: 'com.timon.desktop', exe: null, needs: 'foreground' } };
  assert.doesNotMatch((await click(conv.token)).json.error, /card/);
  assert.equal(cards(conv.id).length, 0);

  const task = conversation('cu-conv');
  db.prepare(`UPDATE missions SET source_channel = 'routine' WHERE id = ?`).run(task.id);
  refuse = { code: 'computer_app_not_allowed', app: DISCORD };
  const res = await click(task.token);
  assert.equal(res.json.code, 'computer_app_not_allowed');
  assert.doesNotMatch(res.json.error, /card/);
  assert.equal(cards(task.id).length, 0);
});

test('a card the agent asked for cannot be allowed for this conversation only', async () => {
  const conv = conversation('cu-conv');
  const proposed = await post('/api/computer/proposals', { bearer: conv.token }, { agent: 'cu-conv', addApps: ['Slack'] });
  assert.equal(proposed.status, 202, JSON.stringify(proposed.json));
  assert.equal((await decide(proposed.json.id, { cookie }, 'applied', 'conversation')).status, 409);
  assert.equal(dbApi.getLayoutProposal(proposed.json.id)?.status, 'pending');
});
