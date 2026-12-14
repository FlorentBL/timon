import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toProjectProblem, type ProjectProblem, type ProjectSignalProblem } from '@/components/project-signal/problems';
import { setLocale } from '@/lib/i18n';
import { cardPrimary, commandsProblem, isAsleep, projectHealth, projectProblems, readProject, SLEEP_AFTER_MS } from './project-health';

setLocale('en');

const NOW = Date.UTC(2026, 11, 2);

function reported(source: string, problem: Partial<ProjectSignalProblem> & Pick<ProjectSignalProblem, 'kind'>): ProjectProblem {
  const p = toProjectProblem(source, { tone: 'attention', label: problem.kind, ...problem });
  assert.ok(p);
  return p;
}

const push = reported('@timon/git', { kind: 'push', order: 20, count: 3, action: { label: 'Push', run: () => {} } });
const stack = reported('@timon/docker-supervision', { kind: 'stopped', order: 10, action: { label: 'Start', run: () => {} } });
const watcher = reported('acme-index', { kind: 'watcher-stopped', tone: 'broken', order: 50, action: { label: 'Restart', run: () => {} } });
const ci = reported('acme-ci', { kind: 'red', tone: 'broken' });

test('a project with nothing reported and no command waiting has no problem and a green dot', () => {
  assert.deepEqual(projectProblems([]), []);
  assert.equal(projectHealth([]), 'ok');
  assert.equal(commandsProblem(0), null);
});

test('problems come in the order of the main action, whoever reported them: containers, push, commands, then the rest', () => {
  const problems = projectProblems([watcher, push, ci, stack], [commandsProblem(2)]);
  assert.deepEqual(problems.map((p) => [p.key, p.count]), [
    ['@timon/docker-supervision:stopped', 1], ['@timon/git:push', 3], ['timon:commands', 2], ['acme-index:watcher-stopped', 1], ['acme-ci:red', 1],
  ]);
  assert.equal(projectHealth(problems), 'alert', 'a broken problem is the worst');
  assert.equal(projectHealth([push]), 'warn');
});

test('the commands waiting are the page\'s own problem: its surface gives the gesture, the band the queue', () => {
  const commands = commandsProblem(3, { action: { label: 'Decide', href: '/chat/acme' } });
  assert.equal(commands?.key, 'timon:commands');
  assert.equal(commands?.label, '3 commands waiting');
  assert.equal(commands?.action?.href, '/chat/acme');
  assert.equal(commands?.bulk?.href, '/notifications');
  assert.equal(commands?.groupLabel?.(2, 5), 'projects with commands waiting');
});

test('the main action is the first problem that offers a gesture', () => {
  const reading = readProject({ reported: [ci, push, watcher], own: [commandsProblem(1)], lastActivity: NOW - 1000, now: NOW });
  assert.equal(reading.primary?.key, '@timon/git:push');
  assert.equal(reading.health, 'alert');
  assert.equal(readProject({ reported: [ci], lastActivity: null, now: NOW }).primary, null, 'a problem with no gesture is not an action');
  assert.equal(readProject({ reported: [], lastActivity: NOW, now: NOW }).health, 'ok');
});

test("the card's main action is a problem no line shows: a line's gesture is never repeated at the top", () => {
  const withCommands = readProject({ reported: [stack, push], own: [commandsProblem(2, { action: { label: 'Decide', href: '/chat?agent=acme.main' } })], lastActivity: NOW, now: NOW });
  assert.equal(withCommands.primary?.key, '@timon/docker-supervision:stopped', 'the band and the panel still read the first gesture');
  assert.equal(cardPrimary(withCommands)?.key, 'timon:commands');
  assert.equal(cardPrimary(readProject({ reported: [stack, push], lastActivity: NOW, now: NOW })), null, 'every problem sits on its line');
  assert.equal(cardPrimary(readProject({ reported: [], own: [commandsProblem(1)], lastActivity: NOW, now: NOW })), null, 'no gesture, no action');
});

test('a project asleep for more than 30 days with nothing to do has a neutral dot', () => {
  const old = NOW - SLEEP_AFTER_MS - 1;
  assert.ok(isAsleep(old, NOW));
  assert.ok(!isAsleep(null, NOW), 'no known activity is not sleep');
  const reading = readProject({ reported: [], lastActivity: old, now: NOW });
  assert.equal(reading.asleep, true);
  assert.equal(reading.health, 'idle');
  // A gap still counts while asleep.
  assert.equal(readProject({ reported: [push], lastActivity: old, now: NOW }).health, 'warn');
});
