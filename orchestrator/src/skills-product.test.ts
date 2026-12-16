/**
 * The skills the dispatcher injects into every task (`timon-task`, plus
 * `timon-worktree` in a worktree) and the one the preamble names
 * (`timon-delegate`) must exist on a fresh install: without them a task spawns
 * with neither its closing protocol nor its `allowed_tools`, and the only trace
 * is a warning in the daemon log.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { seedBundledSkills, getSkill, upsertSkill, readSkillsContent, readSkillsAllowedTools, isSystemSkillId } =
  await import('./skills.js');
const { skillDir } = await import('./paths.js');
const { listSkillFiles, readSkillFile } = await import('./skill-files.js');
const { PRODUCT_SKILLS } = await import('./skills-product.js');

const IDS = ['timon-task', 'timon-worktree', 'timon-delegate'];
const CLI = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'timon'), 'utf8');

function freshSeed(): void {
  for (const id of IDS) rmSync(skillDir(id), { recursive: true, force: true });
  seedBundledSkills();
}

function shipped(id: string): (typeof PRODUCT_SKILLS)[number] {
  return PRODUCT_SKILLS.find((s) => s.id === id)!;
}

/** The seeded SKILL.md, then each file next to it as `skill_get` (id, file) serves it. */
function seededText(id: string): string {
  const files = listSkillFiles(id).map((f) => readSkillFile(id, f.path).content);
  return [getSkill(id)!.content, ...files].join('\n');
}

test('a fresh home gets the three skills, readable by the spawn without a warning', (t) => {
  freshSeed();
  const warn = t.mock.method(console, 'warn', () => {});
  const read = readSkillsContent(IDS);
  assert.deepEqual(read.map((s) => s.id), IDS);
  assert.equal(warn.mock.callCount(), 0);
  for (const id of IDS) assert.equal(isSystemSkillId(id), true, `${id} is reserved to the operator`);
});

test('they carry the tool grants a task relies on, and nothing broader', () => {
  freshSeed();
  assert.deepEqual(readSkillsAllowedTools(['timon-task']), ['Bash(timon:*)']);
  assert.deepEqual(readSkillsAllowedTools(['timon-worktree']), ['Bash(timon:*)', 'Bash(git:*)']);
  assert.deepEqual(readSkillsAllowedTools(['timon-delegate']), []);
});

test('an install seeded with an older text gets the current one and its files; an edit at the current version stays', async () => {
  const { existsSync, writeFileSync } = await import('node:fs');
  const { skillFile } = await import('./paths.js');
  for (const id of ['timon-task', 'timon-worktree']) {
    const skill = shipped(id);
    assert.ok(skill.version !== undefined && skill.version >= 1, `${id} is versioned`);
    const files = Object.keys(skill.files ?? {});
    assert.ok(files.length > 0, `${id} ships its reference files`);
    freshSeed();
    const current = getSkill(id)!.content;
    assert.ok(current.includes(`timon-bundled-version: ${skill.version}`), `${id} carries its version mark`);
    assert.deepEqual(listSkillFiles(id).map((f) => f.path), [...files].sort(), `${id}: skill_get lists the files`);
    for (const rel of files) assert.equal(readSkillFile(id, rel).content, skill.files![rel], `${id}: skill_get reads ${rel}`);

    // What an older build seeded: one body, no reference file, a lower mark.
    writeFileSync(skillFile(id), `${skill.content.trimEnd()}\n\n<!-- timon-bundled-version: ${skill.version - 1} -->\n`, 'utf8');
    rmSync(join(skillDir(id), 'references'), { recursive: true, force: true });
    seedBundledSkills();
    assert.equal(getSkill(id)!.content, current, `${id}: the older copy is replaced`);
    for (const rel of files) assert.equal(readSkillFile(id, rel).content, skill.files![rel], `${id}: ${rel} is seeded with the body`);
    assert.match(seededText(id), /--landing pr|landing: pr/);

    // An operator's edit at the current version stays, body and files; a deleted file comes back.
    const edited = `${current}\n<!-- edited by the operator -->\n`;
    upsertSkill(id, edited);
    const [first, second] = files;
    const editedFile = `${skill.files![first!]}\n<!-- edited by the operator -->\n`;
    writeFileSync(join(skillDir(id), ...first!.split('/')), editedFile, 'utf8');
    if (second) rmSync(join(skillDir(id), ...second.split('/')));
    seedBundledSkills();
    assert.equal(getSkill(id)!.content, edited, `${id}: an edit at the current version stays`);
    assert.equal(readSkillFile(id, first!).content, editedFile, `${id}: an edited file stays`);
    if (second) assert.ok(existsSync(join(skillDir(id), ...second.split('/'))), `${id}: a missing file the body cites is restored`);
  }
});

