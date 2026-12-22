/**
 * `@timon/grepai` is an optional module: a project can keep its `.grepai` folder while the
 * module is off, and nothing of grepai may then reach an agent — no MCP server in its spawn,
 * no "Code index" section in its preamble — and the doctor stops listing the `grepai` program.
 *
 * Throwaway `TIMON_HOME`, no daemon, no bind.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

await import('../tests/helpers/claude-provider.js');

const { setActiveModules, resetActiveModules } = await import('./kernel/module-state.js');
const { CATALOG } = await import('./kernel/catalog.js');
const { grepaiMcpEntry } = await import('./mcp.js');
const { buildEffectivePrompt, upsertAgent, loadConfig } = await import('./agent.js');
const { getBackend } = await import('./backends/index.js');
const { diagnose } = await import('./doctor.js');

const GREPAI = '@timon/grepai';

/** Plays "the kernel booted with (or without) the grepai module". */
function withGrepai<T>(enabled: boolean, fn: () => T): T {
  setActiveModules(CATALOG.map((m) => m.id).filter((id) => enabled || id !== GREPAI));
  try { return fn(); } finally { resetActiveModules(); }
}

const indexed = mkdtempSync(join(tmpdir(), 'grepai-indexed-'));
mkdirSync(join(indexed, '.grepai'));
const plain = mkdtempSync(join(tmpdir(), 'grepai-plain-'));

test('module on: the MCP entry follows the .grepai folder', () => {
  withGrepai(true, () => {
    assert.deepEqual(grepaiMcpEntry(indexed), { command: 'grepai', args: ['mcp-serve'] });
    assert.equal(grepaiMcpEntry(plain), null);
    assert.equal(grepaiMcpEntry(null), null);
  });
});

test('module off with a .grepai folder present: no MCP entry', () => {
  assert.equal(withGrepai(false, () => grepaiMcpEntry(indexed)), null);
});

test('no kernel booted: everything counts as active, the CLI and the tests keep their behaviour', () => {
  resetActiveModules();
  assert.deepEqual(grepaiMcpEntry(indexed), { command: 'grepai', args: ['mcp-serve'] });
});

test('the preamble carries the Code index section only when the module is on and the index exists', () => {
  const agent = 'grepai-optionnel-preambule';
  upsertAgent({ name: agent, system_prompt: '# temoin\n', config: { cwd: indexed } });
  const cfg = loadConfig(agent);
  const backend = getBackend('claude');
  const prompt = (enabled: boolean) => withGrepai(enabled, () => buildEffectivePrompt(agent, cfg, backend, 'une mission quelconque'));

  const on = prompt(true);
  assert.match(on, /\*\*Code index\*\*/);
  assert.match(on, /grepai_search/);

  const off = prompt(false);
  assert.doesNotMatch(off, /Code index/);
  assert.doesNotMatch(off, /grepai/);
  assert.match(off, /## Acting and asking the user/, 'the rest of the preamble is intact');

  // Module on but no index in the cwd: still no section.
  const bare = 'grepai-optionnel-sans-index';
  upsertAgent({ name: bare, system_prompt: '# temoin\n', config: { cwd: plain } });
  assert.doesNotMatch(
    withGrepai(true, () => buildEffectivePrompt(bare, loadConfig(bare), backend, 'une mission quelconque')),
    /Code index/,
  );
});

test('the doctor lists the grepai program only while the module runs', () => {
  const listed = (enabled: boolean) => withGrepai(enabled, () => diagnose().binaries.some((b) => b.name === 'grepai'));
  assert.equal(listed(true), true);
  assert.equal(listed(false), false);
  resetActiveModules();
  assert.equal(diagnose().binaries.some((b) => b.name === 'grepai'), true, 'no kernel booted: listed as before');
});
