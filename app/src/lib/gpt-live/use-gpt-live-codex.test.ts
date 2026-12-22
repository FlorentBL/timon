// french-ok-file: sequences seen in French voice calls, replayed as recorded
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import '../i18n-test-locales';
import { waitUntil } from '../test-wait';
import { turnText, type VoiceSpeaker, type VoiceTurn } from './bridge';
import { OPENING, READING, REQUEST, REQUESTED, WAITING } from './codex-events.fixture';
import { voiceBubble, withJournaled, withLiveTurns, withoutDelegated } from './thread';
import type { GptLiveSource, LiveDelegation, LiveHistoryMessage } from './use-gpt-live';

type Bubble = { id: string; role: 'user' | 'agent'; voice?: VoiceSpeaker; content: string };
type ThreadEvent =
  | { type: 'user' | 'agent'; id: string; text: string }
  | { type: 'voice'; id: string; speaker: VoiceSpeaker; text: string; relay: boolean };

/** One event of a mission's history, as the chat draws it. */
function replay(thread: Bubble[], event: ThreadEvent): Bubble[] {
  if (event.type !== 'voice') return [...thread, { id: event.id, role: event.type, content: event.text }];
  if (event.relay) return thread;
  return withJournaled(thread, event.id, event.text, () => voiceBubble(event.id, event.speaker, event.text));
}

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
  // The display only moves when the test says so.
  const frames = new Map<number, () => void>();
  let frameId = 0;
  install('requestAnimationFrame', (paint: () => void) => { frames.set(frameId += 1, paint); return frameId; });
  install('cancelAnimationFrame', (id: number) => { frames.delete(id); });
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
  // The chat thread as the page keeps it, and the events a reload replays.
  const events: ThreadEvent[] = [];
  let thread: Bubble[] = [];
  const record = (event: ThreadEvent) => {
    events.push(event);
    thread = replay(thread, event);
  };
  let renders = 0;
  function Probe() {
    renders += 1;
    const session = useGptLive({
      source,
      history: () => history,
      facts: () => ({ agent: 'Tim', backend: 'Claude' }),
      onDelegation: async (d) => {
        delegations.push(d);
        thread = withoutDelegated(thread, d);
        // The message reaches the thread by the daemon's echo, a moment later.
        await null;
        record({ type: 'user', id: d.id, text: d.request });
      },
      onJournal: (turns) => {
        journal.push(...turns);
        for (const turn of turns) record({ type: 'voice', id: turn.id, speaker: turn.speaker, text: turnText(turn), relay: !!turn.relay });
      },
      onTurns: (visible) => {
        thread = withLiveTurns(thread, visible, (text) => text.replace(/\s+/g, ' ').trim(), (bubble) => bubble);
      },
    });
    live.current = session;
    return null;
  }
  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => { root.render(React.createElement(Probe)); });
  const act = (run: () => unknown) => React.act(async () => { await run(); });
  // Also after a failure: a live session keeps a timer running.
  t.after(() => act(() => root.unmount()));
  const receive = (event: Record<string, unknown>) => {
    channel.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(event) }));
  };
  const paint = () => act(() => {
    const due = [...frames.values()];
    frames.clear();
    for (const run of due) run();
  });
  /** Each event on screen before the next one. */
  const say = async (...events: Array<Record<string, unknown>>) => {
    for (const event of events) {
      await act(() => receive(event));
      await paint();
    }
  };
  const shownAs = (bubbles: Bubble[]) => bubbles.map((bubble) => `${bubble.voice ?? (bubble.role === 'user' ? 'message' : 'agent')}: ${bubble.content}`);
  return {
    delegations,
    journal,
    screen: () => shownAs(thread),
    reloaded: () => shownAs(events.reduce(replay, [] as Bubble[])),
    agentWrites: (text: string) => record({ type: 'agent', id: 'agent-1', text }),
    requests,
    onChannel,
    say,
    /** Events received one by one while the display draws nothing. */
    burst: async (...events: Array<Record<string, unknown>>) => { for (const event of events) await act(() => receive(event)); },
    paint,
    /** Renders of the page during `run`. */
    rendersOf: async (run: () => Promise<unknown>) => {
      const before = renders;
      await run();
      return renders - before;
    },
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
  assert.match(opened.instructions, /Facts about this mission:\n- Agent: Tim\n- Backend: Claude\n/);
  assert.doesNotMatch(opened.instructions, /Model:/);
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
  assert.deepEqual(voice.spoken(), [{ text: 'Il y a deux fichiers.', kind: 'answer', delegationId: 'item_z' }]);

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

test('the daemon is named the mission of a delegation once, and told when the page leaves the screen', async (t) => {
  const voice = await mount(t);
  await voice.act(() => voice.live().start());
  await voice.say(...OPENING, ...REQUESTED);
  const [delegation] = voice.delegations;
  await voice.act(() => {
    voice.live().expect('unknown', 'mission-1', 'Nothing.');
    voice.live().expect(delegation!.id, 'mission-1', 'Nothing.');
    voice.live().expect(delegation!.id, 'mission-1', 'Nothing.');
  });
  const posted = (path: string) => voice.requests.filter((request) => request.url.endsWith(path)).map((request) => request.body);
  assert.deepEqual(posted('/delegations'), [
    { delegationId: delegation!.id, missionId: 'mission-1', request: REQUEST, fallback: 'Nothing.' },
  ]);

  let visibility = 'hidden';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  const change = () => document.dispatchEvent(new window.Event('visibilitychange'));
  await voice.act(change);
  visibility = 'visible';
  await voice.act(change);
  assert.deepEqual(posted('/visibility'), [{ hidden: true }, { hidden: false }]);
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

const heard = (start_ms: number, end_ms: number, text: string) => ({ type: 'input_transcript.added', start_ms, end_ms, item: { id: `in_${start_ms}`, text } });
const spoke = (start_ms: number, end_ms: number, text: string) => ({ type: 'output_transcript.added', start_ms, end_ms, item: { id: `out_${start_ms}`, text } });
const handOver = (offset_ms: number, text: string) => ({ type: 'delegation.created', offset_ms, item: { id: 'item_d', type: 'delegation', target: 'client', content: [{ type: 'input_text', text }] } });

/** A call seen on screen: the voice talking over the end of the sentence, and a
 *  delegation that only carries that end. */
const OVERLAPPED = [
  heard(47_200, 48_000, 'Pour le mobile'),
  heard(49_200, 54_400, ', envoie un coder sous Opus 5.6 avec Claude Il y a eu'),
  heard(54_400, 55_600, ' des grosses améliorations de'),
  spoke(56_400, 57_200, ' J’ai déjà un indice'),
  heard(57_200, 57_400, ' Donc,'),
  spoke(57_200, 57_400, ' : sur'),
  heard(57_400, 57_800, ' je pense qu\'il'),
  spoke(57_600, 58_000, ' écran tactile'),
];
const WHOLE = 'Pour le mobile, envoie un coder sous Opus 5.6 avec Claude Il y a eu des grosses améliorations de Donc, je pense qu\'il peut';

for (const [variant, late] of [['the last word only in the delegation', []], ['the last word heard too', [heard(57_800, 58_000, ' peut')]]] as const) {
  test(`talked over, ${variant}: one message, one voice bubble, then the agent`, async (t) => {
    const voice = await mount(t);
    await voice.act(() => voice.live().start());
    await voice.say({ type: 'session.started' }, ...OVERLAPPED, ...late);
    assert.deepEqual(voice.screen(), []);
    await voice.say(handOver(58_100, 'je pense qu\'il peut'));
    assert.equal(voice.delegations[0]?.request, WHOLE);
    await voice.until(() => voice.screen().length === 2, 'the message, then what was said over it');
    await voice.act(() => voice.agentWrites('Je lance le coder.'));
    await voice.say(spoke(58_200, 73_400, ', le halo et le lissage sont désactivés.'));
    await voice.act(() => voice.live().stop());

    const expected = [
      `message: ${WHOLE}`,
      'voice: J’ai déjà un indice : sur écran tactile, le halo et le lissage sont désactivés.',
      'agent: Je lance le coder.',
    ];
    assert.deepEqual(voice.screen(), expected);
    assert.deepEqual(voice.reloaded(), expected);
  });
}

test('a question the voice answered is not glued onto the next request', async (t) => {
  const voice = await mount(t);
  await voice.act(() => voice.live().start());
  await voice.say(
    { type: 'session.started' },
    heard(1_000, 2_000, 'Quelle heure est-il ?'),
    spoke(2_300, 5_000, ' Il est quinze heures trente passées.'),
    heard(8_000, 9_000, ' Lance les tests'),
    handOver(9_100, 'Lance les tests'),
  );
  assert.equal(voice.delegations[0]?.request, 'Lance les tests');
  assert.match(voice.delegations[0]?.context ?? '', /Quelle heure est-il/);
  await voice.until(() => voice.screen().includes('message: Lance les tests'), 'the request');
  await voice.act(() => voice.live().stop());
  const expected = [
    'user: Quelle heure est-il ?',
    'voice: Il est quinze heures trente passées.',
    'message: Lance les tests',
  ];
  assert.deepEqual(voice.screen(), expected);
  assert.deepEqual(voice.reloaded(), expected);
});

const delta = (speaker: 'input' | 'output', text: string) => ({ type: `session.${speaker}_transcript.delta`, delta: text });

test('words the screen does not show render nothing', async (t) => {
  for (const source of ['api_key', 'codex'] as const) {
    await t.test(source, async (tt) => {
      const voice = await mount(tt, [], source);
      const said = (i: number) => (source === 'codex' ? heard(i * 100, i * 100 + 90, ` word${i}`) : delta('input', ` word${i}`));
      await voice.act(() => voice.live().start());
      await voice.say({ type: 'session.started' }, said(1));
      assert.equal(await voice.rendersOf(() => voice.say(...[2, 3, 4, 5].map(said))), 0);
      await voice.act(() => voice.live().stop());
      if (source === 'api_key') await voice.say({ type: 'session.closed' });
      assert.deepEqual(lines(voice.journal), [['user', 'word1 word2 word3 word4 word5', false]]);
    });
  }
});

test('an answer read aloud renders nothing while it is read', async (t) => {
  const voice = await mount(t, [], 'api_key');
  await voice.act(() => voice.live().start());
  await voice.say({ type: 'session.started' });
  await voice.act(() => voice.live().reply('d1', 'Two files.', true));
  await voice.say(delta('output', 'Two'));
  assert.equal(await voice.rendersOf(() => voice.say(delta('output', ' files'), delta('output', '.'))), 0);
  assert.deepEqual(voice.screen(), []);
});

test('words of the voice render once a frame, however many fragments bring them', async (t) => {
  const voice = await mount(t, [], 'api_key');
  await voice.act(() => voice.live().start());
  await voice.say({ type: 'session.started' });
  assert.equal(await voice.rendersOf(() => voice.burst(delta('output', 'One'))), 1, 'a new bubble does not wait');
  assert.deepEqual(voice.screen(), ['voice: One']);
  assert.equal(await voice.rendersOf(() => voice.burst(delta('output', ' two'), delta('output', ' three'), delta('output', ' four'))), 0);
  assert.equal(await voice.rendersOf(voice.paint), 1);
  assert.deepEqual(voice.screen(), ['voice: One two three four']);
  assert.equal(await voice.rendersOf(voice.paint), 0);
});

test('words waiting for their frame show at once when the turn ends, is handed over or the call stops', async (t) => {
  const waiting = [delta('output', 'One'), delta('output', ' two')];
  const ends: Array<[string, GptLiveSource, (voice: Awaited<ReturnType<typeof mount>>) => Promise<void>]> = [
    ['the user takes the floor', 'api_key', (voice) => voice.burst(delta('input', 'Wait'))],
    ['a delegation', 'api_key', (voice) => voice.burst({ type: 'session.delegation.created', delegation: { id: 'd1' } })],
    ['an answer handed to the voice', 'api_key', (voice) => voice.act(() => voice.live().inform('Done.'))],
    ['a hang-up', 'api_key', (voice) => voice.act(() => voice.live().stop())],
    ['a hang-up through Codex', 'codex', (voice) => voice.act(() => voice.live().stop())],
    ['a call closed from outside', 'api_key', (voice) => voice.burst({ type: 'session.closed' })],
  ];
  for (const [name, source, end] of ends) {
    await t.test(name, async (tt) => {
      const voice = await mount(tt, [], source);
      await voice.act(() => voice.live().start());
      await voice.say({ type: 'session.started' });
      await voice.burst(...(source === 'codex' ? [spoke(0, 100, 'One'), spoke(100, 200, ' two')] : waiting));
      assert.deepEqual(voice.screen(), ['voice: One']);
      await end(voice);
      assert.equal(voice.screen()[0], 'voice: One two');
    });
  }
});

test('the journal is the same whether the display follows or not', async (t) => {
  const events = [
    { type: 'session.started' }, ...OVERLAPPED, heard(57_800, 58_000, ' peut'), handOver(58_100, 'je pense qu\'il peut'),
    spoke(58_200, 60_000, ', le halo'), spoke(60_000, 61_000, ' est coupé.'), heard(64_000, 65_000, ' Merci'), spoke(67_000, 70_000, ' Avec plaisir, à tout à l’heure alors.'),
  ];
  const written: unknown[] = [];
  for (const mode of ['say', 'burst'] as const) {
    await t.test(mode, async (tt) => {
      const voice = await mount(tt);
      await voice.act(() => voice.live().start());
      await voice[mode](...events);
      await voice.act(() => voice.live().stop());
      assert.deepEqual(voice.screen(), voice.reloaded());
      written.push([lines(voice.journal), voice.delegations.map((d) => [d.request, d.context]), voice.screen()]);
    });
  }
  assert.deepEqual(written[1], written[0]);
});
