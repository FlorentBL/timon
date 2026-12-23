/**
 * Reading what a tool call writes, and which project it lands in (TODO #1239):
 * the incident was an agent of one project editing and committing in another
 * project's repository, through file tools and `cd … && git commit`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeHomeOnExit } from '../tests/helpers/test-home.js';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-cross-project-writes-'));
process.env.TIMON_HOME = TMP_HOME;
removeHomeOnExit(TMP_HOME);

const {
  shellWriteTargets, writeTargetsOf, projectWrites, projectRoots, noteToolCalls, noteToolResults,
  projectWritesOf, missionsThatWroteInto, forgetProjectRoots, outsideProjectPaths, projectSeriesIds, fileEditTargets,
  inputCommands, inputCommand, callWriteTargets,
} = await import('./cross-project-writes.js');
const { writeMeta } = await import('./projects.js');
const { dbApi, missionListQuery } = await import('./db.js');

const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'timon-xproj-')));
const MOTION = join(WORK, 'motion');
const SITE = join(WORK, 'site');
const SHARED = join(WORK, 'site', 'shared');
const WORKTREE = join(WORK, 'worktrees', 'task-1');
for (const dir of [MOTION, SITE, SHARED, WORKTREE]) mkdirSync(dir, { recursive: true });
const HOME = join(WORK, 'home');
const ROOTS = [{ slug: 'motion', root: MOTION }, { slug: 'site', root: SITE }];
const scope = (over: Partial<{ cwd: string; projects: string[]; extraDirs: { path: string; mode: 'read' | 'write' }[] }> = {}) =>
  ({ cwd: MOTION, projects: ['motion'], extraDirs: [], ...over });

test('a shell line that moves into another repository and commits writes there', () => {
  assert.deepEqual(shellWriteTargets(`cd ${SITE} && git add -A && git commit -m "fit"`, MOTION, HOME), [SITE]);
  assert.deepEqual(shellWriteTargets('cd ../site && git commit -am x', MOTION, HOME), [SITE]);
  assert.deepEqual(shellWriteTargets(`git -C ${SITE} commit -m x`, MOTION, HOME), [SITE]);
  assert.deepEqual(shellWriteTargets(`git --work-tree=${SITE} checkout -b fix/hero`, MOTION, HOME), [SITE]);
});

test('reading another repository writes nothing', () => {
  assert.deepEqual(shellWriteTargets(`cat ${SITE}/src/hero.css | grep title`, MOTION, HOME), []);
  assert.deepEqual(shellWriteTargets(`git -C ${SITE} log --oneline -5 && git -C ${SITE} status`, MOTION, HOME), []);
  assert.deepEqual(shellWriteTargets(`sed -n 1,20p ${SITE}/a.css && rg hero ${SITE}`, MOTION, HOME), []);
  assert.deepEqual(shellWriteTargets(`ls ${SITE} 2>/dev/null; echo done >&2`, MOTION, HOME), []);
});

test('a shell\'s -c script is read like a line of its own: codex wraps every command in one (#625)', () => {
  for (const command of [
    `/bin/bash -lc 'ls ${SITE}'`, `bash -c "cat ${SITE}/a.css | grep title"`, `/usr/bin/zsh -l -c 'git -C ${SITE} status'`,
    `sh -c 'cd ${SITE} && ls' 2>&1`, `timeout 10 /bin/sh -c 'ls ${SITE}'`,
  ]) assert.deepEqual(writeTargetsOf('bash', { command }, MOTION, HOME), [], command);
  assert.deepEqual(shellWriteTargets(`/bin/bash -lc 'echo x > ${SITE}/a.txt'`, MOTION, HOME), [join(SITE, 'a.txt')]);
  assert.deepEqual(shellWriteTargets(`/bin/bash -lc "cd ${SITE} && git commit -am 'fit'"`, MOTION, HOME), [SITE]);
  // Its `cd` stays inside it, and its own redirection stays the outer shell's.
  assert.deepEqual(shellWriteTargets(`bash -c 'cd ${SITE}' && git commit -am x`, MOTION, HOME), [MOTION]);
  assert.deepEqual(shellWriteTargets(`bash -lc 'ls' > ${SITE}/list`, MOTION, HOME), [join(SITE, 'list')]);
  // What cannot be read stays a command that writes where it runs.
  for (const command of [
    `bash -c 'cat > "$1"' _ ${SITE}/a.txt`, 'bash -lc "$CMD"', 'bash deploy.sh', 'bash -o posix -c ls',
  ]) assert.deepEqual(shellWriteTargets(command, MOTION, HOME), [MOTION], command);
});

test('redirections, in-place edits and the operands of writing commands are writes', () => {
  assert.deepEqual(shellWriteTargets(`echo x > ${SITE}/a.txt`, MOTION, HOME), [join(SITE, 'a.txt')]);
  assert.deepEqual(shellWriteTargets(`printf x >> "${SITE}/b c.txt"`, MOTION, HOME), [join(SITE, 'b c.txt')]);
  assert.ok(shellWriteTargets(`sed -i 's/a/b/' ${SITE}/a.css`, MOTION, HOME).includes(join(SITE, 'a.css')));
  assert.ok(shellWriteTargets(`rm -rf ${SITE}/dist`, MOTION, HOME).includes(join(SITE, 'dist')));
  // A copy writes its destination only: the source is read.
  const copy = shellWriteTargets(`cp ${SITE}/logo.svg ./assets/`, MOTION, HOME);
  assert.ok(copy.includes(join(MOTION, 'assets')));
  assert.ok(!copy.includes(join(SITE, 'logo.svg')));
  assert.ok(shellWriteTargets('touch ~/notes.md', MOTION, HOME).includes(join(HOME, 'notes.md')));
});

test('a file tool names its file, an apply-patch body its own', () => {
  assert.deepEqual(writeTargetsOf('Edit', { file_path: `${SITE}/src/hero.css`, old_string: 'a', new_string: 'b' }, MOTION, HOME),
    [join(SITE, 'src', 'hero.css')]);
  assert.deepEqual(writeTargetsOf('Write', { file_path: 'docs/PROGRESS.md', content: '…' }, MOTION, HOME), [join(MOTION, 'docs', 'PROGRESS.md')]);
  assert.deepEqual(writeTargetsOf('apply_patch', { input: `*** Begin Patch\n*** Update File: ${SITE}/a.ts\n@@\n-a\n+b\n*** End Patch` }, MOTION, HOME),
    [join(SITE, 'a.ts')]);
  assert.deepEqual(writeTargetsOf('Read', { file_path: `${SITE}/a.ts` }, MOTION, HOME), []);
  assert.deepEqual(writeTargetsOf('Bash', { command: `cd ${SITE} && npm run build` }, MOTION, HOME), [SITE]);
});

test('agy\'s shapes (#587): its edit_file Target is the replaced text, its shell line a CommandLine', () => {
  // `Target` + `Replacement`: the text replaced, never a file, even when it reads like a path.
  assert.deepEqual(writeTargetsOf('edit', { Path: `${MOTION}/a.ts`, Target: '/api/v1/foo', Replacement: '/api/v2/foo' }, MOTION, HOME),
    [join(MOTION, 'a.ts')]);
  assert.deepEqual(writeTargetsOf('edit', { Path: `${MOTION}/a.ts`, Target: '../site/x', ReplacementContent: 'y' }, MOTION, HOME),
    [join(MOTION, 'a.ts')]);
  assert.deepEqual(writeTargetsOf('edit', { edits: [{ path: 'b.ts', target: '~/x', replacement: 'y' }] }, MOTION, HOME),
    [join(MOTION, 'b.ts')], 'each edit of a list read alike');
  // A move's target stays a path.
  assert.deepEqual(writeTargetsOf('move', { source: 'a.ts', target: `${SITE}/a.ts` }, MOTION, HOME),
    [join(MOTION, 'a.ts'), join(SITE, 'a.ts')]);
  assert.deepEqual(writeTargetsOf('Bash', { CommandLine: `cd ${SITE} && npm run build`, WaitMsBeforeAsync: 5000 }, MOTION, HOME), [SITE]);
});

test('a replacement\'s target is a snippet only beside the file it writes: otherwise a path (fail-closed)', () => {
  // No other field names the file: the target may be one, and is read so.
  assert.deepEqual(writeTargetsOf('edit', { Target: `${SITE}/a.ts`, Replacement: 'y' }, MOTION, HOME), [join(SITE, 'a.ts')]);
  assert.deepEqual(writeTargetsOf('edit', { Path: '  ', Target: `${SITE}/a.ts`, Replacement: 'y' }, MOTION, HOME),
    [join(SITE, 'a.ts')], 'a blank path names no file');
  assert.deepEqual(writeTargetsOf('edit', { edits: [{ target: `${SITE}/a.ts`, replacement: 'y' }] }, MOTION, HOME),
    [join(SITE, 'a.ts')], 'an edit of a list with no file anywhere');
  // The list's file is named by the call that carries it.
  assert.deepEqual(writeTargetsOf('edit', { Path: 'a.ts', edits: [{ target: `${SITE}/x`, replacement: 'y' }] }, MOTION, HOME),
    [join(MOTION, 'a.ts')]);
  // No replacement: a target is a path, whatever sits beside it.
  assert.deepEqual(writeTargetsOf('edit', { Path: 'a.ts', Target: `${SITE}/b.ts` }, MOTION, HOME),
    [join(MOTION, 'a.ts'), join(SITE, 'b.ts')]);
});

test('one validated reading of a shell call\'s command fields', () => {
  assert.deepEqual(inputCommands({ command: 'ls', CommandLine: 'pwd' }).map((c) => c.text), ['ls', 'pwd']);
  assert.deepEqual(inputCommands({ command: '', cmd: 42, CommandLine: 'pwd' }).map((c) => c.text), ['pwd'],
    'a blank or non-string field never hides the one that holds the command');
  assert.deepEqual(inputCommands({ cmd: ['ls', '-la'] }), [{ text: 'ls -la', words: true }]);
  assert.deepEqual(inputCommands({ cmd: [], command: ['ls', 1] }), []);
  assert.deepEqual(inputCommands({ command: 'ls', CommandLine: ' ls ' }).length, 1, 'the same line twice is one');
  assert.equal(inputCommand({ CommandLine: 'df -h' })?.text, 'df -h');
  assert.equal(inputCommand({ command: 'ls', CommandLine: 'rm -rf x' }), null, 'fields that disagree name no single command');
  assert.equal(inputCommand('ls'), null);
  // A write guard reads every field: what any of them would write counts.
  assert.deepEqual(writeTargetsOf('Bash', { command: 0, CommandLine: `cd ${SITE} && npm run build` }, MOTION, HOME), [SITE]);
  assert.deepEqual(writeTargetsOf('Bash', { command: 'ls', CommandLine: `cd ${SITE} && npm run build` }, MOTION, HOME), [SITE]);
  const execute = { kind: 'execute', paths: [] };
  assert.deepEqual(callWriteTargets('df', { command: 'ls', CommandLine: `cd ${SITE} && npm run build` }, MOTION, execute, HOME),
    { targets: [SITE], unread: false });
  assert.deepEqual(callWriteTargets(`cd ${SITE} && npm run build`, { command: 7 }, MOTION, execute, HOME),
    { targets: [SITE], unread: false }, 'no command in the input: the title');
  assert.deepEqual(callWriteTargets('df', { command: 'ls', CommandLine: 'x'.repeat(70 * 1024) }, MOTION, execute, HOME),
    { targets: [], unread: true }, 'a line out of bounds: the call cannot be read');
});

test('only another project\'s folder counts, and a write extra folder is allowed', () => {
  const writes = projectWrites(scope(), [join(SITE, 'a.css'), join(MOTION, 'b.css'), join(WORK, 'elsewhere.txt')], ROOTS);
  assert.deepEqual(writes, [{ project: 'site', path: join(SITE, 'a.css'), via: 'foreign' }]);
  const shared = projectWrites(scope({ extraDirs: [{ path: SHARED, mode: 'write' }] }), [join(SHARED, 'x'), join(SITE, 'y')], ROOTS);
  assert.deepEqual(shared.map((w) => w.via).sort(), ['extra_dir', 'foreign']);
  // A read extra folder grants no write.
  const read = projectWrites(scope({ extraDirs: [{ path: SHARED, mode: 'read' }] }), [join(SHARED, 'x')], ROOTS);
  assert.equal(read[0]?.via, 'foreign');
});

test('a task worktree writing into its own project\'s repository is not a cross-project write', () => {
  // The merger moves the base of its own project's main repository.
  assert.deepEqual(projectWrites(scope({ cwd: WORKTREE }), [MOTION, join(MOTION, '.git')], ROOTS), []);
  assert.equal(projectWrites(scope({ cwd: WORKTREE }), [SITE], ROOTS)[0]?.project, 'site');
  // A mission with no project of its own still may write in its working directory.
  assert.deepEqual(projectWrites(scope({ cwd: SITE, projects: [] }), [join(SITE, 'a')], ROOTS), []);
});

test('a project rooted at the home folder or a disk root claims nothing', () => {
  const roots = projectRoots([{ slug: 'home', cwd: HOME }, { slug: 'root', cwd: '/' }, { slug: 'site', cwd: SITE }], HOME);
  assert.deepEqual(roots.map((r) => r.slug), ['site']);
});

test('a write that went through is recorded against the project it touched; a refused one is not', () => {
  writeMeta('motion', { cwd: MOTION });
  writeMeta('site', { cwd: SITE });
  forgetProjectRoots();
  dbApi.createMission('m-motion', 'motion.main', 'fix the hero', { channel: 'chat' });
  dbApi.createMission('m-site', 'site.main', 'site work', { channel: 'chat' });
  const call = (id: string, file: string) => ({ message: { content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: file } }] } });
  const result = (id: string, isError = false) => ({ message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] } });
  noteToolCalls('m-motion', scope(), call('t1', join(SITE, 'src', 'hero.css')));
  noteToolCalls('m-motion', scope(), call('t2', join(SITE, 'docs', 'PROGRESS.md')));
  noteToolCalls('m-motion', scope(), call('t3', join(MOTION, 'own.css')));
  noteToolResults('m-motion', result('t1'));
  noteToolResults('m-motion', result('t2', true));
  noteToolResults('m-motion', result('t3'));
  const writes = projectWritesOf(['m-motion', 'm-site']);
  assert.deepEqual(writes.get('m-motion')?.map((w) => [w.project, w.writes, w.last_path]), [['site', 1, join(SITE, 'src', 'hero.css')]]);
  assert.equal(writes.has('m-site'), false);
  assert.deepEqual(missionsThatWroteInto('site'), ['m-motion']);
});

test('a project\'s mission list also returns the missions of other projects that wrote into it', () => {
  const query = missionListQuery(['site.main'], undefined, null, undefined, { wroteInto: 'site' });
  assert.ok(query !== 'all' && query !== 'none');
  const ids = (dbApi.listMissions(50, ['site.main'], undefined, null, undefined, { wroteInto: 'site' })).map((m) => m.id).sort();
  assert.deepEqual(ids, ['m-motion', 'm-site']);
  // Without the flag the list stays the project's own agents.
  assert.deepEqual(dbApi.listMissions(50, ['site.main']).map((m) => m.id), ['m-site']);
  // A project with no agent still lists the missions that wrote into it.
  assert.deepEqual(dbApi.listMissions(50, [], undefined, null, undefined, { wroteInto: 'site' }).map((m) => m.id), ['m-motion']);
});

/* ── Series worktrees (`series-ground.ts`) ─────────────────────────────── */

