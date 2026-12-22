// french-ok-file: sequences seen in French voice calls, replayed as recorded
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  REPLY_SILENCE_MS, VOICE_GAP_MS, appendFragment, closeIdle, emptyTranscript, flushAll, startRelay, takeDelegation,
  turnText, type Step, type VoiceSpeaker, type VoiceTurn,
} from './bridge';

/** A Codex session driven on its audio clock, which also serves as the local one. */
function session() {
  let step: Step = { state: emptyTranscript(true), journal: [] };
  let seq = 0;
  const journal: VoiceTurn[] = [];
  const take = (next: Step) => { step = next; journal.push(...next.journal); };
  const api = {
    say(speaker: VoiceSpeaker, delta: string, startMs: number, endMs: number) {
      take(appendFragment(step.state, speaker, { delta, startMs, endMs }, endMs, () => `t${++seq}`));
      return api;
    },
    tick(now: number) { take(closeIdle(step.state, now)); return api; },
    answer() { take(startRelay(step.state)); return api; },
    delegate(announced = '') {
      const delegation = takeDelegation(step.state, announced);
      step = { state: delegation.state, journal: [] };
      return delegation;
    },
    hangUp() { take(flushAll(step.state)); return api; },
    get state() { return step.state; },
    lines: () => journal.map((turn) => [turn.speaker, turnText(turn)]),
  };
  return api;
}

test('pauses do not cut what the user says: one block, one line', () => {
  const call = session()
    .say('user', 'Alors je voudrais', 79_000, 82_400).tick(83_700)
    .say('user', ' que tu regardes', 83_800, 86_200).tick(87_500).tick(88_500)
    .say('user', ' le build.', 88_600, 91_000).tick(91_000 + 60_000);
  assert.deepEqual(call.lines(), []);
  assert.equal(call.state.held.length, 0);
  call.hangUp();
  assert.deepEqual(call.lines(), [['user', 'Alors je voudrais que tu regardes le build.']]);
});

test('an acknowledgement does not cut the sentence, and is one line of its own after it', () => {
  const call = session()
    .say('user', 'Voilà, j\'ai recommencé à parler', 101_600, 107_600)
    .say('voice', 'D\'accord', 107_400, 107_600)
    .say('user', ', en', 107_600, 107_800)
    .say('voice', '.', 107_600, 107_800)
    .say('user', '. Ou', 109_000, 109_200)
    .say('voice', '.', 109_100, 109_300)
    .say('user', 'ais, ça fonctionne', 109_200, 110_000);
  assert.deepEqual(call.lines(), []);
  call.hangUp();
  assert.deepEqual(call.lines(), [
    ['user', 'Voilà, j\'ai recommencé à parler, en. Ouais, ça fonctionne'],
    ['voice', 'D\'accord.'],
  ]);
});

test('a long answer closes the sentence and comes after it', () => {
  const call = session()
    .say('user', 'Tu vas bien ?', 1000, 2000)
    .say('voice', ' Oui, très bien,', 2300, 2900)
    .say('voice', ' et toi, comment vas-tu ?', 2900, 4000);
  // The sentence is settled: it is on screen, before the answer.
  assert.deepEqual(call.state.held.map(turnText), ['Tu vas bien ?']);
  assert.equal(call.state.open.voice?.hidden, undefined);
  call.tick(4000 + VOICE_GAP_MS + 1);
  assert.deepEqual(call.lines(), [['user', 'Tu vas bien ?'], ['voice', 'Oui, très bien, et toi, comment vas-tu ?']]);
});

test('a short answer is one once nobody says anything more', () => {
  const call = session().say('user', 'Salut', 1000, 1600).say('voice', ' Salut !', 1900, 2500);
  call.tick(2500 + REPLY_SILENCE_MS);
  assert.deepEqual(call.state.held, []);
  call.tick(2500 + REPLY_SILENCE_MS + 1);
  // Both on screen, the sentence first; written down once the voice turn ends.
  assert.deepEqual(call.state.held.map(turnText), ['Salut']);
  assert.equal(call.state.open.voice?.hidden, undefined);
  call.tick(2500 + VOICE_GAP_MS + 1);
  assert.deepEqual(call.lines(), [['user', 'Salut'], ['voice', 'Salut !']]);
});

test('a new sentence after an answer leaves the answered one out of the request', () => {
  const call = session()
    .say('user', 'Tu vas bien ?', 1000, 2000)
    .say('voice', ' Oui, très bien, et toi, comment vas-tu ?', 2300, 4000)
    .say('user', 'Lance les tests', 4500, 5500);
  const delegation = call.delegate('Lance les tests');
  assert.equal(delegation.request, 'Lance les tests');
  assert.equal(delegation.consumed.length, 1);
  assert.deepEqual(call.lines(), [['user', 'Tu vas bien ?']]);
  call.hangUp();
  // The delegated sentence is never a voice line.
  assert.deepEqual(call.lines(), [['user', 'Tu vas bien ?'], ['voice', 'Oui, très bien, et toi, comment vas-tu ?']]);
});

