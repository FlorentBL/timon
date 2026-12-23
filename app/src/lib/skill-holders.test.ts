/**
 * Who holds a skill, what giving or removing it writes, the tools it would
 * add, and what the app lets one edit.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { SkillAttachment } from './skill-attachments';
import { attachmentsBySkill, holdersOf, holdingOf, holdingWrite, readHolderAgents, toolCovered, toolsAdded } from './skill-holders';
import { canEditSkill, skillBody } from './skill-sources';

const AGENTS = readHolderAgents({
  agents: [
    { name: 'zeus', display_name: 'Zeus', project: 'alpha', role: 'coder', allowed_tools: ['Read', 'Bash(git:*)'] },
    { name: 'athena', project: 'beta', role: 'reviewer', allowed_tools: [] },
    { name: 'ghost', ephemeral: true },
    { name: 'mute' },
  ],
});

let nextId = 0;
const row = (scope: SkillAttachment['scope'], target: string, extra: Partial<SkillAttachment> = {}): SkillAttachment => ({
  id: nextId += 1, skill: 'lint', scope, target, mode: 'include', exclude: false, ...extra,
});

const agent = (name: string) => AGENTS.find((a) => a.name === name)!;

test('the lasting agents, by the name people read; unreadable tools stay unknown', () => {
  assert.deepEqual(AGENTS.map((a) => a.name), ['athena', 'mute', 'zeus']);
  assert.equal(agent('zeus').label, 'Zeus');
  assert.equal(agent('mute').allowedTools, null);
});

test('the narrowest attachment decides, as at a launch', () => {
  const rows = [row('global', ''), row('role', 'coder', { exclude: true }), row('agent', 'athena', { exclude: true })];
  assert.equal(holdingOf(agent('mute'), rows).held, true);
  assert.equal(holdingOf(agent('zeus'), rows).held, false, 'its role excludes it');
  assert.equal(holdingOf(agent('athena'), rows).held, false, 'its own exclusion');
  assert.deepEqual(holdersOf(AGENTS, rows).map((a) => a.name), ['mute']);
  assert.equal(holdingOf(agent('zeus'), [...rows, row('agent', 'zeus')]).held, true, 'the agent over its role');
});

test('giving and removing write one attachment of the agent', () => {
  const none = holdingOf(agent('zeus'), []);
  assert.deepEqual(holdingWrite('lint', none, true), { type: 'attach', body: { skill: 'lint', scope: 'agent', target: 'zeus', mode: 'include', exclude: false } });
  assert.equal(holdingWrite('lint', none, false), null);

  const own = row('agent', 'zeus', { mode: 'import' });
  assert.deepEqual(holdingWrite('lint', holdingOf(agent('zeus'), [own]), false), { type: 'detach', row: own });

  const inherited = row('project', 'alpha');
  assert.deepEqual(
    holdingWrite('lint', holdingOf(agent('zeus'), [inherited]), false),
    { type: 'attach', body: { skill: 'lint', scope: 'agent', target: 'zeus', mode: 'include', exclude: true } },
    'what comes from above is excluded for this agent',
  );

  const excluded = row('agent', 'zeus', { exclude: true });
  assert.deepEqual(holdingWrite('lint', holdingOf(agent('zeus'), [inherited, excluded]), true), { type: 'detach', row: excluded }, 'the exclusion goes, the project gives it again');
  assert.equal(holdingWrite('lint', holdingOf(agent('zeus'), [excluded]), true)?.type, 'attach');
});

test('a tool is covered as the daemon reads it', () => {
  assert.equal(toolCovered('Bash(git:log)', ['Bash']), true);
  assert.equal(toolCovered('Bash(git:log)', ['Bash(git:*)']), true);
  assert.equal(toolCovered('Bash', ['Bash(git:*)']), false, 'a specialisation never covers the base');
  assert.equal(toolCovered('WebFetch', ['Read']), false);
});

test('the tools a skill would add: its own, minus what the agent and its other skills already hold', () => {
  const skill = { id: 'lint', tools: ['Bash(git:log)', 'Write', 'WebFetch'] };
  const bySkill = attachmentsBySkill([row('agent', 'zeus', { skill: 'other' })]);
  const toolsOfSkill = new Map([['other', ['WebFetch']], ['unheld', ['Write']]]);
  assert.deepEqual(toolsAdded(agent('zeus'), skill, bySkill, toolsOfSkill), ['Write']);
  assert.deepEqual(toolsAdded(agent('athena'), skill, bySkill, toolsOfSkill), skill.tools);
  assert.equal(toolsAdded(agent('mute'), skill, bySkill, toolsOfSkill), null);
  assert.deepEqual(toolsAdded(agent('mute'), { id: 'lint', tools: [] }, bySkill, toolsOfSkill), []);
});

test('a plugin skill is read only, a shipped one too but for the operator', () => {
  const skill = { id: 'mine', source: 'timon' as const, editable: true };
  assert.equal(canEditSkill(skill, false), true);
  assert.equal(canEditSkill({ ...skill, id: 'timon-task' }, false), false);
  assert.equal(canEditSkill({ ...skill, id: 'timon-task' }, true), true);
  assert.equal(canEditSkill({ ...skill, source: 'plugin', editable: false }, true), false);
  assert.equal(canEditSkill({ ...skill, source: 'claude-user' }, false), true);
});

test('the front matter is not part of what is rendered', () => {
  assert.equal(skillBody('---\nname: a\ndescription: b\n---\n# Title\n'), '# Title\n');
  assert.equal(skillBody('# Title\n---\nnot front matter\n'), '# Title\n---\nnot front matter\n');
});
