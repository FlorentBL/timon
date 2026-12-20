import assert from 'node:assert/strict';
import test from 'node:test';
import { initials, nodeCaption, nodeInitials, nodeName, truncate } from './graph-labels';

test("a project's orchestrator is captioned by its project, once", () => {
  const lead = { id: 'video-factory.main', kind: 'orchestrator', project: 'video-factory' };
  assert.equal(nodeCaption(lead), 'video-factory');
  assert.equal(nodeInitials(lead), 'VF');
});

test('a role keeps its full name, the main agent and a pole theirs', () => {
  assert.equal(nodeCaption({ id: 'timon.coder', kind: 'coder', project: 'timon' }), 'timon.coder');
  assert.equal(nodeCaption({ id: '_main.perso', kind: 'orchestrator', isMain: true, project: 'perso' }), '_main.perso');
  assert.equal(nodeCaption({ id: 'workspace:design-studio', kind: 'workspace', pole: { name: 'Design Studio' } }), 'Design Studio');
  assert.equal(nodeInitials({ id: 'workspace:design-studio', kind: 'workspace', pole: { name: 'Design Studio' } }), 'DS');
});

test("a lead-less project's node is captioned by the project's name", () => {
  const group = { id: 'project:video-factory', kind: 'workspace', projectGroup: { name: 'Video Factory' } };
  assert.equal(nodeCaption(group), 'Video Factory');
  assert.equal(nodeInitials(group), 'VF');
  assert.equal(nodeName(group), 'Video Factory');
});

test('long captions are cut, initials never exceed two letters', () => {
  assert.equal(truncate('timon.workflow-architect'), 'timon.workflow-ar…');
  assert.equal(truncate('timon.workflow-architect').length, 18);
  assert.equal(initials('_main.perso'), 'MP');
  assert.equal(initials('timon'), 'TI');
  assert.equal(initials('...'), '?');
});

test('an agent the user named is captioned by that name, its project orchestrator included', () => {
  const named = { id: 'video-factory.main', kind: 'orchestrator', project: 'video-factory', displayName: 'Ada (v2) 🚀' };
  assert.equal(nodeCaption(named), 'Ada (v2) 🚀');
  assert.equal(nodeInitials(named), 'AV');
  assert.equal(nodeName(named), 'Ada (v2) 🚀');
  assert.equal(nodeName({ id: 'timon.coder', kind: 'coder' }), 'timon.coder');
  assert.equal(nodeInitials({ id: 'x', kind: 'coder', displayName: '马斯克' }), '马斯');
});

test('a caption is cut between characters, never inside an emoji', () => {
  const cut = truncate(`${'🚀'.repeat(20)}`);
  assert.equal([...cut].length, 18);
  assert.equal(cut, `${'🚀'.repeat(17)}…`);
});
