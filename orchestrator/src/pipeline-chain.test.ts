/**
 * Tests of the chain definition resolution (pipeline-chain.ts), on plain rows:
 * a task follows its chain root's frozen copy, the root is found through
 * `verification_root_id` then `deps`, and a chain without a copy resolves from
 * `tasks.pipeline` as before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chainDefinitionOf, chainRootOf, freezePipelineCopy, readPipelineCopy,
  type ChainTaskLike, type FrozenPipelineCopy,
} from './pipeline-chain.js';
import { definitionFor } from './pipeline-modes.js';
import type { PipelineDefinition } from './pipeline-definition.js';

function row(id: string, type: string, over: Partial<ChainTaskLike> = {}): ChainTaskLike {
  return { id, type, deps: '[]', verification_root_id: null, pipeline: null, ...over };
}

/** code → review → (iteration → review) → merge → doc, as the daemon links them. */
function fullChain(rootPipeline: string | null = null) {
  const rows = [
    row('code', 'code', { pipeline: rootPipeline }),
    row('review1', 'review', { deps: '["code"]', verification_root_id: 'code' }),
    row('iter2', 'code', { deps: '["review1"]', verification_root_id: 'code', pipeline: rootPipeline }),
    row('review2', 'review', { deps: '["iter2"]', verification_root_id: 'code' }),
    row('merge', 'merge', { deps: '["review2"]' }),
    row('doc', 'doc', { deps: '["merge"]' }),
  ];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return { byId, getTask: (id: string) => byId.get(id) };
}

/** A user definition, distinct from every built-in, to tell the copy apart. */
function customDefinition(): PipelineDefinition {
  return {
    ...structuredClone(definitionFor('code-self')),
    id: 'custom', name: 'Custom', version: 4, builtin: false,
  };
}

test('every task of a chain resolves to the same root', () => {
  const { byId, getTask } = fullChain();
  for (const id of byId.keys()) assert.equal(chainRootOf(byId.get(id)!, getTask)?.id, 'code', id);
});

test('verification_root_id wins over deps', () => {
  const rows = new Map([
    ['root', row('root', 'code')],
    ['other', row('other', 'code')],
    ['review', row('review', 'review', { deps: '["other"]', verification_root_id: 'root' })],
  ]);
  assert.equal(chainRootOf(rows.get('review')!, (id) => rows.get(id))?.id, 'root');
});

test('a task outside any code chain has no root', () => {
  const rows = new Map([
    ['chore', row('chore', 'chore')],
    ['doc', row('doc', 'doc', { deps: '["chore"]' })],
    ['lonely', row('lonely', 'review')],
    ['broken', row('broken', 'merge', { deps: 'not json' })],
    ['orphan', row('orphan', 'review', { verification_root_id: 'gone' })],
    ['dangling', row('dangling', 'merge', { deps: '["gone"]' })],
  ]);
  for (const id of rows.keys()) assert.equal(chainRootOf(rows.get(id)!, (x) => rows.get(x)), null, id);
});

test('a cycle in deps ends the walk instead of looping', () => {
  const rows = new Map([
    ['a', row('a', 'review', { deps: '["b"]' })],
    ['b', row('b', 'merge', { deps: '["a"]' })],
  ]);
  assert.equal(chainRootOf(rows.get('a')!, (id) => rows.get(id)), null);
});

test('a frozen copy round-trips and a damaged one is refused', () => {
  const def = customDefinition();
  const copy = freezePipelineCopy(def);
  assert.equal(copy.pipeline_id, 'custom');
  assert.equal(copy.version, 4);
  assert.deepEqual(readPipelineCopy(copy), def);
  assert.equal(readPipelineCopy({ ...copy, definition: '{' }), null);
  assert.equal(readPipelineCopy({ ...copy, definition: '{"id":"x"}' }), null);
});

test('review, iteration, merge and doc follow the root frozen copy', () => {
  const { byId, getTask } = fullChain('full');
  const copies = new Map<string, FrozenPipelineCopy>([['code', freezePipelineCopy(customDefinition())]]);
  for (const id of byId.keys()) {
    const resolved = chainDefinitionOf(byId.get(id)!, { getTask, getCopy: (r) => copies.get(r) });
    assert.equal(resolved.source, 'frozen', id);
    assert.equal(resolved.rootId, 'code', id);
    assert.equal(resolved.definition.id, 'custom', id);
  }
});

test('a chain without a copy falls back on the root pipeline', () => {
  for (const pipeline of ['code-self', 'code-group', 'full', null, 'typo']) {
    const { byId, getTask } = fullChain(pipeline);
    for (const id of byId.keys()) {
      const resolved = chainDefinitionOf(byId.get(id)!, { getTask, getCopy: () => undefined });
      assert.equal(resolved.source, 'fallback');
      assert.equal(resolved.rootId, 'code');
      assert.equal(resolved.definition, definitionFor(pipeline), `${id} ${pipeline}`);
    }
  }
});

test('an unreadable copy falls back on the root pipeline', () => {
  const { byId, getTask } = fullChain('code-self');
  const resolved = chainDefinitionOf(byId.get('merge')!, {
    getTask, getCopy: () => ({ pipeline_id: 'custom', version: 1, definition: 'garbage' }),
  });
  assert.equal(resolved.source, 'fallback');
  assert.equal(resolved.definition, definitionFor('code-self'));
});

test('a task outside any chain resolves from its own pipeline', () => {
  const chore = row('chore', 'chore');
  const resolved = chainDefinitionOf(chore, { getTask: () => undefined, getCopy: () => { throw new Error('not read'); } });
  assert.deepEqual(resolved, { definition: definitionFor(null), rootId: null, source: 'fallback' });
});
