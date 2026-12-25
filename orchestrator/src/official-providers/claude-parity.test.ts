import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BACKGROUND_GUIDANCE, FILE_EDIT_GUIDANCE } from '../../official-providers/provider-claude/lib/claude.js';
const { mountOfficialProviders, buildUnderSeal } = await import('../../tests/helpers/official-providers.js');
await mountOfficialProviders();
const { TIMON_HOME } = await import('../paths.js');
const cwd = join(TIMON_HOME, 'project');
mkdirSync(join(cwd, '.grepai'), { recursive: true });
const golden = join(import.meta.dirname, '__fixtures__', 'claude-golden.json');
const cases = [
  { name: 'auto', cfg: { model: 'sonnet', permission_mode: 'auto', reasoningEffort: 'high', allowed_tools: ['Read'] } },
  { name: 'resume', cfg: { model: 'opus', permission_mode: 'plan' }, resumeSession: 'session-old', memoryDir: join(cwd, 'memory') },
  { name: 'bypass', cfg: { permission_mode: 'bypassPermissions' } },
  { name: 'no-timon', cfg: {}, timonMcp: false },
  // A chat rewind: the session up to that message, forked (docs/specs/rewind.md).
  { name: 'rewind', cfg: { model: 'opus' }, resumeSession: 'session-old', resumeAt: 'message-uuid' },
] as const;
// Captured from the compiled-in dialect before extraction; never refresh to absorb a regression.
test('Claude launch preserves arguments, stdin and the system prompt of the old dialect', async () => {
  const actual: Record<string, unknown> = {};
  for (const c of cases) {
    const spawn = await buildUnderSeal('claude', {
      agentName: 'parity', missionId: `parity-${c.name}`, systemPrompt: 'System prompt witness.', message: 'Hello.',
      resumeSession: null, ...c, cfg: { cwd, ...c.cfg },
      images: [{ media_type: 'image/png', data: 'dGVzdA==' }],
    });
    const args = [...spawn.args];
    // The write guard's hook (TODO #1239) and the permission rules came after the golden capture:
    // checked here, then left out, so the rest of the line is still held to the old dialect.
    const settingsAt = args.indexOf('--settings');
    // Bypass carries no write guard and no deny rule (decision of 06/12/2026): its settings only cut
    // the account connectors, blocked by default.
    if (c.name === 'bypass') {
      assert.deepEqual(JSON.parse(args[settingsAt + 1]!), { disableClaudeAiConnectors: true }, 'bypass blocks no command');
      args.splice(settingsAt, 2);
    } else {
      assert.notEqual(settingsAt, -1, 'the product\'s deny list travels in the settings');
      const settings = JSON.parse(args[settingsAt + 1]!) as {
        hooks?: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
        permissions: { allow?: string[]; deny: string[] };
      };
      // No forms server (no Timon MCP): no write guard.
      if (c.name === 'no-timon') assert.equal(settings.hooks, undefined);
      else {
        assert.match(settings.hooks!.PreToolUse[0]!.matcher, /Edit.*Write.*Bash/);
        assert.match(settings.hooks!.PreToolUse[0]!.hooks[0]!.command, /write-guard-hook\.mjs/);
      }
      assert.ok(settings.permissions.deny.includes('Bash(sudo *)'));
      // `auto`, the mode of a cfg that names none, pre-allows edits in the working directory.
      const autoMode = (c.cfg as { permission_mode?: string }).permission_mode ?? 'auto';
      if (autoMode === 'auto' && process.platform !== 'win32') assert.deepEqual(settings.permissions.allow, [`Edit(/${cwd}/**)`]);
      else assert.equal(settings.permissions.allow, undefined);
      args.splice(settingsAt, 2);
    }
    const promptIndex = args.indexOf('--append-system-prompt-file') + 1;
    // Both tool instructions came after the golden capture: checked, then cut off.
    const appended = readFileSync(args[promptIndex]!, 'utf8');
    const guidance = `\n\n${FILE_EDIT_GUIDANCE}\n\n${BACKGROUND_GUIDANCE}\n`;
    assert.ok(appended.endsWith(guidance), `${c.name}: the prompt file ends with the tool instructions`);
    const systemPrompt = appended.slice(0, -guidance.length);
    args[promptIndex] = '<PROMPT_FILE>';
    const mi = args.indexOf('--mcp-config') + 1;
    const mcp = JSON.parse(args[mi]!) as { mcpServers: Record<string, { env?: Record<string, string> }> };
    // Identity travels in the process env, inherited by MCP children. New facade references may not enter argv.
    for (const s of Object.values(mcp.mcpServers)) {
      if (s.env) for (const k of ['TIMON_API_TOKEN', 'TIMON_MISSION_ID', 'TIMON_AGENT']) delete s.env[k];
    }
    args[mi] = JSON.stringify(mcp);
    // Serialized below, a Windows path arrives escaped once; inside the MCP
    // config, which is JSON inside JSON, twice. What follows the home is read
    // with forward slashes, as the golden file holds it.
    const once = JSON.stringify(TIMON_HOME).slice(1, -1);
    const twice = JSON.stringify(once).slice(1, -1);
    const clean = (s: string) => s.split(twice).join('<HOME>').split(once).join('<HOME>').split(TIMON_HOME).join('<HOME>')
      .replace(/<HOME>((?:(?:\\\\){1,2}[\w.-]+)+)/g, (_m, rest: string) => `<HOME>${rest.replace(/(?:\\\\){1,2}/g, '/')}`)
      .replace(/[^"\s]*[\\/]+bin[\\/]+(timon-mcp|permission-mcp)\.mjs/g, '<$1>');
    actual[c.name] = JSON.parse(clean(JSON.stringify({ args, systemPrompt, stdin: spawn.initialStdin })));
  }
  if (process.env.UPDATE_CLAUDE_GOLDEN === '1') writeFileSync(golden, JSON.stringify(actual, null, 2) + '\n');
  else assert.deepEqual(actual, JSON.parse(readFileSync(golden, 'utf8')));
});
