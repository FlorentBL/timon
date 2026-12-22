import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  airOf, ease, follow, levelFromDb, looksAlike, loudnessDb, restingMotion, SILENCE_DB, stepMotion, syntheticLevel, type Heard, type Motion,
} from './voice-sphere-motion';
import type { VoiceSphereState } from './voice-sphere-palette';

const RATES = [30, 60, 120];
const near = (actual: number, expected: number, tolerance: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} is not within ${tolerance} of ${expected}`);

/** Plays `ms` of a sound at a frame rate; `db` gives its loudness over time. */
function play(state: VoiceSphereState, ms: number, fps: number, db: ((ms: number) => number) | null, options: { from?: Motion; reduced?: boolean } = {}) {
  let motion = options.from ?? restingMotion(state);
  const trace: Motion[] = [];
  const step = 1000 / fps;
  for (let i = 1; i <= Math.round(ms / step); i += 1) {
    const heard: Heard | null = db ? { db: db(i * step), air: 0.2 } : null;
    motion = stepMotion(motion, { state, heard, reduced: options.reduced ?? false }, step);
    trace.push(motion);
  }
  return { motion, trace };
}

test('loudness: digital silence, a full swing, and halving the swing is 6 dB', () => {
  assert.equal(loudnessDb(new Float32Array(64)), SILENCE_DB);
  assert.equal(loudnessDb(new Float32Array(64).fill(1)), 0);
  near(loudnessDb(new Float32Array(64).fill(0.5)), -6.02, 0.01, 'half');
});

test('air: a hiss has it, a vowel does not, silence is nothing', () => {
  const spectrum = (loud: (hz: number) => boolean) =>
    Float32Array.from({ length: 1024 }, (_, i) => (loud((i * 24000) / 1024) ? -20 : -100));
  assert.ok(airOf(spectrum((hz) => hz > 4000), 48000) > 0.95);
  assert.ok(airOf(spectrum((hz) => hz > 100 && hz < 1500), 48000) < 0.05);
  assert.equal(airOf(new Float32Array(1024).fill(-Infinity), 48000), 0);
});

test('easing lands in the same place whatever the frame rate', () => {
  for (const [from, to] of [[0, 1], [1, 0]] as const) {
    const after = RATES.map((fps) => {
      let value = from as number;
      for (let i = 0; i < fps / 5; i += 1) value = follow(value, to, 1000 / fps, { up: 40, down: 240 });
      return value;
    });
    for (const value of after) near(value, after[0]!, 1e-9, `${from} to ${to}`);
  }
  near(ease(0, 1, 100, 100), 0.632, 0.001, 'one tau');
});

test('the sphere moves alike at 30, 60 and 120 images a second', () => {
  const syllables = (ms: number) => (Math.sin(ms / 45) > -0.2 ? -18 : -60);
  for (const state of ['listening', 'speaking', 'thinking'] as const) {
    const ends = RATES.map((fps) => play(state, 3000, fps, syllables).motion);
    for (const end of ends) {
      near(end.swell, ends[2]!.swell, 0.06, `${state} swell`);
      // Distance covered: a sum over the samples of a sound that jumps.
      near(end.flow / ends[2]!.flow, 1, 0.03, `${state} flow`);
      near(end.drift, ends[2]!.drift, 0.05 * Math.abs(ends[2]!.drift), `${state} drift`);
    }
  }
});

test('a voice lights the sphere within a tenth of a second and leaves it gently', () => {
  const loud = play('speaking', 1000, 60, () => -16);
  assert.ok(loud.trace[5]!.level > 0.7 * loud.motion.level, 'fast attack');
  const quiet = play('speaking', 1500, 60, () => SILENCE_DB, { from: loud.motion });
  assert.ok(quiet.trace[5]!.level > 0.5 * loud.motion.level, 'soft release');
  assert.ok(quiet.motion.level < 0.01, 'back to rest');
});

test('a held vowel does not tremble', () => {
  // What is left of the wave in a 40 ms window: half a decibel each way.
  const { trace } = play('speaking', 3000, 60, (ms) => -18 + 0.5 * Math.sin(ms * 1.7));
  const held = trace.slice(90).map((m) => m.level);
  assert.ok(Math.max(...held) - Math.min(...held) < 0.05);
});

test('a soft voice moves the sphere nearly as much as a loud one, a quiet room does not', () => {
  const soft = play('listening', 2000, 60, () => -27).motion.level;
  const loud = play('listening', 2000, 60, () => -9).motion.level;
  assert.ok(soft > 0.7 && loud > 0.9, `${soft} ${loud}`);
  assert.equal(play('listening', 2000, 60, () => -52).motion.level, 0);
  assert.equal(levelFromDb(SILENCE_DB, -24), 0);
});

test('speaking follows the voice it is given: silence between words is seen', () => {
  assert.ok(play('speaking', 1500, 60, () => SILENCE_DB).motion.level < 0.01);
  const alone = play('speaking', 4000, 60, null).trace.map((m) => m.level);
  assert.ok(Math.max(...alone) > 0.4 && Math.min(...alone.slice(60)) < 0.3, 'its own rhythm without an analyser');
});

test('the synthetic rhythm stays in range and never freezes', () => {
  for (const state of ['listening', 'speaking', 'thinking'] as const) {
    const values = Array.from({ length: 600 }, (_, i) => syntheticLevel(state, i / 30));
    assert.ok(values.every((v) => v >= 0 && v <= 1), state);
    assert.ok(Math.max(...values) - Math.min(...values) > 0.08, state);
  }
});

test('sound shows through the beat of thinking', () => {
  const still = play('thinking', 2000, 60, () => SILENCE_DB).motion;
  const heard = play('thinking', 2000, 60, () => -16).motion;
  assert.ok(still.level > 0.05, 'the beat goes on in silence');
  assert.ok(heard.level > still.level + 0.2);
});

test('each situation has its own movement of light', () => {
  const voice = (ms: number) => (Math.sin(ms / 45) > -0.2 ? -18 : -60);
  const of = (state: VoiceSphereState, db: (ms: number) => number) => play(state, 2000, 60, db).motion;
  const waiting = of('listening', () => SILENCE_DB);
  const heard = of('listening', voice);
  const speaking = of('speaking', voice);
  const thinking = of('thinking', () => SILENCE_DB);
  assert.ok(speaking.drift > 0.5, 'a voice sends its light out');
  assert.ok(heard.drift < waiting.drift && waiting.drift < 0, 'listening draws it in, more so when there is a voice to hear');
  assert.deepEqual([waiting.twist, speaking.twist, thinking.twist], [0, 0, 1], 'only thinking winds it');
});

test('two images are alike only when nothing visible moved', () => {
  const rest = restingMotion('listening');
  assert.ok(looksAlike(rest, { ...rest, seconds: 3, referenceDb: -12 }));
  for (const change of [{ level: 0.01 }, { body: 1 }, { flow: 0.01 }, { swell: 0.01 }, { twist: 0.5 }]) {
    assert.ok(!looksAlike(rest, { ...rest, ...change }), JSON.stringify(change));
  }
});

test('reduced motion: nothing travels or swells, the light still answers', () => {
  const { motion, trace } = play('speaking', 2000, 60, () => -16, { reduced: true });
  assert.deepEqual([motion.flow, motion.orbit, motion.drift, motion.swell], [0, 0, 0, 0]);
  assert.ok(motion.level > 0.5);
  assert.ok(Math.max(...trace.map((m, i) => m.level - (trace[i - 1]?.level ?? 0))) < 0.1, 'no flash');
});

test('comets keep one calm pace, whoever speaks and whatever the state', () => {
  const loud = (ms: number) => (Math.sin(ms / 45) > -0.2 ? -12 : -60);
  const ways = (['listening', 'speaking', 'thinking'] as const).flatMap((state) => [loud, () => SILENCE_DB]
    .map((db) => play(state, 3000, 60, db).trace.map((m, i, all) => m.orbit - (all[i - 1]?.orbit ?? 0))));
  const steps = ways.flat();
  assert.ok(Math.max(...steps) - Math.min(...steps) < 1e-9, 'every image moves them as much');
  near(steps[0]! * 60, 0.32, 1e-6, 'pace');
});

test('orbits open and close without a rush', () => {
  const from = play('listening', 1000, 60, () => SILENCE_DB).motion;
  const { trace } = play('thinking', 4000, 60, () => SILENCE_DB, { from });
  const moved = trace.map((m, i) => Math.abs(m.orbits - (trace[i - 1] ?? from).orbits));
  // At the widest orbit, slower than the comet's own way along it.
  assert.ok(Math.max(...moved) * 60 < 0.32 * 0.62, String(Math.max(...moved) * 60));
  near(trace.at(-1)!.orbits, 0.8, 0.01, 'settled');
});

test('a hitch leaves the comets where they were; a slow device moves them at the right speed', () => {
  const step = (motion: Motion, ms: number) => stepMotion(motion, { state: 'speaking', heard: null, reduced: false }, ms);
  let motion = restingMotion('speaking');
  for (let i = 0; i < 60; i += 1) motion = step(motion, 1000 / 60);
  for (const hitch of [300, 800, 5_000]) {
    const after = step(motion, hitch);
    assert.ok(after.orbit - motion.orbit <= 0.0321, `${hitch} ms: moved by ${after.orbit - motion.orbit}`);
    const next = step(after, 1000 / 60);
    near(next.orbit - after.orbit, 0.32 / 60, 1e-9, 'and goes on at the same pace');
  }
  for (const fps of [2, 4, 8]) {
    let slow = step(motion, 1000 / fps);
    const start = slow.orbit;
    for (let i = 0; i < fps * 4; i += 1) slow = step(slow, 1000 / fps);
    near(slow.orbit - start, 0.32 * 4, 1e-6, `${fps} images a second`);
  }
});

test('time spent in the background is not caught up with', () => {
  const away = stepMotion(restingMotion('speaking'), { state: 'speaking', heard: null, reduced: false }, 60_000);
  assert.ok(away.flow < 0.2);
});
