import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideTurn, parseNewCommand, DEFAULT_IDLE_MINUTES } from './conversation';
import { ChannelStore } from './store';
import { completedReply, processInbox, NEW_CONVERSATION_NOTICE, type InboxDeps } from './processor';
import { sendOutcome, type MissionDetails } from '../orchestrator';
import type { ChannelConfig, InboundMessage } from './types';

const T0 = 1_700_000_000_000;
const MIN = 60_000;
const conv = { mission_id: 'm1', agent: 'a', last_at: T0 };

test('a message within the delay continues the open mission', () => {
  assert.deepEqual(decideTurn({ text: 'hi', agent: 'a', conversation: conv, now: T0 + 5 * MIN }), { kind: 'continue', missionId: 'm1' });
  // exactly at the limit still counts as the same conversation
  assert.equal(decideTurn({ text: 'hi', agent: 'a', conversation: conv, now: T0 + DEFAULT_IDLE_MINUTES * MIN }).kind, 'continue');
});

test('no known mission, another agent or an exceeded delay start a new mission', () => {
  assert.deepEqual(decideTurn({ text: 'hi', agent: 'a', conversation: undefined, now: T0 }), { kind: 'new', reason: 'no-mission' });
  assert.deepEqual(decideTurn({ text: 'hi', agent: 'b', conversation: conv, now: T0 + MIN }), { kind: 'new', reason: 'agent-changed' });
  assert.deepEqual(decideTurn({ text: 'hi', agent: 'a', conversation: conv, now: T0 + DEFAULT_IDLE_MINUTES * MIN + 1 }), { kind: 'new', reason: 'idle' });
});

test('the delay is configurable and 0 disables it', () => {
  assert.equal(decideTurn({ text: 'hi', agent: 'a', conversation: conv, now: T0 + 3 * MIN, idleMinutes: 2 }).kind, 'new');
  assert.equal(decideTurn({ text: 'hi', agent: 'a', conversation: conv, now: T0 + 3 * MIN, idleMinutes: 10 }).kind, 'continue');
  assert.equal(decideTurn({ text: 'hi', agent: 'a', conversation: conv, now: T0 + 999 * 24 * 60 * MIN, idleMinutes: 0 }).kind, 'continue');
});

test('/new resets, also as /new@bot, and keeps text that follows it', () => {
  assert.deepEqual(decideTurn({ text: '/new', agent: 'a', conversation: conv, now: T0 }), { kind: 'reset', rest: '' });
  assert.deepEqual(decideTurn({ text: '/new@TimonBot  plan my week', agent: 'a', conversation: conv, now: T0, botName: 'timonbot' }), { kind: 'reset', rest: 'plan my week' });
  assert.equal(parseNewCommand('/new@OtherBot', 'TimonBot'), undefined);
  assert.equal(parseNewCommand('/newsletter'), undefined);
  assert.equal(parseNewCommand('please /new'), undefined);
});

const channel: ChannelConfig = { type: 'telegram', bot_token_env: 'X', default_agent: 'a', conversation_idle_minutes: 30 };
function harness() {
  const store = new ChannelStore(join(mkdtempSync(join(tmpdir(), 'channel-conv-')), 'channels.db'));
  const log = { spawned: [] as string[], sent: [] as string[], said: [] as string[], gone: false };
  let clock = T0, n = 0;
  const deps: Partial<InboxDeps> = {
    config: () => channel, now: () => clock, botName: async () => 'TimonBot',
    get: async id => ({ id, events: [{ id: 7, type: 'result', timestamp: 1, payload: {} }] } as unknown as MissionDetails),
    send: async (_id, input) => { if (log.gone) return 'gone'; log.sent.push(input); return 'sent'; },
    say: async (_c, _chat, text) => { log.said.push(text); },
  };
  const spawn = async (input: { mission: string }) => { log.spawned.push(input.mission); return `m${++n}`; };
  const receive = async (text: string, agent = 'a') => {
    const message: InboundMessage = { channel: 'tg', text, replyContext: { chat_id: 42 } };
    store.accept(message, agent, `ext-${Math.random()}`, clock);
    await processInbox(store, spawn as never, deps);
  };
  return { store, log, receive, advance: (ms: number) => { clock += ms; } };
}

test('five messages of one chat make one mission, /new then starts another', async () => {
  const h = harness();
  for (const text of ['1', '2', '3', '4', '5']) { await h.receive(text); h.advance(MIN); }
  assert.deepEqual(h.log.spawned, ['1']);
  assert.equal(h.log.sent.length, 4);
  await h.receive('/new');
  assert.deepEqual(h.log.said, [NEW_CONVERSATION_NOTICE]);
  assert.equal(h.store.conversation('tg', 42), undefined);
  await h.receive('6');
  assert.deepEqual(h.log.spawned, ['1', '6']);
  h.store.close();
});

test('inactivity, a vanished mission and /new with text start a new mission', async () => {
  const h = harness();
  await h.receive('a'); h.advance(31 * MIN);
  await h.receive('b'); // delay exceeded
  h.advance(MIN); h.log.gone = true;
  await h.receive('c'); // the mission refuses the turn
  h.log.gone = false;
  await h.receive('/new d');
  assert.deepEqual(h.log.spawned, ['a', 'b', 'c', 'd']);
  assert.equal(h.log.said.length, 0);
  h.store.close();
});

test('only a 404 means the mission is gone; busy or exhausted ones throw', () => {
  assert.equal(sendOutcome(200), 'sent');
  assert.equal(sendOutcome(404), 'gone');
  for (const status of [400, 409, 429, 500]) assert.throws(() => sendOutcome(status));
});

test('a refused send (turn in progress) keeps the conversation and spawns nothing', async () => {
  const h = harness();
  await h.receive('a');
  h.advance(MIN);
  const store = h.store;
  const spawned = h.log.spawned.length;
  const message: InboundMessage = { channel: 'tg', text: 'b', replyContext: { chat_id: 42 } };
  store.accept(message, 'a', 'ext-busy', T0 + 2 * MIN);
  const deps: Partial<InboxDeps> = {
    config: () => channel, now: () => T0 + 2 * MIN, botName: async () => 'TimonBot',
    get: async id => ({ id, events: [] } as unknown as MissionDetails),
    send: async () => { throw new Error('orchestrator send failed: 409'); },
    say: async () => {},
  };
  const spawn = async () => { throw new Error('must not spawn'); };
  await processInbox(store, spawn as never, deps);
  assert.equal(store.conversation('tg', 42)?.mission_id, 'm1');
  assert.equal(h.log.spawned.length, spawned);
  store.close();
});

test('a continued turn is answered from its own events, not the previous turn', async () => {
  const h = harness();
  await h.receive('a');
  h.store.completeReply('m1');
  h.advance(MIN);
  await h.receive('b');
  const reply = h.store.getReply('m1')!;
  assert.equal(reply.after_event, 7);
  const events = [
    { id: 5, type: 'assistant', timestamp: 1, payload: { text: 'old' } }, { id: 7, type: 'result', timestamp: 1, payload: { result: 'old' } },
  ];
  const mission = { id: 'm1', status: 'completed', events } as unknown as MissionDetails;
  assert.equal(completedReply(mission, 7), undefined);
  mission.events.push({ id: 9, type: 'result', timestamp: 2, payload: { result: 'new' } });
  assert.equal(completedReply(mission, 7), 'new');
  h.store.close();
});
