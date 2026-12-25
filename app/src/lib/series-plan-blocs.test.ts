/**
 * The blocs of the series planner, read the daemon's way (slice 12): a bloc is
 * a part's group, else its title; the card opens each where the pilot
 * proposed it; the answer names every bloc, with models only where the daemon
 * accepts them; an answered card reads its receipt back from its event.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blocAnswer, blocCarriesModels, changedCount, initialBlocChoices, isBlocChoice, planBlocNames, planBlocs, planReceiptOf,
} from './series-plan-blocs';
import type { SeriesPlanFormPayload } from '../components/series-plan-form';

const form: SeriesPlanFormPayload = {
  kind: 'series_plan',
  chantier: 'Job',
  volets: [
    { title: 'Card', group: 'ui' },
    { title: 'Engine' },
    { title: 'List', group: 'ui' },
    { title: 'Order', group: 'later' },
  ],
  blocs: {
    ui: { destination: 'code-self', reason: 'Two interface tasks, one file.' },
    Engine: { destination: 'full' },
    later: { destination: 'full', ready: false, missing: 'Nobody looked at the engine yet.' },
  },
};

test('a bloc is a part\'s group, else its title, in the order of first appearance', () => {
  assert.deepEqual(planBlocNames(form.volets), ['ui', 'Engine', 'later']);
  const blocs = planBlocs(form);
  assert.deepEqual(blocs.map((b) => [b.name, b.parts.map((p) => p.index), b.held]), [['ui', [0, 2], false], ['Engine', [1], false], ['later', [3], true]]);
  assert.equal(blocs[0]!.reason, 'Two interface tasks, one file.');
  assert.equal(blocs[2]!.missing, 'Nobody looked at the engine yet.');
});

test('the card opens on the proposal, a held bloc held, a draft winning, code-group never', () => {
  assert.deepEqual(initialBlocChoices(form), { ui: 'code-self', Engine: 'full', later: 'wait' });
  assert.deepEqual(initialBlocChoices(form, { later: 'here', ui: 'code-group' }), { ui: 'code-self', Engine: 'full', later: 'here' });
  // A card in the earlier shape: the group's pipeline, the form's, then full.
  const old: SeriesPlanFormPayload = { kind: 'series_plan', chantier: 'Job', volets: [{ title: 'A', group: 'g' }, { title: 'B' }], pipeline: 'code-group', group_pipelines: { g: 'ui-flow' } };
  assert.deepEqual(initialBlocChoices(old), { g: 'ui-flow', B: 'full' });
  assert.equal(isBlocChoice('code-group'), false);
  assert.equal(isBlocChoice('NOT AN ID'), false);
});

test('the answer names every bloc; models go where the daemon takes them, a held bloc carries its note', () => {
  const blocs = planBlocs(form);
  const rows = (name: string) => (name === 'ui' ? ['code', 'doc'] as const : ['code', 'review', 'merge', 'doc'] as const);
  const answer = blocAnswer(
    blocs,
    { ui: 'code-self', Engine: 'new-mission', later: 'wait' },
    { later: '  ask me tomorrow ', ui: 'ignored' },
    {
      ui: { 'code:main': { backend: 'claude', model: 'opus' }, 'review:main': { backend: 'claude', model: 'opus' }, 'doc:fallback': { backend: 'codex', model: 'gpt-5.5' } },
      Engine: { 'mission:main': { backend: 'codex', model: 'gpt-5.5' }, 'code:main': { backend: 'claude', model: 'opus' } },
      later: { 'code:main': { backend: 'claude', model: 'opus' } },
    },
    rows,
  );
  assert.deepEqual(answer, {
    mode: 'kanban-full',
    roles: {},
    blocs: { ui: { kind: 'pipeline', pipeline: 'code-self' }, Engine: { kind: 'new-mission' }, later: { kind: 'wait', note: 'ask me tomorrow' } },
    groups: {
      ui: { code: { backend: 'claude', model: 'opus' }, doc: { fallbackBackend: 'codex', fallbackModel: 'gpt-5.5' } },
      Engine: { mission: { backend: 'codex', model: 'gpt-5.5' } },
    },
  });
  assert.equal(blocAnswer(blocs, { ui: 'here', Engine: 'here', later: 'wait' }, {}, {}, rows).mode, 'sequential-here');
  assert.equal('groups' in blocAnswer(blocs, { ui: 'full', Engine: 'full', later: 'full' }, {}, {}, rows), false);
});

test('a part title too long for a group carries no models; here and wait never do', () => {
  assert.equal(blocCarriesModels('x'.repeat(61), 'full'), false);
  assert.equal(blocCarriesModels('x'.repeat(61), 'new-mission'), true);
  assert.equal(blocCarriesModels('ui', 'here'), false);
  assert.equal(blocCarriesModels('ui', 'wait'), false);
  assert.equal(changedCount({ 'code:main': { backend: 'claude', model: 'opus' }, 'code:fallback': { backend: 'codex', model: 'gpt-5.5' }, 'merge:main': { backend: 'claude', model: 'opus' } }, ['code'], 'full'), 2);
});

test('the receipt reads back from the decision: blocs, destinations, notes and the models changed', () => {
  const decision = {
    behavior: 'allow',
    updatedInput: {
      plan: { groups: { ui: { code: { backend: 'claude', model: 'opus', fallbackBackend: 'codex', fallbackModel: 'gpt-5.5' } } } },
      receipt: {
        round: 2, earlier_tasks: 3,
        blocs: [
          { bloc: 'ui', volets: ['Card', 'List'], destination: { kind: 'pipeline', pipeline: 'code-self' } },
          { bloc: 'later', volets: ['Order'], destination: { kind: 'wait', note: 'tomorrow' }, missing: 'Nobody looked.' },
          { bloc: 'bad', volets: [], destination: { kind: 'elsewhere' } },
        ],
      },
    },
  };
  assert.deepEqual(planReceiptOf(decision), {
    round: 2, earlierTasks: 3,
    blocs: [
      { bloc: 'ui', parts: 2, destination: { kind: 'pipeline', pipeline: 'code-self' }, changed: 2 },
      { bloc: 'later', parts: 1, destination: { kind: 'wait', note: 'tomorrow' }, missing: 'Nobody looked.', changed: 0 },
    ],
  });
  assert.equal(planReceiptOf({ behavior: 'deny' }), null);
  assert.equal(planReceiptOf({ behavior: 'allow', updatedInput: { plan: {} } }), null);
});
