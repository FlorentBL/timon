/**
 * The `skill_reads` tool description is what an orchestrating agent reads to
 * interpret the counter. The journal counts a skill opened by its absolute path
 * as a read (skill-reads.ts), so the description must not claim that native
 * reads are left out, nor limit the count to `skill_get`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadMcpCatalog } from './remote-mcp/catalog.js';

test('skill_reads says a skill opened by absolute path counts as a read', async () => {
  const { TOOLS } = await loadMcpCatalog();
  const description = TOOLS.find((t) => t.name === 'skill_reads')?.description ?? '';
  assert.match(description, /absolute\s+path/, 'names the second door');
  assert.match(description, /relative\s+path/, 'names what neither door sees');
  assert.match(description, /unmeasured_missions/, 'explains the field the reply carries');
  assert.doesNotMatch(description, /natively[^.]*not counted/i, 'no contradiction with the absolute-path door');
  assert.doesNotMatch(description, /read each skill with skill_get/, 'skill_get is not the only door');
});
