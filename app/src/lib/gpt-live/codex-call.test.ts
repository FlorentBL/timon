import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { endCodexCall, sayInCodexCall, startCodexCall, watchCodexCall } from './codex-call';

type Sent = { url: string; method: string; body: unknown; keepalive?: boolean };

function fakeFetch(answers: Array<Response | Error>): { fetcher: typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    sent.push({
      url,
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      keepalive: init.keepalive,
    });
    const answer = answers.shift() ?? Response.json({ events: [], ended: { error: null } });
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof fetch;
  return { fetcher, sent };
}

function watch(answers: Array<Response | Error>): Promise<{ log: unknown[]; sent: Sent[] }> {
  const { fetcher, sent } = fakeFetch(answers);
  const log: unknown[] = [];
  return watchCodexCall('call-1', {
    delegation: (id, request) => log.push([id, request]),
    ended: (error) => log.push(['ended', error]),
  }, new AbortController().signal, fetcher, 0).then(() => ({ log, sent }));
}

test('a call is opened with the offer, and a refusal keeps its status and body', async () => {
  const opened = fakeFetch([Response.json({ callId: 'c', sdp: 'answer' }, { status: 201 })]);
  assert.deepEqual(await startCodexCall({ sdp: 'offer', instructions: 'i', history: [] }, opened.fetcher),
    { ok: true, callId: 'c', sdp: 'answer' });
  assert.equal(opened.sent[0]?.url, '/api/ui/gpt-live/codex/calls');

  const refused = fakeFetch([Response.json({ error: 'gpt_live_codex_signed_out' }, { status: 409 })]);
  assert.deepEqual(await startCodexCall({ sdp: 'offer', instructions: '', history: [] }, refused.fetcher),
    { ok: false, status: 409, body: { error: 'gpt_live_codex_signed_out' } });
});

test('events are asked for after the last one seen, until the call ends', async () => {
  const { log, sent } = await watch([
    Response.json({ events: [{ seq: 3, type: 'delegation', id: 'd1', request: 'do it' }], ended: null }),
    Response.json({ events: [], ended: { error: { error: 'gpt_live_codex_usage_limit' } } }),
  ]);
  assert.deepEqual(log, [['d1', 'do it'], ['ended', { error: 'gpt_live_codex_usage_limit' }]]);
  assert.deepEqual(sent.map((s) => s.url.split('?')[1]), ['after=0', 'after=3']);
});

test('a lost request is retried, and a daemon that stays silent gives the call up', async () => {
  const recovered = await watch([new Error('offline'), Response.json({}, { status: 502 }), Response.json({ events: [], ended: { error: null } })]);
  assert.deepEqual(recovered.log, [['ended', null]]);
  assert.equal(recovered.sent.length, 3);

  const lost = await watch(Array.from({ length: 5 }, () => new Error('offline')));
  assert.deepEqual(lost.log, [['ended', null]]);
  assert.equal(lost.sent.length, 5);
});

test('a call that no longer exists is not asked for again', async () => {
  const { log, sent } = await watch([Response.json({ error: 'gpt_live_codex_call_not_found' }, { status: 404 })]);
  assert.deepEqual(log, [['ended', { error: 'gpt_live_codex_call_not_found' }]]);
  assert.equal(sent.length, 1);
});

test('an answer is cut to what the daemon takes, and hanging up outlives the page', async () => {
  const { fetcher, sent } = fakeFetch([new Response(null, { status: 204 }), new Response(null, { status: 204 })]);
  await sayInCodexCall('c/1', 'x'.repeat(5_000), 'answer', undefined, fetcher);
  endCodexCall('c/1', fetcher);
  assert.equal(sent[0]?.url, '/api/ui/gpt-live/codex/calls/c%2F1/speech');
  assert.equal((sent[0]?.body as { text: string }).text.length, 4_000);
  assert.deepEqual([sent[1]?.method, sent[1]?.keepalive], ['DELETE', true]);
});
