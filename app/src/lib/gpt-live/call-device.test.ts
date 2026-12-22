import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { createSphereMeter } from '../voice-sphere-meter';
import { inboundAudio, openCallDevice, routeName, type CallNavigator, type PlaybackReport, type StatsReport } from './call-device';

/** A player that answers as told: refuses, stays paused, or lets time run. */
function player(behaviour: { refuse?: string; stuck?: boolean } = {}) {
  const element = {
    autoplay: false,
    srcObject: null as unknown,
    paused: true,
    muted: false,
    volume: 1,
    readyState: 4,
    currentTime: 0,
    plays: 0,
    behaviour,
    async play() {
      element.plays += 1;
      // The first play has no source yet: it says nothing.
      if (element.srcObject === null) throw Object.assign(new Error('no source'), { name: 'NotSupportedError' });
      if (element.behaviour.refuse) throw Object.assign(new Error('refused'), { name: element.behaviour.refuse });
      if (!element.behaviour.stuck) element.paused = false;
    },
    tick() { if (!element.paused) element.currentTime += 1; },
  };
  return element;
}

const received = (bytes: number, energy = 0.5): StatsReport => [
  { type: 'inbound-rtp', kind: 'audio', bytesReceived: bytes, totalAudioEnergy: energy },
  { type: 'outbound-rtp', kind: 'audio', bytesReceived: 9 },
];