const SERIES = join(WORK, 'series-worktrees');
/** A series folder whose checkout is a linked worktree of `repo`, as `git worktree add` writes it. */
function seriesCheckout(id: string, repo: string): string {
  const checkout = join(SERIES, id, 'checkout');
  const gitDir = join(repo, '.git', 'worktrees', id);
  mkdirSync(checkout, { recursive: true });
  mkdirSync(gitDir, { recursive: true });
  writeFileSync(join(checkout, '.git'), `gitdir: ${gitDir}\n`);
  writeFileSync(join(gitDir, 'commondir'), '../..\n');
  return checkout;
}
const OWN_SERIES = seriesCheckout('pilot-1', join(WORK, 'pr-elsewhere'));
const MOTION_SERIES = seriesCheckout('motion-job', MOTION);
const SITE_SERIES = seriesCheckout('site-job', SITE);
mkdirSync(join(SERIES, 'bare-job'), { recursive: true });

test('the series a mission pilots, and a series of its own project\'s repository, are its ground; no other series is', () => {
  const outside = (over: Parameters<typeof scope>[0] & { seriesId?: string | null }, path: string) =>
    outsideProjectPaths({ ...scope(), ...over }, [path], ROOTS, process.platform, join(WORK, 'tmp'), SERIES);
  // The folder `timon pr branch` gave the pilot, whatever repository it checks out.
  assert.deepEqual(outside({ seriesId: 'pilot-1' }, join(OWN_SERIES, 'src', 'a.ts')), []);
  assert.deepEqual(outside({ seriesId: null }, join(OWN_SERIES, 'src', 'a.ts')), [join(OWN_SERIES, 'src', 'a.ts')]);
  // Failing that, a checkout of one of its projects' repositories.
  assert.deepEqual(outside({}, join(MOTION_SERIES, 'src', 'a.ts')), []);
  // Another project's series, a folder with no checkout and the series root itself stay outside.
  for (const path of [join(SITE_SERIES, 'a.ts'), join(SERIES, 'bare-job', 'a.ts'), join(SERIES, 'a.ts')]) {
    assert.deepEqual(outside({ seriesId: 'pilot-1' }, path), [path], path);
  }
  // A mission with no project claims no series by repository.
  assert.deepEqual(outside({ cwd: join(WORK, 'loose'), projects: [] }, join(MOTION_SERIES, 'a.ts')), [join(MOTION_SERIES, 'a.ts')]);
  // A series id that is no plain folder name grants nothing.
  assert.deepEqual(outside({ seriesId: '..' }, join(WORK, 'a.ts')), [join(WORK, 'a.ts')]);
});

