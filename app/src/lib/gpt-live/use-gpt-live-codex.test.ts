import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import '../i18n-test-locales';
import { waitUntil } from '../test-wait';
import type { VoiceTurn } from './bridge';
import { OPENING, READING, REQUEST, REQUESTED, WAITING } from './codex-events.fixture';
import type { GptLiveSource, LiveDelegation, LiveHistoryMessage } from './use-gpt-live';

/** The hook against a Codex call: fake WebRTC, fake daemon, no sound. */
async function mount(t: TestContext, history: LiveHistoryMessage[] = [], source: GptLiveSource = 'codex') {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  const install = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  // `Event` stays Node's: the fake data channel is a Node `EventTarget`.
  for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('navigator', { language: 'en', userAgent: dom.window.navigator.userAgent, mediaDevices: { getUserMedia: async () => ({ getAudioTracks: () => [], getTracks: () => [] }) } });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('Audio', class { autoplay = false; srcObject: unknown = null; async play() {} });

  const onChannel: string[] = [];
  const channel = Object.assign(new EventTarget(), {
    readyState: 'open',
    send: (data: string) => onChannel.push(data),
    close() {},
  });
  install('RTCPeerConnection', class extends EventTarget {
    iceGatheringState = 'complete';
    localDescription = { sdp: 'offer' };
    addTrack() {}
    createDataChannel() { return channel; }
    async createOffer() { return { type: 'offer', sdp: 'offer' }; }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    close() {}
  });

  const requests: Array<{ method: string; url: string; body: unknown }> = [];
  let answerPoll: ((response: Response) => void) | null = null;
  install('fetch', async (url: string, init: RequestInit = {}) => {
    requests.push({ method: init.method ?? 'GET', url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    if (url === '/api/ui/gpt-live/codex/calls') return Response.json({ callId: 'call-1', sdp: 'answer' }, { status: 201 });
    if (url === '/api/ui/gpt-live/session') return Response.json({ sdp: 'answer' });
    if (url.includes('/events?')) return new Promise<Response>((resolve) => { answerPoll = resolve; });
    return new Response(null, { status: 204 });
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { useGptLive } = await import('./use-gpt-live');

  const delegations: LiveDelegation[] = [];
  const journal: VoiceTurn[] = [];
  const live: { current: ReturnType<typeof useGptLive> | null } = { current: null };
  function Probe() {
    live.current = useGptLive({
      source,
      history: () => history,
      onDelegation: (d) => delegations.push(d),
      onJournal: (turns) => journal.push(...turns),
    });
    return null;
  }
  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => { root.render(React.createElement(Probe)); });
  const act = (run: () => unknown) => React.act(async () => { await run(); });
  // Also after a failure: a live session keeps a timer running.
  t.after(() => act(() => root.unmount()));
  const say = async (...events: Array<Record<string, unknown>>) => {
    for (const event of events) {
      await act(() => {
        channel.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(event) }));
      });
    }
  };
  return {
    delegations,
    journal,
    requests,
    onChannel,
    say,
    live: () => live.current!,
    act,
    poll: async (body: unknown) => {
      await waitUntil(React.act, () => answerPoll !== null, 'a poll');
      const resolve = answerPoll!;
      answerPoll = null;
      await act(() => resolve(Response.json(body)));
    },
    until: (condition: () => boolean, what: string) => waitUntil(React.act, condition, what),
    spoken: () => requests.filter((request) => request.url.endsWith('/speech')).map((request) => request.body),
    wait: (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms))),
  };
}

const lines = (turns: VoiceTurn[]) => turns.map((turn) => [turn.speaker, turn.text.trim(), !!turn.relay]);

