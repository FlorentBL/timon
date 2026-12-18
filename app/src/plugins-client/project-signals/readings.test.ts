/**
 * The product's `project.signal` lines: what git, the containers and the
 * code index report as problems, the colour of each line, and the rule that
 * the index line exists only while `@timon/grepai` runs.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Capabilities, ModuleState } from '@/lib/capabilities';
import type { Docker } from '@/lib/docker-status';
import type { GitRemote } from '@/lib/git-store';
import { setLocale } from '@/lib/i18n';
import { resetSlotsForTests, slotEntries } from '@/lib/plugin-host/slots';
import { mountBundledClients } from '../mount';
import { dockerSignalClient, gitSignalClient, grepaiSignalClient } from '../project-signals';
import { dockerProblems, dockerTone } from './docker-readings';
import { gitLineText, gitProblems, gitTone, type GitGestures } from './git-readings';
import { GREPAI_STALE_AFTER_MS, gaveUp, indexDetail, indexProblems, indexSignal, indexTone, type Watcher } from './grepai-readings';
import { lineTone } from './signal';

setLocale('en');

const cwd = { cwd_path: null, cwd_error: null, cwd_code: null } as const;

function watcher(state: Watcher['state']): Watcher {
  return { ...cwd, slug: 'acme', state, cwd: '/srv/acme', pid: null, indexed_at: null, index_age_ms: null, index_bytes: null };
}

function docker(states: string[]): Docker {
  const up = states.filter((s) => s === 'running').length;
  return {
    ...cwd, slug: 'acme', cwd: '/srv/acme', project: 'acme', url: null,
    state: up === states.length ? 'running' : up === 0 ? 'stopped' : 'partial',
    containers: states.map((state, i) => ({ id: String(i), name: `c${i}`, service: null, state, health: null, started_at: null, url: null, ports: [] })),
  };
}

function git(patch: Partial<GitRemote>): GitRemote {
  return {
    slug: 'acme', state: 'synced', cwd: '/srv/acme', branch: 'main', remote_name: 'origin', remote_count: 1,
    remote: 'git@github.com:acme/acme.git', remote_web: null, upstream: 'origin/main', compare_ref: null,
    branch_published: true, ahead: 0, behind: 0, dirty: 0, has_commits: true, last_commit_at: null, fetched_at: null,
    gh_available: true, gh_account: null, default_repo_name: null, branches: [], ...patch,
  };
}

const gestures: GitGestures = { push: () => {}, publish: () => {}, pushRefusal: null, publishRefusal: null, icons: { push: null, publish: null } };
const start = () => Promise.resolve();
const rebuild = async () => {};
const index = { start, init: start, rebuild, icons: { start: null, init: null, rebuild: null } };

test('git: commits to push, a branch never pushed included, and a repository never published', () => {
  assert.deepEqual(gitProblems(git({}), gestures), []);
  const push = gitProblems(git({ state: 'ahead', ahead: 3 }), gestures);
  assert.deepEqual(push.map((p) => [p.kind, p.tone, p.count, p.order]), [['push', 'attention', 3, 20]]);
  assert.equal(push[0]?.label, '3 commits to push');
  assert.equal(push[0]?.bulk, undefined, 'a push is confirmed on its own project, never for all at once');
  assert.deepEqual(gitProblems(git({ state: 'no-upstream', branch_published: false, upstream: null, ahead: 2 }), gestures).map((p) => p.kind), ['push']);
  assert.deepEqual(gitProblems(git({ state: 'no-upstream', branch_published: false, upstream: null, ahead: 0 }), gestures), []);
  // Nothing to publish before the first commit: an empty repository is not a gap.
  assert.deepEqual(gitProblems(git({ state: 'no-remote', has_commits: false }), gestures), []);
  const unpublished = gitProblems(git({ state: 'no-remote', has_commits: true }), { ...gestures, publishRefusal: 'gh CLI not found' });
  assert.deepEqual(unpublished.map((p) => [p.kind, p.tone, p.order]), [['unpublished', 'broken', 40]]);
  assert.equal(unpublished[0]?.action?.refusal, 'gh CLI not found');
});

test('git: the line says the branch and its state on one row', () => {
  assert.equal(gitLineText(git({})), 'main · up to date');
  assert.equal(gitLineText(git({ state: 'ahead', ahead: 2, dirty: 4 })), 'main · ↑2 · 4 uncommitted');
  assert.equal(gitLineText(git({ state: 'no-remote', has_commits: true })), 'main · unpublished');
});

test('containers: a stack stopped or partly, which the band starts project after project', () => {
  assert.deepEqual(dockerProblems(docker(['running']), start, null), []);
  assert.deepEqual(dockerProblems({ ...docker([]), state: 'none' }, start, null), []);
  const down = dockerProblems(docker(['running', 'exited', 'exited']), start, null);
  assert.deepEqual(down.map((p) => [p.kind, p.tone, p.count, p.order]), [['stopped', 'attention', 2, 10]]);
  assert.equal(down[0]?.bulk?.run, start);
  assert.equal(down[0]?.bulk?.label(3), 'Start all (3)');
});

test('index: a watcher stopped and an index never built, quiet on a project asleep', () => {
  assert.deepEqual(indexProblems(watcher('running'), false, index), []);
  const stopped = indexProblems(watcher('stopped'), false, index);
  assert.deepEqual(stopped.map((p) => [p.kind, p.tone, p.order]), [['watcher-stopped', 'broken', 50]]);
  assert.deepEqual(indexProblems(watcher('not-indexed'), false, index).map((p) => [p.kind, p.tone]), [['never-indexed', 'attention']]);
  assert.deepEqual(indexProblems(watcher('stopped'), true, index), []);
  assert.deepEqual(indexProblems(watcher('not-indexed'), true, index), []);
});

test('each line takes the colour its pastille had', () => {
  assert.equal(lineTone(gitTone(git({}))), 'ok');
  assert.equal(lineTone(gitTone(git({ state: 'ahead', ahead: 1 }))), 'attention');
  assert.equal(lineTone(gitTone(git({ state: 'no-remote', has_commits: true }))), 'broken');
  assert.equal(lineTone(gitTone(git({ state: 'not-a-repo' }))), 'neutral');
  assert.equal(dockerTone(docker(['running'])), 'ok');
  assert.equal(dockerTone(docker(['exited'])), 'warn');
  assert.equal(dockerTone({ ...docker([]), state: 'none' }), null);
  const stale = { ...watcher('running'), index_age_ms: GREPAI_STALE_AFTER_MS + 1 };
  assert.equal(indexTone(stale, false), 'warn');
  assert.equal(indexTone(watcher('stopped'), false), 'alert');
  assert.equal(indexTone(watcher('stopped'), true), 'neutral', 'asleep, an index left cold is expected');
});

test('a watcher the daemon gave up on says it keeps crashing, with its last error', () => {
  const supervision = { restarts: 5, retry_at: null, gave_up: true, last_error: 'Error: failed to load index' };
  const crashing = { ...watcher('stopped'), supervision };
  assert.equal(indexSignal(crashing).text, 'watcher keeps crashing, automatic restart paused');
  assert.match(indexDetail(crashing), /failed to load index/);
  assert.equal(indexSignal({ ...crashing, supervision: { ...supervision, gave_up: false, retry_at: 1 } }).text, 'watcher stopped');
  assert.equal(indexSignal(watcher('stopped')).text, 'watcher stopped', 'an older daemon sends no supervision');
});

test('a watcher the daemon gave up on offers to rebuild the index, a plain stop to restart it', () => {
  const supervision = { restarts: 5, retry_at: null, gave_up: true, last_error: 'failed to load index: unexpected EOF' };
  assert.equal(gaveUp({ ...watcher('stopped'), supervision }), true);
  assert.equal(gaveUp({ ...watcher('running'), supervision }), false);
  assert.equal(gaveUp(watcher('stopped')), false);
  const crashing = indexProblems({ ...watcher('stopped'), supervision }, false, index);
  assert.equal(crashing[0]?.action?.run, rebuild);
  assert.equal(crashing[0]?.action?.label, 'Rebuild the grepai index');
  assert.equal(crashing[0]?.bulk?.run, start, 'the band still restarts them all');
  const stopped = indexProblems(watcher('stopped'), false, index);
  assert.equal(stopped[0]?.action?.run, start);
  assert.equal(stopped[0]?.action?.label, 'Restart the grepai watcher');
});

function caps(modules: Array<Pick<ModuleState, 'id' | 'active'>>): Capabilities {
  return {
    edition: 'free', profile: 'default', capabilities: [], kernel: true, developer: { unsignedPlugins: false },
    ui: { hidden: [], home: '/' },
    modules: modules.map((m) => ({ ...m, tier: 'dev' as const, reason: null, missing: [] })),
  };
}

const lines = () => slotEntries('project.signal').map((e) => `${e.pluginId}:${e.key}`);

test('the index line is registered only while @timon/grepai runs, never on a guess', () => {
  const halves = [gitSignalClient, dockerSignalClient, grepaiSignalClient];
  resetSlotsForTests();
  let dispose = mountBundledClients(caps([{ id: '@timon/git', active: true }, { id: '@timon/docker-supervision', active: true }, { id: '@timon/grepai', active: true }]), halves);
  assert.deepEqual(lines(), ['@timon/git:git', '@timon/docker-supervision:containers', '@timon/grepai:index']);
  dispose();
  dispose = mountBundledClients(caps([{ id: '@timon/git', active: true }, { id: '@timon/grepai', active: false }]), halves);
  assert.deepEqual(lines(), ['@timon/git:git', '@timon/docker-supervision:containers']);
  dispose();
  // Capabilities not read yet: the product's own lines show, grepai waits.
  dispose = mountBundledClients(null, halves);
  assert.deepEqual(lines(), ['@timon/git:git', '@timon/docker-supervision:containers']);
  dispose();
  assert.deepEqual(lines(), []);
});
