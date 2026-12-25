/**
 * Full-text snapshots of every brief and directive the Kanban chain writes
 * today, before the "custom Kanban pipelines" refactor rewrites the code that
 * produces them. A fragment test (`merge-message-briefs`, `dispatcher-pr-task`)
 * proves one line survived; only the whole text proves nothing else moved.
 *
 * What is pinned, word for word, with the fields of the task that carries it
 * (priority, deps, lineage, pipeline):
 *   - the review task, in its two variants (a Git diff, a branch the coder
 *     already merged into its base);
 *   - the next code iteration, with the reviewer's `suggested_fixes`;
 *   - the merge task created on `verdict: pass`;
 *   - the doc task of a terminal merge;
 *   - `pipelineDirective` for `code-self` (both base moves) and `code-group`;
 *   - the merger, pull request and local landing directives;
 *   - the commands `seriesPlanCommands` gives a pilot (grouped merge, PR task).
 *
 * How the dispatcher puts these pieces together at launch, and the notes of
 * the worktree refresh, are pinned by `kanban-dispatch-briefs.test.ts`.
 *
 * Expected texts live in `__fixtures__/kanban-briefs/`. Ids are fixed, paths
 * are built with node:path and replaced by placeholders, git commits have fixed
 * dates: nothing depends on the machine. A deliberate change of a text
 * regenerates them with `TIMON_UPDATE_SNAPSHOTS=1 npm test -- <this file>`,
 * and the diff of the fixture is what a reviewer reads.
 *
 * `npm test -- src/kanban-chain-briefs.test.ts`
 */
import './test-home.js';
import '../tests/helpers/isolated-git.js';
import '../tests/helpers/no-load-gate.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { apiBaseUrl } from './api-url.js';
import { pipelineDirective, worktreeDirective } from './dispatcher.js';
import { runVerificationChain } from './verification-loop.js';
import { maybeCreateDocTask } from './doc-task.js';
import { seriesPlanCommands } from './series-plan.js';
import { type WorktreeInfo } from './worktree.js';
import {
  childrenOf, depsOf, fixtureRepo, git, matchSnapshot, mkAgent, normalize, type Swap,
} from '../tests/helpers/kanban-chain.js';
await import('../tests/helpers/claude-provider.js');

const PROJECT = 'briefs';

/** Fixed task ids: every snapshot names them by a label, never by value. */
const ID = {
  codeDiff: '00000000-0000-4000-8000-000000000001',
  codeIntegrated: '00000000-0000-4000-8000-000000000002',
  iterRoot: '00000000-0000-4000-8000-000000000003',
  iterReview: '00000000-0000-4000-8000-000000000004',
  mergeRoot: '00000000-0000-4000-8000-000000000005',
  mergeReview: '00000000-0000-4000-8000-000000000006',
  docMerge: '00000000-0000-4000-8000-000000000007',
  codeSelf: '00000000-0000-4000-8000-000000000008',
  codeGroup: '00000000-0000-4000-8000-000000000009',
  merger: '00000000-0000-4000-8000-00000000000a',
  prTask: '00000000-0000-4000-8000-00000000000b',
  localTask: '00000000-0000-4000-8000-00000000000c',
};
const SERIES = '00000000-0000-4000-8000-0000000000f1';
const GROUP = '00000000-0000-4000-8000-0000000000f2';

// Paths the directives print: built with node:path, swapped for a placeholder.
const FIXTURE_ROOT = resolve(tmpdir(), 'kanban-fixture');
const MAIN_REPO = join(FIXTURE_ROOT, 'repo');
const MERGER_WT = join(FIXTURE_ROOT, 'worktrees', 'merger');