test('the fence is handed the series of the mission\'s projects\' repositories only', () => {
  assert.deepEqual(projectSeriesIds(['motion'], ROOTS, process.platform, SERIES), ['motion-job']);
  assert.deepEqual(projectSeriesIds(['motion', 'site'], ROOTS, process.platform, SERIES).sort(), ['motion-job', 'site-job']);
  assert.deepEqual(projectSeriesIds([], ROOTS, process.platform, SERIES), []);
  assert.deepEqual(projectSeriesIds(['motion'], ROOTS, process.platform, join(WORK, 'no-series-yet')), []);
});

test('a file edit is told from any other call: by its tool name, or by a session call\'s kind', () => {
  const cwd = join(WORK, 'motion');
  assert.deepEqual(fileEditTargets('Edit', { file_path: 'src/a.ts' }, cwd), { targets: [join(cwd, 'src', 'a.ts')], unread: false });
  assert.deepEqual(fileEditTargets('write', { path: join(WORK, 'b.md') }, cwd), { targets: [join(WORK, 'b.md')], unread: false });
  assert.deepEqual(fileEditTargets('Write', {}, cwd), { targets: [], unread: true }, 'an edit naming no file is unread');
  for (const tool of ['Bash', 'WebFetch', 'mcp__timon__kanban_add', 'Read']) {
    assert.equal(fileEditTargets(tool, { command: 'echo x > a', file_path: 'a' }, cwd), null, tool);
  }
  assert.deepEqual(fileEditTargets('File src/c.ts', {}, cwd, { kind: 'edit', paths: ['src/c.ts'] }), { targets: [join(cwd, 'src', 'c.ts')], unread: false });
  assert.equal(fileEditTargets('Edit', { file_path: 'a' }, cwd, { kind: 'execute', paths: [] }), null, 'the kind wins over the title');
  assert.equal(fileEditTargets('Read', {}, cwd, { kind: 'read', paths: ['a'] }), null);
});
