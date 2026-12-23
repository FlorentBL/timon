/**
 * While the account connectors are blocked, every way of launching the CLI is
 * told not to load them: in its environment, and in its settings, whatever the
 * agent's own configuration says and whatever Timon has discovered.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { TIMON_HOME } from '../paths.js';
import { MCP_DIR } from '../mcp.js';
import { setSetting } from '../settings.js';
import { mountOfficialProviders, stubCliBinaries } from '../../tests/helpers/official-providers.js';
import { buildSealedSpawn } from './sealed-spawn.js';
import { getBackend } from './index.js';
import { closeLaunchSeal, openLaunchSeal } from './launch-seal.js';
import type { BuildSpawnOpts, SpawnResult } from './types.js';

delete process.env.TIMON_ACCOUNT_CONNECTORS;
mkdirSync(MCP_DIR, { recursive: true });
const stub = (id: string, key: string): void => {
  writeFileSync(join(MCP_DIR, `${id}.json`), JSON.stringify({ id, name: key, transport: { type: 'external', claude_key: key }, source: 'claude_ai' }));
};
stub('ext-claude.ai-notion', 'claude.ai Notion');
await stubCliBinaries('claude');
await mountOfficialProviders();

/** What each kind of launch hands the dialect. */
const LAUNCHES: Record<string, Partial<BuildSpawnOpts>> = {
  'chat, task or routine': {},
  resume: { resumeSession: 'session-1' },
  fork: { resumeSession: 'session-1', resumeAt: 'message-1' },
  'read-only tools': { readOnlyTools: true },
  'one-shot prompt': { oneShot: true, timonMcp: false },
  'sub-agent': { oneShot: true, minimalContext: true, timonMcp: false, readOnlyTools: true },
};

async function launch(extra: Partial<BuildSpawnOpts>, cfg: Partial<BuildSpawnOpts['cfg']> = {}): Promise<SpawnResult> {
  const opts: BuildSpawnOpts = {
    agentName: 'acme.main', systemPrompt: 'Test', message: 'Test', resumeSession: null, missionId: randomUUID(),
    cfg: { cwd: TIMON_HOME, model: 'sonnet', ...cfg }, ...extra,
  };
  const seal = openLaunchSeal(opts.missionId, 'claude', opts, () => `test-token-${opts.missionId}`);
  try {
    return await buildSealedSpawn(getBackend('claude'), opts, seal);
  } finally {
    closeLaunchSeal(seal);
  }
}

/** `--settings` is inline JSON, or the path of a file (the minimal launch, Windows). */
function settingsOf(spec: SpawnResult): Record<string, unknown> {
  const raw = spec.args.flatMap((arg, i) => (spec.args[i - 1] === '--settings' ? [arg] : []));
  return Object.assign({}, ...raw.map((r) => JSON.parse(r.startsWith('{') ? r : readFileSync(r, 'utf8')) as Record<string, unknown>));
}

for (const policy of ['blocked', 'removed'] as const) {
  for (const [name, extra] of Object.entries(LAUNCHES)) {
    test(`${policy}: a ${name} launch loads no account connector`, async () => {
      setSetting('TIMON_ACCOUNT_CONNECTORS', policy);
      // An agent that asks for them, by every setting it has.
      const spec = await launch(extra, { no_account_connectors: false, excluded_mcp_servers: [] });
      assert.equal(spec.env?.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
      assert.equal(settingsOf(spec).disableClaudeAiConnectors, true);
    });
  }
}

test('blocked: a connector discovered later is cut by name too', async () => {
  setSetting('TIMON_ACCOUNT_CONNECTORS', null);
  stub('ext-claude.ai-gmail', 'claude.ai Gmail');
  const spec = await launch({});
  const denied = spec.args[spec.args.indexOf('--disallowedTools') + 1]!;
  assert.ok(denied.includes('mcp__claude_ai_Notion__*') && denied.includes('mcp__claude_ai_Gmail__*'));
});

test('allowed: the agent settings decide again, unchanged', async () => {
  setSetting('TIMON_ACCOUNT_CONNECTORS', 'allowed');
  const open = await launch({});
  assert.equal(open.env?.ENABLE_CLAUDEAI_MCP_SERVERS, undefined);
  assert.equal(settingsOf(open).disableClaudeAiConnectors, undefined);
  assert.ok(!open.args[open.args.indexOf('--disallowedTools') + 1]!.includes('claude_ai'));

  const excluded = await launch({}, { excluded_mcp_servers: ['ext-claude.ai-notion'] });
  assert.ok(excluded.args[excluded.args.indexOf('--disallowedTools') + 1]!.includes('mcp__claude_ai_Notion__*'));
  const sealed = await launch({}, { no_account_connectors: true });
  assert.equal(settingsOf(sealed).disableClaudeAiConnectors, true);
});