writeRoles(PROJECT, {
  review: { agent: 'briefs.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'briefs.merger', backend: 'claude', model: 'sonnet' },
});
mkAgent('briefs.reviewer', FIXTURE_ROOT, 'reviewer', PROJECT);
mkAgent('briefs.merger', FIXTURE_ROOT, 'merger', PROJECT);
mkAgent('briefs.coder', FIXTURE_ROOT, 'coder', PROJECT);
mkAgent('briefs.librarian', FIXTURE_ROOT, 'librarian', PROJECT);

const idSwaps = (): Swap[] => Object.entries(ID).map(([label, id]) => [id, `<${label}>`] as Swap)
  .concat([[SERIES, '<series>'], [GROUP, '<group>']]);

/** The fields a refactor could drop while keeping the text. */
function taskFields(t: TaskRow): Record<string, unknown> {
  return {
    title: t.title,
    agent_name: t.agent_name,
    type: t.type,
    status: t.status,
    priority: t.priority,
    deps: depsOf(t),
    pipeline: t.pipeline,
    project: t.project,
    base_branch: t.base_branch,
    integration_mode: t.integration_mode ?? null,
    base_ref: t.base_ref ?? null,
    landing: t.landing ?? null,
    series_id: t.series_id,
    group_id: t.group_id,
    plan_group: t.plan_group,
    iteration: t.iteration,
    verification_root_id: t.verification_root_id,
    worktree_path: t.worktree_path,
    branch_name: t.branch_name,
    extra_skills: t.extra_skills,
    silent_return: t.silent_return,
    parent_task_id: t.parent_task_id,
    backend_override: t.backend_override,
    model_override: t.model_override,
    permission_mode_override: t.permission_mode_override,
  };
}

/**
 * Field values are normalized BEFORE serialization: JSON doubles a Windows
 * path's backslashes, and the escaped form would no longer match the raw path
 * of the swap. The description is normalized on its own, raw.
 */
function taskSnapshot(t: TaskRow, swaps: Swap[]): string {
  const value = (v: unknown): unknown =>
    typeof v === 'string' ? normalize(v, swaps) : Array.isArray(v) ? v.map(value) : v;
  const fields = Object.fromEntries(Object.entries(taskFields(t)).map(([k, v]) => [k, value(v)]));
  return `## Fields\n${JSON.stringify(fields, null, 2)}\n\n## Description\n${normalize(t.description ?? '', swaps)}\n`;
}

function mkCode(id: string, title: string, opts: { description?: string; pipeline?: string; base?: string } = {}): void {
  dbApi.createTask(id, title, 'briefs.coder', {
    type: 'code',
    description: opts.description ?? null,
    project: PROJECT,
    priority: 3,
    seriesId: SERIES,
    groupId: GROUP,
    pipeline: opts.pipeline ?? 'full',
    baseBranch: opts.base ?? 'main',
  });
}

test('review brief, Git diff case: full text and fields', async () => {
  const { repo } = fixtureRepo();
  mkCode(ID.codeDiff, 'Add the widget', { description: 'Add a widget to the dashboard.' });
  dbApi.setTaskWorktree(ID.codeDiff, repo, 'feat', 'main');
  dbApi.updateTaskStatus(ID.codeDiff, 'DONE', { doneComment: 'widget added' });
  await runVerificationChain(dbApi.getTask(ID.codeDiff)!);

  const reviews = childrenOf(ID.codeDiff, 'review');
  assert.equal(reviews.length, 1);
  matchSnapshot('review-git-diff', taskSnapshot(reviews[0]!, [...idSwaps(), [repo, '<worktree>']]));
});

test('review brief, branch already integrated by its coder: full text and fields', async () => {
  const { repo, baseSha, headSha } = fixtureRepo({ integrated: true });
  mkCode(ID.codeIntegrated, 'Fix the widget', { description: 'Fix the widget colour.' });
  dbApi.setTaskWorktree(ID.codeIntegrated, repo, 'feat', 'main');
  dbApi.updateTaskStatus(ID.codeIntegrated, 'DONE', { doneComment: 'merged into main myself' });
  await runVerificationChain(dbApi.getTask(ID.codeIntegrated)!);

  const reviews = childrenOf(ID.codeIntegrated, 'review');
  assert.equal(reviews.length, 1);
  const shortHead = git(repo, 'rev-parse', '--short', headSha);
  matchSnapshot('review-integrated', taskSnapshot(reviews[0]!, [
    ...idSwaps(), [repo, '<worktree>'], [baseSha, '<start>'], [headSha, '<head>'], [shortHead, '<head-short>'],
  ]));
});

test('code iteration after changes_requested: full text and fields', async () => {
  const wt = join(FIXTURE_ROOT, 'worktrees', 'iter');
  mkCode(ID.iterRoot, 'Build the parser', { description: 'Build the config parser.' });
  dbApi.setTaskWorktree(ID.iterRoot, wt, 'timon/task/iter-root', 'main');
  dbApi.updateTaskStatus(ID.iterRoot, 'DONE', { doneComment: 'parser built' });
  dbApi.createTask(ID.iterReview, 'review iter:1 — Build the parser', 'briefs.reviewer', {
    type: 'review', deps: [ID.iterRoot], project: PROJECT, seriesId: SERIES, groupId: GROUP,
  });
  dbApi.setTaskVerificationMeta(ID.iterReview, 1, ID.iterRoot);
  dbApi.updateTaskStatus(ID.iterReview, 'DONE', {
    doneComment: 'verdict: changes_requested\n{"findings":["no test"],"suggested_fixes":"Add a test for empty input."}',
  });
  await runVerificationChain(dbApi.getTask(ID.iterReview)!);

  const next = childrenOf(ID.iterReview, 'code');
  assert.equal(next.length, 1);
  matchSnapshot('code-iteration', taskSnapshot(next[0]!, [...idSwaps(), [wt, '<worktree>']]));
});

test('merge task after verdict pass: full text and fields', async () => {
  const wt = join(FIXTURE_ROOT, 'worktrees', 'merge-root');
  mkCode(ID.mergeRoot, 'Ship the exporter', { description: 'Ship the CSV exporter.' });
  dbApi.setTaskWorktree(ID.mergeRoot, wt, 'timon/task/merge-root', 'main');
  dbApi.updateTaskStatus(ID.mergeRoot, 'DONE', { doneComment: 'exporter shipped' });
  dbApi.createTask(ID.mergeReview, 'review iter:1 — Ship the exporter', 'briefs.reviewer', {
    type: 'review', deps: [ID.mergeRoot], project: PROJECT, seriesId: SERIES, groupId: GROUP,
  });
  dbApi.setTaskVerificationMeta(ID.mergeReview, 1, ID.mergeRoot);
  dbApi.updateTaskStatus(ID.mergeReview, 'DONE', { doneComment: 'verdict: pass' });
  await runVerificationChain(dbApi.getTask(ID.mergeReview)!);

  const merges = childrenOf(ID.mergeReview, 'merge');
  assert.equal(merges.length, 1);
  matchSnapshot('merge-task', taskSnapshot(merges[0]!, [...idSwaps(), [wt, '<worktree>']]));
});

test('doc task of a terminal merge: full text and fields', async () => {
  dbApi.createTask(ID.docMerge, 'merge — Ship the exporter', 'briefs.merger', {
    type: 'merge', project: PROJECT, seriesId: SERIES, groupId: GROUP, baseBranch: 'main',
  });
  dbApi.setTaskWorktree(ID.docMerge, join(FIXTURE_ROOT, 'worktrees', 'doc-merge'), 'timon/merge/doc', 'main');
  dbApi.setTaskMergedSha(ID.docMerge, 'a'.repeat(40));
  // A task that ran had a mission: one closed without is never documented (upstream 2e90dbbb).
  dbApi.createMission('mission-doc-merge', 'briefs.merger', 'exec', { channel: 'dispatcher' });
  dbApi.assignTaskMission(ID.docMerge, 'mission-doc-merge');
  dbApi.updateTaskStatus(ID.docMerge, 'DONE', { doneComment: 'merged into main' });
  await maybeCreateDocTask(dbApi.getTask(ID.docMerge)!);

  const docs = childrenOf(ID.docMerge, 'doc');
  assert.equal(docs.length, 1);
  matchSnapshot('doc-task', taskSnapshot(docs[0]!, [...idSwaps(), [apiBaseUrl(), '<api>']]));
});

test('pipelineDirective code-self: full text, by reference and through the checkout', () => {
  mkCode(ID.codeSelf, 'Quick fix', { pipeline: 'code-self' });
  dbApi.setTaskWorktree(ID.codeSelf, join(FIXTURE_ROOT, 'worktrees', 'self'), 'timon/task/self', 'main');
  const task = dbApi.getTask(ID.codeSelf)!;
  const swaps: Swap[] = [...idSwaps(), [MAIN_REPO, '<repo>']];
  matchSnapshot('directive-code-self-by-reference',
    normalize(pipelineDirective(task, { sourceRepo: MAIN_REPO, activeBranch: 'feat/elsewhere' }), swaps));
  matchSnapshot('directive-code-self-detached',
    normalize(pipelineDirective(task, { sourceRepo: MAIN_REPO, activeBranch: null }), swaps));
  matchSnapshot('directive-code-self-on-base',
    normalize(pipelineDirective(task, { sourceRepo: MAIN_REPO, activeBranch: 'main' }), swaps));
});

test('pipelineDirective code-group and full: full text', () => {
  mkCode(ID.codeGroup, 'Part A', { pipeline: 'code-group' });
  matchSnapshot('directive-code-group', pipelineDirective(dbApi.getTask(ID.codeGroup)!));
  assert.equal(pipelineDirective(dbApi.getTask(ID.codeDiff)!), '', 'full adds nothing to the brief');
});

const wtOf = (taskId: string, base: string): WorktreeInfo => ({
  taskId, path: MERGER_WT, branch: `timon/merge/${taskId}`, base, sourceRepo: MAIN_REPO,
});

test('merger directive (chain merge and grouped merge): full text', () => {
  dbApi.createTask(ID.merger, 'Grouped merge — Exporter', 'briefs.merger', {
    type: 'merge', project: PROJECT, groupId: GROUP, baseBranch: 'main',
  });
  const task = dbApi.getTask(ID.merger)!;
  const swaps: Swap[] = [...idSwaps(), [MERGER_WT, '<merger-worktree>'], [MAIN_REPO, '<repo>']];
  matchSnapshot('directive-merger-by-reference', normalize(worktreeDirective(task, wtOf(task.id, 'main'), 'feat/other'), swaps));
  matchSnapshot('directive-merger-on-base', normalize(worktreeDirective(task, wtOf(task.id, 'main'), 'main'), swaps));
});

test('pull request task and local landing directives: full text', () => {
  dbApi.createTask(ID.prTask, 'Pull request — Exporter', 'briefs.merger', {
    type: 'merge', project: PROJECT, baseBranch: 'feat/exporter', landing: 'pr', integrationMode: 'pr', baseRef: 'origin/main',
  });
  dbApi.createTask(ID.localTask, 'Merge into main — Exporter', 'briefs.merger', {
    type: 'merge', project: PROJECT, baseBranch: 'feat/exporter', landing: 'local', integrationMode: 'branch', baseRef: 'main',
  });
  const swaps: Swap[] = [...idSwaps(), [MERGER_WT, '<merger-worktree>'], [MAIN_REPO, '<repo>']];
  const pr = dbApi.getTask(ID.prTask)!;
  const local = dbApi.getTask(ID.localTask)!;
  matchSnapshot('directive-pull-request', normalize(worktreeDirective(pr, wtOf(pr.id, 'feat/exporter'), 'main'), swaps));
  matchSnapshot('directive-local-landing', normalize(worktreeDirective(local, wtOf(local.id, 'feat/exporter'), 'feat/other'), swaps));
});

test('seriesPlanCommands: code tasks, grouped merge and the PR task, as the pilot receives them', () => {
  const volets = [{ title: 'Exporter core' }, { title: 'Exporter UI', group: 'front' }];
  const landing = { branch: 'feat/exporter', chantier: 'CSV exporter', taskProject: PROJECT };
  const render = (cmds: string[]): string => `${cmds.join('\n')}\n`;
  matchSnapshot('plan-full', render(seriesPlanCommands({ mode: 'kanban-full', roles: {} }, volets)));
  matchSnapshot('plan-code-self', render(seriesPlanCommands({ mode: 'kanban-code-self', roles: {} }, volets)));
  matchSnapshot('plan-code-group', render(seriesPlanCommands({ mode: 'kanban-code-group', roles: {} }, volets)));
  matchSnapshot('plan-full-pr', render(seriesPlanCommands({ mode: 'kanban-full', roles: {} }, volets, landing)));
  matchSnapshot('plan-code-group-pr', render(seriesPlanCommands({ mode: 'kanban-code-group', roles: {} }, volets, landing)));
  matchSnapshot('plan-code-group-local', render(seriesPlanCommands(
    { mode: 'kanban-code-group', roles: {} }, volets, { ...landing, last: 'local', target: 'main' },
  )));
});
