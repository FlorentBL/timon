import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dropConfirmText, dropDoneText, dropRefusalText } from './drop-confirm';

const before = { reportsTo: null, projectPole: 'Perso', project: null };
const label = (key: string) => ({ shop: 'Shop', blog: 'Blog' })[key] ?? key;

test('a drop asks in the words of the change it makes', () => {
  assert.equal(dropConfirmText({ kind: 'reportsTo', agent: 'scout', manager: 'pilot' }, before), 'scout now reports to pilot?');
  assert.equal(
    dropConfirmText({ kind: 'moveProject', agent: 'shop.main', project: 'shop', pole: { slug: 'lab', name: 'Lab' }, clearReportsTo: false }, before, label),
    'Move Shop to another workspace: Perso → Lab?',
  );
  assert.equal(
    dropConfirmText({ kind: 'moveProject', agent: 'shop.main', project: 'shop', pole: { slug: 'lab', name: 'Lab' }, clearReportsTo: false }, { ...before, projectPole: null }, label),
    'Move Shop to another workspace: no workspace → Lab?',
  );
  assert.equal(dropConfirmText({ kind: 'joinProject', agent: 'scout', project: 'blog', clearReportsTo: true }, before, label), 'Attach scout to project Blog?');
});

test('the toast names what changed, and a refused drop says why', () => {
  assert.equal(dropDoneText({ kind: 'joinProject', agent: 'scout', project: 'blog', clearReportsTo: false }, label), 'scout joined project Blog');
  assert.equal(dropRefusalText({ kind: 'none', reason: 'leads-project' }), "A project's lead carries its project: drop it on a workspace to move the project.");
  assert.equal(dropRefusalText({ kind: 'none', reason: 'unchanged' }), null);
});
