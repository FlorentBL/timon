import assert from 'node:assert/strict';
import { test } from 'node:test';

import { levelOf, QUIET, sphereLook, stepActivity, type Activity } from './activity';

const TICK = 50;

/** Levels held one tick each, from `start`; returns what was heard at each. */
function hear(levels: Array<{ mic?: number; remote?: number }>, activity: Activity = QUIET, start = 0) {
  const user: boolean[] = [];
  const voice: boolean[] = [];
  let next = activity;
  levels.forEach(({ mic = 0, remote = 0 }, i) => {
    next = stepActivity(next, { mic, remote }, start + i * TICK);
    user.push(next.user.open);
    voice.push(next.voice.open);
  });
  return { activity: next, user, voice };
}

const times = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);

test('the level of a frame: silence is zero, a full swing is one', () => {
  assert.equal(levelOf(new Uint8Array(64).fill(128)), 0);
  assert.equal(levelOf(new Uint8Array(64).fill(0)), 1);
});

test('the user is heard once their sound holds, and a click is not', () => {
  assert.deepEqual(hear([{ mic: 0.3 }, { mic: 0.3 }, {}, {}]).user, [false, false, false, false]);
  assert.deepEqual(hear(times(5, { mic: 0.1 })).user, [false, false, false, true, true]);
});

test('a dip between syllables keeps the user heard, a silence does not', () => {
  const talking = hear(times(5, { mic: 0.1 })).activity;
  assert.deepEqual(hear([{ mic: 0.02 }, {}, {}, { mic: 0.1 }], talking, 250).user, [true, true, true, true]);
  const quiet = hear(times(20, {}), talking, 250).user;
  assert.equal(quiet[11], true);
  assert.equal(quiet[13], false);
});

test('the echo of the voice does not pass for the user, a voice over it does', () => {
  assert.deepEqual(hear(times(6, { remote: 0.2, mic: 0.05 })).user, times(6, false));
  const cutIn = hear(times(6, { remote: 0.2, mic: 0.12 }));
  assert.equal(cutIn.user.at(-1), true);
  assert.equal(cutIn.voice.at(-1), true);
});

test('the voice is audible with its sound, and a short gap between words is nothing', () => {
  const speaking = hear([{ remote: 0.1 }]);
  assert.deepEqual(speaking.voice, [true]);
  assert.deepEqual(hear(times(5, {}), speaking.activity, 50).voice, times(5, true));
  assert.equal(hear(times(15, {}), speaking.activity, 50).voice.at(-1), false);
});

test('the user is shown over the voice and over the wait, and the sphere then goes back', () => {
  const look = (userTalking: boolean, voiceAudible: boolean, waiting: boolean) => sphereLook({ userTalking, voiceAudible, waiting });
  assert.deepEqual(look(true, true, true), { state: 'listening', hear: 'mic' });
  assert.deepEqual(look(false, true, true), { state: 'speaking', hear: 'remote' });
  assert.deepEqual(look(false, false, true), { state: 'thinking', hear: 'mic' });
  assert.deepEqual(look(false, false, false), { state: 'listening', hear: 'mic' });
});
