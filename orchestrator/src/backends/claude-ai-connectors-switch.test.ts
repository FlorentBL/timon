/**
 * #318: excluding a claude.ai connector hides its tools but not the server instructions Claude Code
 * sends for it. The only switch Claude Code has is all-or-nothing, so it is set when the agent
 * excludes every connector Timon knows, and never otherwise.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { TIMON_HOME } from '../paths.js';
import { MCP_DIR } from '../mcp.js';
import { mountOfficialProviders, buildUnderSeal } from '../../tests/helpers/official-providers.js';
import { setSetting } from '../settings.js';
import type { BuildSpawnOpts } from './types.js';

// The agent's own settings are what is under test: the global switch leaves them in charge.
setSetting('TIMON_ACCOUNT_CONNECTORS', 'allowed');

mkdirSync(MCP_DIR, { recursive: true });
for (const [id, key] of [['ext-claude.ai-notion', 'claude.ai Notion'], ['ext-claude.ai-nexlev', 'claude.ai NexLev']] as const) {
  writeFileSync(join(MCP_DIR, `${id}.json`), JSON.stringify({
    id, name: key, transport: { type: 'external', claude_key: key }, source: 'claude_ai',
  }));
}
await mountOfficialProviders();

function opts(excluded: string[], noAccountConnectors?: boolean): BuildSpawnOpts {
  return {
    agentName: 'acme.main', systemPrompt: 'Test', message: 'Test', resumeSession: null, missionId: randomUUID(),
    cfg: {
      excluded_mcp_servers: excluded, cwd: TIMON_HOME,
      ...(noAccountConnectors === undefined ? {} : { no_account_connectors: noAccountConnectors }),
    },
  };
}

function settingsOf(args: string[]): Record<string, unknown> {
  const raw = args.flatMap((a, i) => (args[i - 1] === '--settings' ? [a] : []));
  return Object.assign({}, ...raw.map((r) => JSON.parse(r) as Record<string, unknown>));
}

test('every connector excluded: Claude Code is told not to load the claude.ai connectors', async () => {
  const spec = await buildUnderSeal('claude', opts(['ext-claude.ai-notion', 'ext-claude.ai-nexlev']));
  assert.equal(settingsOf(spec.args).disableClaudeAiConnectors, true);
  assert.ok(spec.args[spec.args.indexOf('--disallowedTools') + 1]!.includes('mcp__claude_ai_Notion__*'));
});

test('one connector kept: the switch stays off, the tool rules still apply', async () => {
  const spec = await buildUnderSeal('claude', opts(['ext-claude.ai-notion']));
  assert.equal(settingsOf(spec.args).disableClaudeAiConnectors, undefined);
});

test('nothing excluded: no switch', async () => {
  const spec = await buildUnderSeal('claude', opts([]));
  assert.equal(settingsOf(spec.args).disableClaudeAiConnectors, undefined);
});

test('no_account_connectors: the switch is set and every connector is hidden, whatever is excluded', async () => {
  const spec = await buildUnderSeal('claude', opts([], true));
  assert.equal(settingsOf(spec.args).disableClaudeAiConnectors, true);
  const denied = spec.args[spec.args.indexOf('--disallowedTools') + 1]!;
  assert.ok(denied.includes('mcp__claude_ai_Notion__*') && denied.includes('mcp__claude_ai_NexLev__*'));
});

test('no_account_connectors with one connector kept: the switch is still set', async () => {
  const spec = await buildUnderSeal('claude', opts(['ext-claude.ai-notion'], true));
  assert.equal(settingsOf(spec.args).disableClaudeAiConnectors, true);
});

test('no_account_connectors off: the exclusion rule alone decides', async () => {
  const spec = await buildUnderSeal('claude', opts(['ext-claude.ai-notion'], false));
  assert.equal(settingsOf(spec.args).disableClaudeAiConnectors, undefined);
});

test('no_account_connectors with no connector discovered yet: the switch is set', async () => {
  const { rmSync } = await import('node:fs');
  const saved = [...['ext-claude.ai-notion', 'ext-claude.ai-nexlev']].map((id) => [id, join(MCP_DIR, `${id}.json`)] as const);
  const kept = saved.map(([id, file]) => [id, readFileSync(file, 'utf8')] as const);
  for (const [, file] of saved) rmSync(file);
  try {
    const spec = await buildUnderSeal('claude', opts([], true));
    assert.equal(settingsOf(spec.args).disableClaudeAiConnectors, true);
    assert.equal(settingsOf((await buildUnderSeal('claude', opts([]))).args).disableClaudeAiConnectors, undefined);
  } finally {
    for (const [id, body] of kept) writeFileSync(join(MCP_DIR, `${id}.json`), body);
  }
});
