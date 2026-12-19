/**
 * Every ACP provider of this repository says what each permission mode it offers does to its agent.
 *
 * An ACP agent opens its session in a mode of its own. Left in one that approves edits by itself, the agent never
 * asks Timon about them: Timon declares no `fs` capability, so the agent writes the files itself, and `plan` or
 * `default` promises what the agent does not do. That is how Devin, installed from the catalogue, edited files in
 * read-only with nothing in Timon noticing. A provider avoids it in one of three ways, and this test wants one of
 * them for every mode it offers:
 *
 *   - `sessionModes` maps the mode to one of the agent's own (the driver switches the session to it);
 *   - `permissionsByAgent`: the agent arbitrates its own tool uses, whatever the mode (opencode);
 *   - an entry of `KEPT_ON_PURPOSE` below, saying why the mode the agent opens in already holds.
 *
 * And Timon's Auto, which hands each action to the CLI's own judge, is offered only by a provider that selects that
 * judge: `sessionModes.auto`.
 *
 * Adding a provider, or a mode to one, therefore fails here until somebody wrote down what the agent does in it.
 * The behaviour itself (the mode the session ends in) is played by the conformance bench (`acpSessionChecks` with
 * `modes`, in `acp.test.ts`) and by the registry's own tests.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { InstalledAgent } from '../providers/acp-registry/store.js';

const { PERMISSION_MODES } = await import('../backends/permission-models.js');
const { ACP_AGENTS, ACP_SUPPORTED_MODES } = await import('../../official-providers/provider-acp/lib/agents.js');
const { QWEN_AGENT } = await import('../../official-providers/provider-qwen/lib/agent.js');
const { KIMI_CODE_AGENT, KIMI_SUPPORTED_MODES } = await import('../../official-providers/provider-kimi-code/lib/agent.js');
const { CURSOR, CURSOR_SUPPORTED_MODES } = await import('../../../examples/plugin-provider-cursor/lib/cursor.js');
const { registryAgentSpec, registrySupportedModes } = await import('../providers/acp-registry/service.js');

type PermissionMode = import('../backends/permission-models.js').PermissionMode;
type AcpAgentSpec = import('../backends/acp/provider.js').AcpAgentSpec;

/** One provider as the daemon registers it: its row, and the modes its definition offers (every mode when none). */
type Case = { readonly label: string; readonly spec: AcpAgentSpec; readonly offered: readonly PermissionMode[] };

/** A mode a provider offers without switching its agent, and why the agent's own mode already holds there. */
const KEPT_ON_PURPOSE: Readonly<Record<string, Readonly<Partial<Record<PermissionMode, string>>>>> = {
  cursor: Object.fromEntries(CURSOR_SUPPORTED_MODES.map((mode) => [mode,
    'Cursor asks for every tool use (its ACP documentation): the gate settles each request by the mode.'])),
};

function installed(id: string): InstalledAgent {
  return {
    id, name: id, version: '1.0.0', target: 'linux-x86_64', integrity: 'sha256',
    archiveSha256: 'a'.repeat(64), treeSha256: 'b'.repeat(64), cmd: 'bin/agent', args: [], installedAt: 0,
  };
}

const supported = (id: string): readonly PermissionMode[] =>
  Object.hasOwn(ACP_SUPPORTED_MODES, id) ? ACP_SUPPORTED_MODES[id as keyof typeof ACP_SUPPORTED_MODES] : PERMISSION_MODES;

const CASES: readonly Case[] = [
  ...ACP_AGENTS.map((spec) => ({ label: spec.id, spec, offered: supported(spec.id) })),
  { label: 'qwen', spec: QWEN_AGENT, offered: PERMISSION_MODES },
  { label: 'kimi-code', spec: KIMI_CODE_AGENT, offered: KIMI_SUPPORTED_MODES },
  { label: 'cursor', spec: CURSOR, offered: CURSOR_SUPPORTED_MODES },
  // The catalogue: an agent with a reviewed table, and one nobody wrote a table for.
  ...['mistral-vibe', 'devin', 'some-unknown-agent'].map((id) => ({
    label: `acp-registry:${id}`, spec: registryAgentSpec(installed(id), '/opt/agent', null), offered: registrySupportedModes(id),
  })),
];

/** The modes `c` offers that nothing covers: no table entry, no agent that arbitrates itself, no written reason. */
function uncovered(c: Case): PermissionMode[] {
  if (c.spec.permissionsByAgent === true) return [];
  const table = c.spec.sessionModes ?? {};
  const kept = KEPT_ON_PURPOSE[c.label] ?? {};
  return c.offered.filter((mode) => !Object.hasOwn(table, mode) && !Object.hasOwn(kept, mode));
}

test('every permission mode an ACP provider offers is mapped, arbitrated by the agent, or kept with a reason', () => {
  const gaps = CASES.flatMap((c) => uncovered(c).map((mode) => `${c.label}: ${mode}`));
  assert.deepEqual(gaps, [], 'map each mode in `sessionModes`, stop offering it (`supportedModes`), or write why the agent\'s own mode holds');
});

test('Auto is offered only by a provider that selects the agent\'s own judge for it', () => {
  const lying = CASES.filter((c) => c.offered.includes('auto') && !Object.hasOwn(c.spec.sessionModes ?? {}, 'auto')).map((c) => c.label);
  assert.deepEqual(lying, [], 'Auto hands each action to the CLI\'s judge: map `auto` to the mode that runs it, or leave Auto out');
});

test('a reason kept on purpose names a mode the provider still offers', () => {
  for (const [label, modes] of Object.entries(KEPT_ON_PURPOSE)) {
    const c = CASES.find((candidate) => candidate.label === label);
    assert.ok(c, `${label}: no such provider`);
    for (const mode of Object.keys(modes)) {
      assert.ok((c.offered as readonly string[]).includes(mode), `${label}: \`${mode}\` is no longer offered, drop its reason`);
      assert.ok(!Object.hasOwn(c.spec.sessionModes ?? {}, mode), `${label}: \`${mode}\` is mapped now, drop its reason`);
    }
  }
});

test('the test sees every ACP agent the product ships', () => {
  assert.deepEqual(ACP_AGENTS.map((spec) => spec.id).sort(), ['antigravity', 'hermes', 'opencode']);
});
