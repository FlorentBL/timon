/**
 * The subagents strip above the composer: one line per run with the label,
 * the model and a live duration; the final state once it ends; several runs
 * without pushing the thread away; nothing at all when nothing runs.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { SubagentRun } from '@/lib/subagent-runs';
import { SUBAGENT_LINGER_MS } from '@/lib/subagent-runs';

// The test runner compiles JSX in the classic runtime.
Object.assign(globalThis, { React });

const T0 = 1_797_445_000_000;

function run(over: Partial<SubagentRun> = {}): SubagentRun {
  return {
    runId: 'run-a',
    backend: 'claude',
    model: 'claude-haiku-5-5',
    startedAt: T0,
    deadlineAt: T0 + 240_000,
    status: 'running',
    finishedAt: null,
    durationMs: null,
    ...over,
  };
}

async function render(runs: SubagentRun[], now: number): Promise<string> {
  const { SubagentRunsBar } = await import('./subagent-runs-bar');
  return renderToStaticMarkup(React.createElement(SubagentRunsBar, { runs, now }));
}

/** The text of one line, tags stripped. */
function lineText(html: string, runId: string): string {
  const match = new RegExp(`data-subagent-run="${runId}"[^>]*>(.*?)</div>`).exec(html);
  assert.ok(match, `no line for ${runId}`);
  return match[1]!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

test('nothing runs: the strip paints nothing', async () => {
  assert.equal(await render([], T0), '');
});

test('a running subagent: label, short model and live duration, no final state', async () => {
  const html = await render([run()], T0 + 65_000);
  assert.match(html, /data-status="running"/);
  const text = lineText(html, 'run-a');
  assert.match(text, /^Subagent 1m05s haiku-5-5$/);
  assert.match(html, /title="claude-haiku-5-5 on claude"/);
  assert.match(html, /aria-label="Subagents"/);
});

test('the duration ticks with the clock', async () => {
  assert.match(lineText(await render([run()], T0 + 3_000), 'run-a'), /\b3s\b/);
  assert.match(lineText(await render([run()], T0 + 42_000), 'run-a'), /\b42s\b/);
});

test('a finished run keeps its final duration and says how it ended', async () => {
  const cases: Array<[SubagentRun['status'], string]> = [
    ['done', 'Done'],
    ['failed', 'Failed'],
    ['refused', 'Refused'],
    ['output_limit', 'Output limit'],
    ['quota', 'Quota reached'],
    ['timeout', 'Timed out'],
    ['cancelled', 'Cancelled'],
  ];
  for (const [status, label] of cases) {
    const html = await render([run({ status, finishedAt: T0 + 7_000, durationMs: 7_000 })], T0 + 9_000);
    assert.match(html, new RegExp(`data-status="${status}"`));
    assert.equal(lineText(html, 'run-a'), `Subagent 7s haiku-5-5 ${label}`);
  }
});

test('a finished run leaves once its short linger is over', async () => {
  const done = run({ status: 'done', finishedAt: T0 + 7_000, durationMs: 7_000 });
  assert.notEqual(await render([done], T0 + 7_000 + SUBAGENT_LINGER_MS - 1), '');
  assert.equal(await render([done], T0 + 7_000 + SUBAGENT_LINGER_MS), '');
});

test('a run past its deadline is not shown as running', async () => {
  assert.equal(await render([run()], T0 + 240_000), '');
});

test('parallel runs: one line each, the overflow counted on one more line', async () => {
  const runs = ['a', 'b', 'c', 'd', 'e'].map((id, i) => run({ runId: `run-${id}`, startedAt: T0 + i * 1_000, deadlineAt: T0 + 240_000 }));
  const html = await render(runs, T0 + 10_000);
  const { MAX_LINES } = await import('./subagent-runs-bar');
  assert.equal(html.match(/data-subagent-run="/g)?.length, MAX_LINES);
  // Oldest first: the run started first keeps the top line.
  assert.match(html, /data-subagent-run="run-a"/);
  assert.doesNotMatch(html, /data-subagent-run="run-e"/);
  assert.match(html, /2 more subagents/);
});

test('two runs fit without the overflow line', async () => {
  const html = await render([run(), run({ runId: 'run-b' })], T0 + 1_000);
  assert.equal(html.match(/data-subagent-run="/g)?.length, 2);
  assert.doesNotMatch(html, /data-subagent-more/);
});

test('interface rules: no monospace font, no separator line, a stable-width duration', async () => {
  const html = await render([run(), run({ runId: 'run-b', status: 'failed', finishedAt: T0 + 500, durationMs: 500 })], T0 + 1_000);
  assert.doesNotMatch(html, /font-mono|monospace/);
  assert.doesNotMatch(html, /divide-|(?<![\w-])border-[tb](?![\w-])|<hr/);
  assert.match(html, /tabular-nums/);
  assert.doesNotMatch(html, /#[0-9a-f]{3,6}\b|rgb\(/i, 'colours come from the theme tokens');
});
