/**
 * The product's command policy exists once, as data. grok derives its rules from
 * it; copilot still writes the same decisions in its own rule syntax, and this
 * holds it to the neutral list, so a provider written as a plugin that reads it
 * enforces what they enforce.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { COMMAND_POLICY, agentForbiddenCommand, agentForbiddenKind } = await import('./command-policy.js');

const grok = readFileSync(new URL('../../official-providers/provider-grok/lib/grok.js', import.meta.url), 'utf8');
const copilot = readFileSync(new URL('../../official-providers/provider-copilot/lib/copilot.js', import.meta.url), 'utf8');

/** The quoted entries of `const <name>: readonly string[] = [ … ]`, comments and spreads aside. */
function listOf(source: string, name: string): string[] {
  const start = source.indexOf(`const ${name}`);
  assert.ok(start >= 0, `${name} not found`);
  const body = source.slice(source.indexOf('[', start), source.indexOf('];', start));
  return [...body.matchAll(/^\s*'([^']+)',/gm)].map((m) => m[1]!);
}

test('grok reads its deny rules from the neutral policy, with no copy of its own', () => {
  assert.match(grok, /grokDenyRules\(opts\.cfg\.permission_mode, commandPolicy\)/);
  assert.equal(grok.includes('GROK_DENY_RULES'), false, 'a hard-coded list drifts from the policy');
});

test('every plain deny rule of copilot is a decision of the neutral policy', () => {
  const rules = listOf(copilot, 'COPILOT_DENY_RULES');
  assert.ok(rules.length >= 8);
  for (const rule of rules) {
    const command = /^shell\((.+)\)$/.exec(rule)![1]!;
    const stem = command.replace(/:\*$/, '');
    const covered = COMMAND_POLICY.denyPrograms.includes(stem)
      || COMMAND_POLICY.denyCommands.some((c) => c.replace(/\*$/, '') === command)
      || COMMAND_POLICY.denyCommands.some((c) => c.replace(/\*$/, '') === stem);
    assert.ok(covered, `${rule} is in copilot but not in the neutral policy`);
  }
  // The `timon …` rules are generated from the neutral list itself.
  assert.deepEqual(COMMAND_POLICY.denyTimonCommands, ['service', 'update', 'daemon', 'app restart']);
});

test('copilot reads its Timon CLI commands from the neutral policy', () => {
  assert.match(copilot, /const TIMON_CLI_COMMANDS = policy\.timonCliCommands;/);
  assert.ok(COMMAND_POLICY.timonCliCommands.includes('task done'));
  assert.equal(COMMAND_POLICY.timonCliCommands.includes('service install'), false, 'the host operations stay out');
});

test('the policy is frozen', () => {
  assert.ok(Object.isFrozen(COMMAND_POLICY) && Object.isFrozen(COMMAND_POLICY.denyCommands));
});

test('the matcher finds the restart of the daemon alone, chained, piped and with odd spacing', () => {
  const restart = 'systemctl --user restart timon-orchestrator*';
  assert.equal(agentForbiddenCommand('systemctl --user restart timon-orchestrator'), restart);
  assert.equal(agentForbiddenCommand('systemctl --user restart timon-orchestrator.service'), restart);
  assert.equal(agentForbiddenCommand('  systemctl   --user\trestart  timon-orchestrator '), restart);
  assert.equal(
    agentForbiddenCommand('cd ~/webdev/projects/timon/orchestrator && npm run build && systemctl --user restart timon-orchestrator'),
    restart, 'a rebuild on one line is caught by its last step',
  );
  assert.equal(agentForbiddenCommand('npm run build; systemctl --user stop timon-orchestrator'), 'systemctl --user stop timon-orchestrator*');
  assert.equal(agentForbiddenCommand('echo go | systemctl --user restart timon-orchestrator'), restart);
  assert.equal(agentForbiddenCommand('true || (systemctl --user restart timon-orchestrator)'), restart);
});

test('the matcher reads programs and Timon commands as the providers do', () => {
  assert.equal(agentForbiddenCommand('sudo apt upgrade'), 'sudo');
  assert.equal(agentForbiddenCommand('/usr/bin/sudo reboot'), 'sudo');
  assert.equal(agentForbiddenCommand('FOO=1 env sudo ls'), 'sudo', 'a prefix does not hide the program');
  assert.equal(agentForbiddenCommand('timon service restart'), 'timon service');
  assert.equal(agentForbiddenCommand('timon update'), 'timon update');
  assert.equal(agentForbiddenCommand('timon app restart'), 'timon app restart');
  assert.equal(agentForbiddenCommand('rm -rf /'), 'rm -rf /');
});

test('the matcher lets through what the policy does not name', () => {
  for (const command of [
    'npm run build',
    'systemctl --user status timon-orchestrator',
    'systemctl restart nginx',
    'journalctl --user -u timon-orchestrator -n 50',
    'timon task list',
    'timon app status',
    'timon services',
    'make install',
    'rm -rf ./dist',
    'echo sudo',
  ]) assert.equal(agentForbiddenCommand(command), null, command);
});

test('a broken rule says whether it touches Timon or the machine', () => {
  assert.equal(agentForbiddenKind('systemctl --user restart timon-orchestrator*'), 'timon');
  assert.equal(agentForbiddenKind('timon service'), 'timon');
  assert.equal(agentForbiddenKind('sudo'), 'machine');
  assert.equal(agentForbiddenKind('rm -rf /'), 'machine');
});
