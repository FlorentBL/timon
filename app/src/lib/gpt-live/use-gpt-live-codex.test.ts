import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import '../i18n-test-locales';
import { waitUntil } from '../test-wait';
import type { LiveDelegation } from './use-gpt-live';

/** The hook against a Codex call: fake WebRTC, fake daemon, no sound. */
async function mount(t: TestContext) {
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
  install('Audio', class { autoplay = false; srcObject: unknown = null; });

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
    if (url.includes('/events?')) return new Promise<Response>((resolve) => { answerPoll = resolve; });
    return new Response(null, { status: 204 });
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { useGptLive } = await import('./use-gpt-live');

  const delegations: LiveDelegation[] = [];
  const live: { current: ReturnType<typeof useGptLive> | null } = { current: null };
  function Probe() {
    live.current = useGptLive({ source: 'codex', onDelegation: (d) => delegations.push(d), onJournal: () => {} });
    return null;
  }
  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => { root.render(React.createElement(Probe)); });
  const act = (run: () => unknown) => React.act(async () => { await run(); });
  // Also after a failure: a live session keeps a timer running.
  t.after(() => act(() => root.unmount()));
  return {
    delegations,
    requests,
    onChannel,
    live: () => live.current!,
    act,
    say: (event: Record<string, unknown>) => act(() => {
      channel.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(event) }));
    }),
    poll: async (body: unknown) => {
      await waitUntil(React.act, () => answerPoll !== null, 'a poll');
      const resolve = answerPoll!;
      answerPoll = null;
      await act(() => resolve(Response.json(body)));
    },
    until: (condition: () => boolean, what: string) => waitUntil(React.act, condition, what),
  };
}

test('a Codex call: the daemon delegates, speaks the answer and hangs up', async (t) => {
  const voice = await mount(t);
  await voice.act(() => voice.live().start());
  await voice.say({ type: 'session.started' });
  assert.equal(voice.live().state, 'live');
  await voice.say({ type: 'session.input_transcript.delta', delta: 'list the files' });

  // Nothing on the channel: the daemon's word is taken after a short wait.
  await voice.poll({ events: [{ seq: 1, type: 'delegation', id: 'server-1', request: 'list files' }], ended: null });
  await voice.until(() => voice.delegations.length === 1, 'the delegation');
  assert.equal(voice.delegations[0]?.request, 'list the files');
  // The same request arriving late on the channel is not a second message.
  await voice.say({ type: 'delegation.created', delegation: { id: 'channel-1' } });
  assert.equal(voice.delegations.length, 1);

  await voice.act(() => voice.live().reply('server-1', 'Two files.', true));
  const speech = voice.requests.find((request) => request.url.endsWith('/speech'));
  assert.deepEqual(speech?.body, { text: 'Two files.', kind: 'answer' });

  await voice.act(() => voice.live().stop());
  assert.equal(voice.live().state, 'idle');
  assert.ok(voice.requests.some((request) => request.method === 'DELETE' && request.url === '/api/ui/gpt-live/codex/calls/call-1'));
  // The daemon holds the call: nothing of this goes on the data channel.
  assert.deepEqual(voice.onChannel, []);
});

test('a Codex call the daemon ends says why', async (t) => {
  const voice = await mount(t);
  await voice.act(() => voice.live().start());
  await voice.poll({ events: [], ended: { error: { error: 'x', code: 'gpt_live_codex_usage_limit' } } });
  await voice.until(() => voice.live().state === 'idle', 'the end of the call');
  assert.match(voice.live().error, /limit/i);
});
