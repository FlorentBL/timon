import assert from 'node:assert/strict';
import test from 'node:test';
import { dedupeSkills, skillRowKey, type Skill } from './skill-sources';

const plugin = (path: string): Skill => ({
  id: 'frontend-design:frontend-design', title: 'Frontend design', source: 'plugin', format: 'claude-skill',
  scope: 'global', path, editable: false, size: 1, updated_at: 1,
});

test('the same file listed twice is kept once', () => {
  assert.equal(dedupeSkills([plugin('/a/SKILL.md'), plugin('/a/SKILL.md')]).length, 1);
});

test('two installs of one plugin skill keep their own row key', () => {
  const kept = dedupeSkills([plugin('/v1/SKILL.md'), plugin('/v2/SKILL.md')]);
  assert.equal(kept.length, 2);
  assert.notEqual(skillRowKey(kept[0]!), skillRowKey(kept[1]!));
});
