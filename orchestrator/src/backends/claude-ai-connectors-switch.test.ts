/**
 * #318: excluding a claude.ai connector hides its tools but not the server instructions Claude Code
 * sends for it. The only switch Claude Code has is all-or-nothing, so it is set when the agent
 * excludes every connector Timon knows, and never otherwise.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { TIMON_HOME } from '../paths.js';
import { MCP_DIR } from '../mcp.js';
import { mountOfficialProviders, buildUnderSeal } from '../../tests/helpers/official-providers.js';
import type { BuildSpawnOpts } from './types.js';

mkdirSync(MCP_DIR, { recursive: true });
for (const [id, key] of [['ext-claude.ai-notion', 'claude.ai Notion'], ['ext-claude.ai-nexlev', 'claude.ai NexLev']] as const) {
  writeFileSync(join(MCP_DIR, `${id}.json`), JSON.stringify({
    id, name: key, transport: { type: 'external', claude_key: key }, source: 'claude_ai',
  }));
}
await mountOfficialProviders();

function opts(excluded: string[]): BuildSpawnOpts {
  return {
    agentName: 'acme.main', systemPrompt: 'Test', message: 'Test', resumeSession: null, missionId: randomUUID(),
    cfg: { excluded_mcp_servers: excluded, cwd: TIMON_HOME },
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