test('every reference the task skills cite ships next to them', () => {
  for (const id of ['timon-task', 'timon-worktree']) {
    const skill = shipped(id);
    const all = [skill.content, ...Object.values(skill.files ?? {})].join('\n');
    const cited = new Set([...all.matchAll(/`(references\/[a-z-]+\.md)`/g)].map((m) => m[1]!));
    assert.ok(cited.size > 0, id);
    for (const rel of cited) {
      const owner = rel in (skill.files ?? {}) ? id : 'timon-task';
      assert.ok(rel in (shipped(owner).files ?? {}), `${id} cites ${rel}, which no skill ships`);
    }
  }
});

test('the unversioned product skill is never replaced, edited or not', () => {
  freshSeed();
  const edited = `${getSkill('timon-delegate')!.content}\n<!-- edited by the operator -->\n`;
  upsertSkill('timon-delegate', edited);
  seedBundledSkills();
  assert.equal(getSkill('timon-delegate')!.content, edited);
});

test('the shipped text holds nothing of the machine it was written on', () => {
  freshSeed();
  for (const id of IDS) {
    const content = seededText(id);
    for (const leak of [/\bRom\b/, /\/home\//, /~\/\.timon/, /\.timon-dev/, /pkos/i, /riderfx/, /mail-sentinel/, /adhero/, /[À-ÿ]/]) { // french-ok: the letters that betray French
      assert.doesNotMatch(content, leak, `${id} contains ${leak}`);
    }
  }
});

test('the closing protocol is in the pasted body: done with a comment, block, verdict, full sha, no hand-made chaining', () => {
  freshSeed();
  // The body is what every task receives; a reference is read only when the agent thinks of it.
  const task = getSkill('timon-task')!.content;
  for (const needle of [
    'TASK_ID', 'timon task done', 'timon task block', '--comment-file', '--comment-stdin', 'never piped', '--merged-sha',
    '40 hex', 'never create a follow-up', 'code-self', 'summary', '--todo', 'Never tick',
  ]) {
    assert.ok(task.includes(needle), `timon-task misses ${needle}`);
  }
  const worktree = getSkill('timon-worktree')!.content;
  assert.match(worktree, /verdict: pass/);
  assert.match(worktree, /verdict: changes_requested/);
  assert.match(worktree, /Do not create the review task/);
  assert.match(worktree, /--comment-file/);
  // The base moves by reference: a fast-forward run in the main repository
  // moves whatever HEAD stands on, the user's own when it is detached.
  assert.match(worktree, /push \. <your-branch>:<base>/);
  const all = seededText('timon-worktree');
  assert.doesNotMatch(all, /git -C <main-repository> merge --ff-only/);
  assert.doesNotMatch(all, /git checkout <base>/, 'a merger never checks out in the shared repository');
});

/** Every `timon …` command line, with its `\`-continued lines joined. */
function commandLines(content: string): string[] {
  return content.replace(/\\\n\s*/g, ' ').split('\n').filter((l) => /\btimon [a-z]/.test(l));
}

test('every CLI command and flag the skills name exists in the shipped CLI', () => {
  freshSeed();
  let checked = 0;
  for (const id of IDS) {
    for (const line of commandLines(seededText(id))) {
      for (const m of line.matchAll(/\btimon ([a-z-]+)(?: ([a-z-]+))?/g)) {
        const words = m[2] ? `timon ${m[1]} ${m[2]}` : `timon ${m[1]}`;
        // A one-word command (`timon spawn <agent>`) or a sub-command (`timon task done`).
        assert.ok(CLI.includes(words) || CLI.includes(`timon ${m[1]} `), `${id}: unknown command "${words}"`);
        checked++;
      }
      for (const [flag] of line.matchAll(/--[a-z][a-z-]*/g)) {
        assert.ok(CLI.includes(flag), `${id}: the CLI has no ${flag} ("${line.trim()}")`);
      }
    }
  }
  assert.ok(checked >= 30, `only ${checked} commands checked`);
});

test('every merge the task and worktree skills prescribe carries the explicit message the daemon uses', async () => {
  const { integrateMergeMessage, refreshMergeMessage } = await import('./worktree.js');
  for (const id of ['timon-task', 'timon-worktree']) {
    // Wrapped lines of the skill are joined so a command split over two lines reads whole.
    const skill = shipped(id);
    const text = [skill.content, ...Object.values(skill.files ?? {})].join('\n').replace(/\n\s*/g, ' ');
    const merges = [...text.matchAll(/git merge [^`]*/g)].map((m) => m[0]);
    assert.ok(merges.length > 0, id);
    for (const cmd of merges) assert.match(cmd, / -m "merge: /, `${id}: ${cmd}`);
    assert.ok(text.includes(integrateMergeMessage('<base>')), id);
    assert.ok(text.includes(refreshMergeMessage('<base>')), id);
  }
});
