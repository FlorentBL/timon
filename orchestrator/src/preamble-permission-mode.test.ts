/**
 * The preamble follows the mission's permission mode. In the no-guard mode
 * (`bypassPermissions`) the CLI runs without a permission tool, so the preamble
 * must neither describe a classifier and its cards nor send the agent to ask
 * for a permission it already holds: beta testers saw agents asking anyway.
 * In `auto` it says the CLI's own judge decides and what it doubts goes to the
 * user, or is refused when nobody watches; in `acceptEdits` that only file
 * edits in the project pass (decisions of 05/12/2026).
 * In every mode `terminal_propose` is never a way around a refusal.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { buildPromptSegments, upsertAgent, loadConfig } = await import('./agent.js');
const { buildInjections } = await import('./prompt-injections.js');
await import('../tests/helpers/claude-provider.js');
const { getBackend } = await import('./backends/index.js');

function segmentsFor(mode: string | undefined): { preamble: string; backend: string } {
  const name = `preamble-mode-${mode ?? 'unset'}`;
  upsertAgent({
    name,
    system_prompt: 'Witness.',
    config: { backend: 'claude', permission_mode: mode, skills: [], mcp_servers: [], memory_scope: 'NONE' },
  });
  const segments = buildPromptSegments(name, loadConfig(name), getBackend('claude'));
  const body = (id: string) => {
    const s = segments.find((x) => x.id === id);
    assert.ok(s, `the ${id} segment exists`);
    return s.body;
  };
  return { preamble: body('preamble'), backend: body('backend') };
}

const CLASSIFIER = /goes to the classifier/;
const PERMISSION_ASK = /permission to run a tool/;
const NO_GUARD = /This mission runs with no guard/;

test('bypassPermissions: no classifier, no card, no permission asked', () => {
  const { preamble, backend } = segmentsFor('bypassPermissions');
  assert.doesNotMatch(backend, CLASSIFIER);
  assert.match(backend, /no guard \(`bypassPermissions`\): no classifier, no Allow\/Deny card/);
  assert.match(backend, /without ever asking for permission/);
  assert.doesNotMatch(preamble.replace(/\s+/g, ' '), PERMISSION_ASK);
  assert.match(preamble, NO_GUARD);
  assert.match(preamble, /run every command and tool\s+yourself/);
  assert.match(preamble, /`terminal_propose` is only for what you cannot run yourself \(sudo, a password, a restart/);
  assert.match(preamble, /nothing guards this mission: run every command yourself/);
  assert.doesNotMatch(preamble, /a permission still goes through/);
});

for (const mode of ['default', undefined]) {
  test(`${mode ?? 'no mode'}: the guarded wording keeps its classifier, never a tool permission`, () => {
    const { preamble, backend } = segmentsFor(mode);
    assert.match(backend, CLASSIFIER);
    assert.match(backend, /Allow\/Deny card only for ambiguous ones/);
    assert.doesNotMatch(preamble.replace(/\s+/g, ' '), PERMISSION_ASK);
    assert.doesNotMatch(preamble, NO_GUARD);
    assert.match(preamble, /run yourself every command you are allowed to run/);
  });
}

test('auto: the CLI\'s judge decides, what it doubts goes to the user or is refused unattended', () => {
  const { preamble, backend } = segmentsFor('auto');
  const flatBackend = backend.replace(/\s+/g, ' ');
  assert.match(flatBackend, /\(`auto`\): your CLI's classifier is the judge/);
  assert.match(flatBackend, /what it finds doubtful, which Timon never approves on its own: the user gets an Allow\/Deny card/);
  assert.match(flatBackend, /on a mission nobody watches it is refused at once\. Report a refusal; never reach the same result another way/);
  assert.doesNotMatch(backend, /free in your project/);
  assert.doesNotMatch(backend, /Allow\/Deny card only for ambiguous ones/);
  const flat = preamble.replace(/\s+/g, ' ');
  assert.match(flat, /your CLI's own permission judge decides each action/);
  assert.match(flat, /An action it finds doubtful \(a push, a deploy, data sent out, a publish\) waits for the user's approval/);
  assert.match(flat, /refused at once when nobody watches this mission: report it then, never reach the same result another way/);
  assert.doesNotMatch(flat, /free in your project/);
  assert.doesNotMatch(preamble, NO_GUARD);
});

test('acceptEdits: file edits in the project pass, any other command asks or is refused unattended', () => {
  const { preamble, backend } = segmentsFor('acceptEdits');
  const flatBackend = backend.replace(/\s+/g, ' ');
  assert.match(flatBackend, /\(`acceptEdits`\): file edits in your project go through without asking/);
  assert.match(flatBackend, /a shell command included, shows the user an Allow\/Deny card, and on a mission nobody watches it is refused at once/);
  const flat = preamble.replace(/\s+/g, ' ');
  assert.match(flat, /file edits inside your project go through without asking; every other command waits for the user's approval/);
  assert.doesNotMatch(flat, /free in your project/);
});

for (const mode of ['bypassPermissions', 'auto', 'default']) {
  test(`${mode}: a refused command goes to the user once, a person's refusal is final`, () => {
    const flat = segmentsFor(mode).preamble.replace(/\s+/g, ' ');
    assert.match(flat, /`terminal_propose` \(`command` on one line, `note`\) is for sudo, a password, a gesture that would kill your own mission/);
    assert.match(flat, /a command the task needs that your sandbox, Timon's mission fence or your permission mode refused/);
    assert.match(flat, /look for a way to do it within your scope/);
    assert.match(flat, /propose it ONCE, saying in `note` what refused it and why you need it/);
    assert.match(flat, /Never propose a command you can run yourself/);
    assert.match(flat, /A person who refused an Allow\/Deny card or this card has decided for this turn: never get around it with `terminal_propose`/);
    assert.match(flat, /Unattended \(Kanban task, routine, delegated mission\).*your report names the refused command/);
    assert.doesNotMatch(flat, /NEVER use it to get around a command your sandbox/);
  });
}

test('a write refused with Operation not permitted is named, with its setting', () => {
  const bypass = segmentsFor('bypassPermissions').backend.replace(/\s+/g, ' ');
  assert.match(bypass, /`Operation not permitted`\*\* on a write: usually the protection of Timon's files/);
  assert.match(bypass, /setting Mission isolation to Off \(Settings → System → Security\)/);
  const auto = segmentsFor('auto').backend.replace(/\s+/g, ' ');
  assert.match(auto, /`Operation not permitted`\*\* on a write: usually Timon's mission fence/);
  assert.match(auto, /extra folders, or see Mission isolation \(Settings → System → Security\)/);
});

test('a mission switched to bypass shows the no-guard preamble in the injections view', () => {
  segmentsFor('auto');
  const text = (mission: { permission_mode_override: string | null } | null) =>
    buildInjections('preamble-mode-auto', '', mission && { backend_override: null, model_override: null, ...mission })
      .blocks.map((b) => b.content).join('\n');
  assert.doesNotMatch(text(null), NO_GUARD, 'the agent runs in auto');
  assert.match(text({ permission_mode_override: 'bypassPermissions' }), NO_GUARD);
  assert.doesNotMatch(text({ permission_mode_override: null }), NO_GUARD);
});