test('a delegated block gives the whole sentence, even when the service only kept its end', () => {
  const call = session()
    .say('user', 'En fait je voulais dire, quand on parle tous les deux', 10_000, 13_000)
    .say('voice', ' D\'accord', 12_800, 13_000)
    .say('user', ' en même temps, ça coupe.', 13_000, 15_000);
  const delegation = call.delegate(', quand on parle tous les deux en même temps, ça coupe.');
  assert.equal(delegation.request, 'En fait je voulais dire, quand on parle tous les deux en même temps, ça coupe.');
  assert.deepEqual(call.lines(), []);
});

test('the head punctuation of a cut sentence is dropped, its words kept once', () => {
  const only = session().say('user', 'Bonjour', 0, 500);
  assert.equal(only.delegate(', en fait ça coupe').request, 'Bonjour , en fait ça coupe');
  const shared = session().say('user', 'J\'ai recommencé à parler, en', 0, 3000);
  assert.equal(shared.delegate(', en fait ça coupe').request, 'J\'ai recommencé à parler, en fait ça coupe');
  const nothingHeard = session();
  assert.equal(nothingHeard.delegate('. Et ensuite ?').request, 'Et ensuite ?');
});

test('cutting the voice off leaves its words before, and its answer after', () => {
  const call = session()
    .say('voice', ' Voici la liste complète des fichiers du projet', 1000, 4000)
    .say('user', 'Stop, donne', 3500, 4200)
    .say('user', ' juste le nombre', 4200, 5200)
    .say('voice', ' Il y en a douze au total, pas un de plus.', 5900, 7500)
    .tick(7500 + VOICE_GAP_MS + 1);
  assert.deepEqual(call.lines(), [
    ['voice', 'Voici la liste complète des fichiers du projet'],
    ['user', 'Stop, donne juste le nombre'],
    ['voice', 'Il y en a douze au total, pas un de plus.'],
  ]);
});

test('no word heard is lost by a delegation, whatever it announces', () => {
  const heardWords = 'envoie un coder sur le mobile et vérifie le halo';
  const cases: Array<[announced: string, request: string]> = [
    ['', heardWords],
    ['le halo', heardWords],
    ['le halo et le lissage', `${heardWords} et le lissage`],
    [`Bon, ${heardWords}`, `Bon, ${heardWords}`],
    ['puis commit', `${heardWords} puis commit`],
    // The same speech transcribed anew wins; what was heard stays for the agent.
    ['envoie un codeur sur le mobile et vérifie le halo lumineux', 'envoie un codeur sur le mobile et vérifie le halo lumineux'],
  ];
  for (const [announced, request] of cases) {
    const delegation = session().say('user', heardWords, 0, 3000).delegate(announced);
    assert.equal(delegation.request, request, announced);
    const kept = `${delegation.request}\n${delegation.context}`;
    for (const word of heardWords.split(' ')) assert.ok(kept.includes(word), `${announced}: ${word}`);
  }
});

test('the voice talking over a sentence that goes on does not publish it', () => {
  const call = session()
    .say('user', 'Alors pour le mobile', 1000, 3000)
    .say('voice', ' J’ai déjà un indice sur écran tactile', 2500, 3400)
    .say('user', ' je pense qu\'il peut', 3200, 3600);
  assert.equal(call.state.held.length, 0);
  assert.equal(call.state.open.voice?.hidden, true);
  const delegation = call.delegate('je pense qu\'il peut');
  assert.equal(delegation.request, 'Alors pour le mobile je pense qu\'il peut');
  assert.deepEqual(delegation.over.map(turnText), ['J’ai déjà un indice sur écran tactile']);
});

test('a sentence that goes on after the answer showed is absorbed by the message', () => {
  const call = session()
    .say('user', 'Regarde le mobile', 1000, 2000)
    .say('voice', ' Je regarde le rendu sur ton téléphone maintenant', 2500, 4000);
  assert.equal(call.state.held.length, 1);
  call.say('user', ' et la sphère', 2900, 3500);
  const delegation = call.delegate('et la sphère');
  assert.equal(delegation.request, 'Regarde le mobile et la sphère');
  assert.equal(delegation.consumed.length, 1);
  assert.equal(delegation.over.length, 1);
  assert.deepEqual(call.lines(), []);
});

test('an answer read while the user talks does not close their sentence', () => {
  const call = session()
    .say('user', 'Et pendant ce temps', 0, 1000)
    .answer()
    .say('voice', ' Le build est terminé, tout est au vert sur la branche.', 1100, 3000);
  assert.deepEqual(call.lines(), []);
  assert.equal(call.state.open.user?.text, 'Et pendant ce temps');
});