function open(t: TestContext, element = player(), navigator: CallNavigator = {}, visible = { now: true }) {
  const warn = t.mock.method(console, 'warn', () => {});
  const reports: PlaybackReport[] = [];
  const blocked: boolean[] = [];
  const device = openCallDevice({
    element, navigator, source: 'codex',
    onBlocked: (value) => blocked.push(value),
    send: (report) => reports.push(report),
    visible: () => visible.now,
    now: () => 0,
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const look = async (stats: StatsReport | null) => { element.tick(); device.look(stats, false); await settle(); };
  return { element, device, reports, blocked, warn, look, settle };
}

test('the player is started inside the gesture, before there is anything to play', (t) => {
  const element = player();
  open(t, element);
  assert.equal(element.plays, 1);
  assert.equal(element.autoplay, true);
});

test('a voice that plays offers nothing, and the call ends on one summary', async (t) => {
  const call = open(t);
  call.device.listening('Speakerphone');
  call.device.attach('stream');
  await call.settle();
  call.device.voiceSpoke();
  for (let i = 1; i <= 6; i += 1) await call.look(received(1_000 * i));
  assert.equal(call.blocked.length, 0);
  assert.equal(call.reports.length, 0);
  call.device.close();
  assert.equal(call.element.srcObject, null);
  assert.deepEqual(call.reports.map((r) => [r.when, r.verdict, r.bytes, r.mic, r.blocked]), [['end', 'played', 6_000, 'speakerphone', false]]);
  assert.equal(call.warn.mock.callCount(), 0);
});

test('a refused play offers the action, and a tap starts the voice', async (t) => {
  const element = player({ refuse: 'NotAllowedError' });
  const call = open(t, element);
  call.device.attach('stream');
  await call.settle();
  assert.deepEqual(call.blocked, [true]);
  assert.equal(call.reports[0]?.refusal, 'NotAllowedError');
  element.behaviour.refuse = undefined;
  call.device.resume();
  await call.settle();
  assert.deepEqual(call.blocked, [true, false]);
  // One console line per call, whatever follows.
  element.behaviour.refuse = 'NotAllowedError';
  call.device.resume();
  await call.settle();
  assert.equal(call.warn.mock.callCount(), 1);
  assert.equal(call.reports.length, 1);
});

test('sound that arrives in a player that stays paused is told apart from silence', async (t) => {
  const call = open(t, player({ stuck: true }));
  call.device.attach('stream');
  await call.settle();
  await call.look(received(500));
  assert.deepEqual(call.blocked, []);
  await call.look(received(900));
  assert.deepEqual(call.blocked, [true]);
  assert.equal(call.reports[0]?.verdict, 'received_not_played');
  assert.equal(call.reports[0]?.paused, true);
});

test('a voice that spoke with nothing received is reported, without any action to tap', async (t) => {
  const call = open(t);
  call.device.attach('stream');
  await call.settle();
  call.device.voiceSpoke();
  for (let i = 0; i < 3; i += 1) await call.look(received(0, 0));
  assert.equal(call.reports.length, 0);
  await call.look(received(0, 0));
  assert.equal(call.reports[0]?.verdict, 'nothing_received');
  assert.deepEqual(call.blocked, []);
});

test('a hidden page accuses nobody; coming back plays again and keeps the screen on', async (t) => {
  let locks = 0;
  let released = 0;
  const session = { type: 'auto' };
  const navigator: CallNavigator = {
    wakeLock: { request: async () => { locks += 1; return { release: async () => { released += 1; } }; } },
    audioSession: session,
    mediaDevices: { enumerateDevices: async () => [
      { kind: 'audioinput', label: 'Bluetooth headset' },
      { kind: 'audioinput', label: 'Jane’s microphone' },
      { kind: 'audiooutput', label: 'Speaker' },
    ] },
  };
  const visible = { now: false };
  const call = open(t, player({ stuck: true }), navigator, visible);
  assert.equal(session.type, 'play-and-record');
  call.device.listening('');
  call.device.attach('stream');
  await call.settle();
  for (let i = 1; i <= 4; i += 1) await call.look(received(i * 100));
  assert.deepEqual(call.blocked, []);

  visible.now = true;
  const plays = call.element.plays;
  call.device.back();
  await call.settle();
  assert.equal(call.element.plays, plays + 1);
  assert.equal(locks, 2);

  call.device.close();
  await call.settle();
  assert.equal(session.type, 'auto');
  assert.equal(released, 1);
  assert.deepEqual(call.reports.at(-1)?.inputs, ['bluetooth', 'other']);
});

test('a call that never had sound to play reports nothing', (t) => {
  const call = open(t);
  call.device.close();
  assert.deepEqual(call.reports, []);
});

test('only the audio received counts, and only known route names are told', () => {
  assert.deepEqual(inboundAudio([
    { type: 'inbound-rtp', kind: 'video', bytesReceived: 7 },
    { type: 'inbound-rtp', mediaType: 'audio', bytesReceived: 3 },
  ]), { bytes: 3, energy: null });
  assert.deepEqual(
    ['Headset earpiece', 'Wired headset', 'USB audio', 'Default - Built-in', 'My AirPods'].map(routeName),
    ['earpiece', 'wired', 'usb', 'default', 'other'],
  );
});

/** A call on a clock the test moves. */
function timed(t: TestContext, navigator: CallNavigator = {}, system?: { title: string; hangUp: () => void }) {
  t.mock.method(console, 'warn', () => {});
  const element = player();
  const reports: PlaybackReport[] = [];
  const clock = { at: 0 };
  const device = openCallDevice({
    element, navigator, source: 'codex', system,
    onBlocked: () => {}, send: (report) => reports.push(report), now: () => clock.at,
  });
  const look = async (seconds: number, bytes: number) => {
    clock.at += seconds * 1_000;
    element.tick();
    device.look(received(bytes), false);
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { element, device, reports, clock, look };
}

test('a frozen page is told apart: what arrived and played while it ran nothing', async (t) => {
  const call = timed(t);
  const listeners: Array<() => void> = [];
  call.device.listening('', { muted: false, addEventListener: (_, listener) => listeners.push(listener) });
  call.device.attach('stream');
  await call.look(1, 1_000);
  call.device.hide();
  call.device.hide();
  // Frozen for a minute: the player went on by itself, the page did nothing.
  call.clock.at += 60_000;
  call.element.currentTime += 58;
  call.device.back();
  await call.look(0, 500_000);
  // A second period, during which the phone cuts the microphone.
  call.device.hide();
  await call.look(5, 500_000);
  listeners[0]!();
  call.clock.at += 5_000;
  call.device.back();
  await call.look(1, 500_000);
  call.device.close();
  assert.deepEqual(call.reports.at(-1)?.hidden, {
    periods: 2, seconds: 70, longestGap: 60, bytes: 499_000, energy: 0, playedSeconds: 61, micMuted: true,
  });
});

test('a call that ends off screen still says what it knows, one never left says nothing', async (t) => {
  const stayed = timed(t);
  stayed.device.attach('stream');
  stayed.device.close();
  assert.equal(stayed.reports[0]?.hidden, undefined);

  const gone = timed(t);
  gone.device.attach('stream');
  await gone.look(1, 1_000);
  gone.device.hide();
  await gone.look(30, 4_000);
  gone.device.close();
  assert.deepEqual(gone.reports[0]?.hidden, {
    periods: 1, seconds: 30, longestGap: 30, bytes: 3_000, energy: 0, playedSeconds: 1, micMuted: false,
  });
});

test('the call is declared to the system, with a hang-up, and withdrawn at its end', (t) => {
  const handlers = new Map<string, (() => void) | null>();
  const mediaSession = {
    metadata: null as unknown,
    playbackState: 'none',
    setActionHandler(action: string, handler: (() => void) | null) {
      // A system that does not know an action throws.
      if (action === 'stop') throw new TypeError('unsupported');
      handlers.set(action, handler);
    },
  };
  let hungUp = 0;
  const call = timed(t, { mediaSession }, { title: 'Voice', hangUp: () => { hungUp += 1; } });
  assert.equal(mediaSession.playbackState, 'none');
  call.device.attach('stream');
  assert.equal(mediaSession.playbackState, 'playing');
  handlers.get('hangup')?.();
  assert.equal(hungUp, 1);
  call.device.close();
  assert.deepEqual([mediaSession.playbackState, mediaSession.metadata, handlers.get('hangup')], ['none', null, null]);
});

test('the report says how the sphere ran during this call, not the one before', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const meter = createSphereMeter();
  const draw = (elapsedMs: number) => meter.image({ elapsedMs, allowedMs: 17, rung: 2, frameMs: 1000 / 60 });
  draw(900);
  const reports: PlaybackReport[] = [];
  const call = () => openCallDevice({
    element: player(), navigator: {}, source: 'codex', onBlocked: () => {}, send: (report) => reports.push(report), sphere: meter,
  });
  const first = call();
  first.voiceSpoke();
  first.close();
  assert.equal(reports[0]?.sphere, null, 'nothing drawn yet');

  const second = call();
  second.voiceSpoke();
  draw(0);
  for (const ms of [20, 20, 40]) draw(ms);
  second.close();
  assert.deepEqual([reports[1]?.sphere?.images, reports[1]?.sphere?.worstMs, reports[1]?.sphere?.rung], [4, 40, 2]);
});
