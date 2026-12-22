// french-ok-file: sequences seen in French voice calls, replayed as recorded
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appendFragment, emptyTranscript, flushAll, takeDelegation, turnText, type Step, type VoiceTurn } from './bridge';
import { isNoiseOnly, withoutNoises } from './noises';

/** A call of either source driven on its audio clock. */
function session(blocks: boolean) {
  let step: Step = { state: emptyTranscript(blocks), journal: [] };
  let seq = 0;
  const journal: VoiceTurn[] = [];
  const take = (next: Step) => { step = next; journal.push(...next.journal); };
  const api = {
    say(delta: string, startMs: number, endMs: number) {
      take(appendFragment(step.state, 'user', { delta, startMs, endMs }, endMs, () => `t${++seq}`));
      return api;
    },
    voice(delta: string, startMs: number, endMs: number) {
      take(appendFragment(step.state, 'voice', { delta, startMs, endMs }, endMs, () => `t${++seq}`));
      return api;
    },
    delegate(announced = '') {
      const delegation = takeDelegation(step.state, announced);
      step = { state: delegation.state, journal: [] };
      return delegation;
    },
    lines() {
      take(flushAll(step.state));
      return journal.map((turn) => [turn.speaker, turnText(turn)]);
    },
  };
  return api;
}

test('known sounds go, whole or cut; other brackets stay', () => {
  for (const [written, read] of [
    ['[sniff]Ok', ' Ok'],
    ['bon [cough], oui', 'bon, oui'],
    ['[sigh', ' '],
    ['[sigh Ok', ' Ok'],
    [']Ok, c\'est pas mal', 'Ok, c\'est pas mal'],
    ['iff]Ok', 'Ok'],
    ['voilà [sni', 'voilà '],
    ['[Clears  throat] alors', ' alors'],
    ['ajoute [TODO] dans tableau[0]', 'ajoute [TODO] dans tableau[0]'],
    ['écris [pause du code]', 'écris [pause du code]'],
  ]) assert.equal(withoutNoises(written!), read, written);
  assert.equal(isNoiseOnly('[sniff'), true);
  assert.equal(isNoiseOnly('[laughs].'), true);
  assert.equal(isNoiseOnly('[TODO]'), false);
  assert.equal(isNoiseOnly('...'), false);
});

for (const blocks of [true, false]) {
  const source = blocks ? 'Codex' : 'API key';

  test(`${source}: an annotation cut in two shows nowhere`, () => {
    const call = session(blocks).say('[sniff', 76_000, 76_400).say(']Ok, c\'est pas mal. Et du coup, la sphère…', 77_400, 80_200);
    const delegation = call.delegate(']Ok, c\'est pas mal. Et du coup, la sphère…');
    assert.equal(delegation.request, 'Ok, c\'est pas mal. Et du coup, la sphère…');
    assert.equal(delegation.context, '');
    assert.deepEqual(call.lines(), []);
  });

  test(`${source}: a turn holding only a sound does not exist`, () => {
    const call = session(blocks).say('[sigh', 1_000, 1_400).voice(' Je t\'écoute.', 2_000, 2_600).say(' [cough]', 9_000, 9_300);
    assert.deepEqual(call.lines(), [['voice', 'Je t\'écoute.']]);
  });
}

test('a sound inside a sentence, or after it, leaves its words alone', () => {
  const call = session(true).say('Lance [sn', 0, 500).say('iff] les tests', 500, 900).say(' [sigh', 1_000, 1_300);
  assert.equal(call.delegate().request, 'Lance les tests');
});