test('a real Codex exchange: one request, answered once through the daemon', async (t) => {
  const info = t.mock.method(console, 'info', () => {});
  const voice = await mount(t, [{ role: 'user', text: 'Rename the project' }]);
  await voice.act(() => voice.live().start());

  // The voice is not left believing it owes the last message an answer.
  const opened = voice.requests[0]?.body as { instructions: string; history: LiveHistoryMessage[] };
  assert.match(opened.instructions, /stay silent until the user speaks/);
  assert.deepEqual(opened.history.map((message) => message.role), ['user', 'assistant']);

  await voice.say(...OPENING, ...REQUESTED.slice(0, -1));
  // While the user talks, nothing of their sentence is on screen.
  assert.ok(voice.live().turns.visible.every((turn) => turn.speaker === 'voice'));
  await voice.say(REQUESTED.at(-1)!);
  assert.equal(voice.live().state, 'live');
  assert.equal(voice.delegations.length, 1);
  assert.equal(voice.delegations[0]?.request, REQUEST);
  assert.equal(voice.delegations[0]?.consumed.length, 1);

  // The daemon's word for the same delegation, past the time it is held.
  await voice.poll({ events: [{ seq: 1, type: 'delegation', id: 'item_z', request: REQUEST }], ended: null });
  await voice.wait(1_700);

  await voice.say(...WAITING);
  assert.equal(voice.delegations.length, 1);
  // No second bubble for the words that came late.
  assert.deepEqual(voice.live().turns.visible.map((turn) => turn.speaker), ['voice']);

  await voice.act(() => voice.live().reply('item_z', 'Il y a deux fichiers.', true));
  await voice.say(...READING);
  assert.deepEqual(voice.spoken(), [{ text: 'Il y a deux fichiers.', kind: 'answer' }]);

  await voice.act(() => voice.live().stop());
  // The waiting phrase is the voice's own; only what follows the answer reads it.
  assert.deepEqual(lines(voice.journal), [
    ['voice', 'Salut ! Comment puis-je t\'aider ?', false],
    ['voice', 'D\'accord, je regarde…', false],
    ['voice', 'Il y a deux fichiers.', true],
  ]);
  assert.equal(info.mock.callCount(), 0);
  assert.equal(voice.live().state, 'idle');
  assert.ok(voice.requests.some((request) => request.method === 'DELETE' && request.url === '/api/ui/gpt-live/codex/calls/call-1'));
  // The daemon holds the call: nothing of this goes on the data channel.
  assert.deepEqual(voice.onChannel, []);
});

test('a Codex delegation only the daemon announces still reaches the agent', async (t) => {
  const voice = await mount(t);
  await voice.act(() => voice.live().start());
  await voice.say(...REQUESTED.slice(0, -1));
  await voice.poll({ events: [{ seq: 1, type: 'delegation', id: 'item_z', request: REQUEST }], ended: null });
  await voice.until(() => voice.delegations.length === 1, 'the delegation');
  assert.equal(voice.delegations[0]?.request, REQUEST);
  await voice.say(REQUESTED.at(-1)!);
  assert.equal(voice.delegations.length, 1);
});

test('a sentence with long pauses stays one bubble, and survives a hang-up', async (t) => {
  const voice = await mount(t);
  await voice.act(() => voice.live().start());
  const said = (text: string, start_ms: number, end_ms: number) => ({
    type: 'input_transcript.added', start_ms, end_ms, item: { id: `item_${start_ms}`, text },
  });
  await voice.say({ type: 'session.started' }, said('one', 79_000, 82_400));
  // Past the silence that ends a turn elsewhere, clock ticks included.
  await voice.wait(1_600);
  await voice.say(said(' two', 83_800, 86_200), said(' three', 88_600, 91_000));
  assert.deepEqual(voice.live().turns.visible, []);
  assert.deepEqual(voice.journal, []);
  await voice.act(() => voice.live().stop());
  assert.deepEqual(lines(voice.journal), [['user', 'one two three', false]]);
});

test('with an API key too, the bubble of the user appears only once their turn ends', async (t) => {
  const voice = await mount(t, [], 'api_key');
  await voice.act(() => voice.live().start());
  await voice.say({ type: 'session.started' }, { type: 'session.input_transcript.delta', delta: 'hello' });
  assert.deepEqual(voice.live().turns.visible, []);
  await voice.say({ type: 'session.output_transcript.delta', delta: 'hi' });
  assert.deepEqual(voice.live().turns.visible.map((turn) => turn.speaker), ['user', 'voice']);
});

test('a Codex call the daemon ends says why', async (t) => {
  const voice = await mount(t);
  await voice.act(() => voice.live().start());
  await voice.poll({ events: [], ended: { error: { error: 'x', code: 'gpt_live_codex_usage_limit' } } });
  await voice.until(() => voice.live().state === 'idle', 'the end of the call');
  assert.match(voice.live().error, /limit/i);
});
