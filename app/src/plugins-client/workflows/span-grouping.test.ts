/**
 * The run view groups a run's spans by workflow node before it draws the
 * trace: each node keeps its spans in arrival order, the run's own span is
 * left out, and a span without a node lands in the whole-run group.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spansByNode, type TraceSpan } from './types';

let seq = 0;
function span(kind: string, node: string | null): TraceSpan {
  seq += 1;
  return {
    id: `s${seq}`, trace_id: 't', mission_id: 'm', parent_span_id: null, workflow_run_id: 'run-1', workflow_node_id: node,
    seq, kind, name: `${kind}-${seq}`, status: 'ok', started_at: seq, ended_at: seq + 1, duration_ms: 1, tokens_in: null, tokens_out: null,
  } as TraceSpan;
}
const ids = (spans: TraceSpan[] | undefined) => (spans ?? []).map((item) => item.id);
const idsAt = (list: TraceSpan[], ...at: number[]) => at.map((index) => list[index]!.id);

test('an empty trace gives no group and no orphan', () => {
  const { byNode, orphan } = spansByNode([]);
  assert.equal(byNode.size, 0);
  assert.deepEqual(orphan, []);
});

test('spans keep their arrival order per node, across interleaved nodes and a retried node', () => {
  const list = [span('node', 'a'), span('llm', 'b'), span('tool', 'a'), span('node', 'a'), span('llm', 'a'), span('tool', 'b')];
  const { byNode, orphan } = spansByNode(list);
  assert.deepEqual([...byNode.keys()], ['a', 'b']);
  assert.deepEqual(ids(byNode.get('a')), idsAt(list, 0, 2, 3, 4));
  assert.deepEqual(ids(byNode.get('b')), idsAt(list, 1, 5));
  assert.deepEqual(orphan, []);
});

test("the run's own span is left out and spans without a node are orphans, in order", () => {
  const list = [span('workflow', null), span('llm', null), span('workflow', 'a'), span('tool', 'a'), span('tool', null)];
  const { byNode, orphan } = spansByNode(list);
  assert.deepEqual(ids(byNode.get('a')), idsAt(list, 3));
  assert.deepEqual(ids(orphan), idsAt(list, 1, 4));
});

test('the grouped spans are the very objects the run sent', () => {
  const list = [span('llm', 'a'), span('llm', null)];
  const { byNode, orphan } = spansByNode(list);
  assert.equal(byNode.get('a')?.[0], list[0]);
  assert.equal(orphan[0], list[1]);
});

test('twenty thousand spans on one node are grouped in order, in one pass', () => {
  const list = Array.from({ length: 20_000 }, () => span('llm', 'a'));
  const started = performance.now();
  const { byNode } = spansByNode(list);
  const elapsed = performance.now() - started;
  assert.deepEqual(ids(byNode.get('a')), ids(list));
  // Copying the node's list on each span (two hundred million copies here)
  // took about 1.5 s; appending takes under a millisecond.
  assert.ok(elapsed < 250, `grouping took ${elapsed.toFixed(1)} ms`);
});
