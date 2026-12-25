import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { SHIPPED_SKILL_IDS } from './shipped-skills';

// Read as text: importing the daemon's registry would open its database.
function seededIds(file: string, declaration: string): string[] {
  const source = readFileSync(resolve(process.cwd(), '..', 'orchestrator', 'src', file), 'utf8');
  const start = source.indexOf(declaration);
  assert.notEqual(start, -1, `${declaration} is gone from ${file}`);
  const list = source.slice(start, source.indexOf('\n];', start));
  return [...list.matchAll(/^ {4}id: '([^']+)'/gm)].map((match) => match[1]!);
}

test('the shipped skills are the ones the daemon seeds', () => {
  const seeded = [
    ...seededIds('skills-product.ts', 'export const PRODUCT_SKILLS'),
    ...seededIds('skills.ts', 'const BUNDLED_SKILLS'),
  ];
  assert.deepEqual([...SHIPPED_SKILL_IDS].sort(), seeded.sort());
});
