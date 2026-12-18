/**
 * The three agent migrations that run at every boot (directives, injected MCP
 * stubs, config skills) walk the names `listAgents` just read from the agents
 * folder. They must reach the same results, and read that folder once per
 * migration rather than once more for every agent.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

const { AGENTS_DIR, agentConfig, agentDir } = await import('./paths.js');
await import('../tests/helpers/claude-provider.js');

const { loadConfig, upsertAgent } = await import('./agent.js');
const { upsertSkill } = await import('./skills.js');
const { listSkillAttachments } = await import('./skill-attachments.js');
const { migrateDirectivesToDocs } = await import('./agent-directives-migration.js');
const { migrateInjectedMcpStubs } = await import('./injected-mcp-migration.js');
const { migrateConfigSkills } = await import('./agent-skills-migration.js');

upsertSkill('boot-mig-a', '---\nname: boot-mig-a\ndescription: A.\n---\n\n# A\n');

/** An agent as an older Timon wrote it: the legacy fields straight in config.json. */
function legacyAgent(name: string, config: Record<string, unknown>): void {
  upsertAgent({ name, system_prompt: '# x\n', config: { role: 'coder' } });
  fs.writeFileSync(agentConfig(name), JSON.stringify({ ...loadConfig(name), ...config }, null, 2));
}

const PLAIN = 20;
for (let i = 0; i < PLAIN; i += 1) upsertAgent({ name: `boot-plain-${i}`, system_prompt: '# p\n', config: { role: 'coder' } });
// A folder name with capitals and one with an accented letter (NFC, as listed):
// read under the exact name the folder carries, on every file system.
const ACCENTED = 'boot-été'; // french-ok: accented folder name under test
legacyAgent('Boot-Upper', { directives: 'upper directives' });
legacyAgent(ACCENTED, { skills: ['boot-mig-a'] });
legacyAgent('boot-stub', { excluded_mcp_servers: ['ext-timon', 'ext-acme'] });

/** Runs `fn` and counts the reads of the agents folder it made. */
function folderReads<T>(fn: () => T): { result: T; reads: number } {
  let reads = 0;
  const real = fs.readdirSync;
  const spy = ((...args: Parameters<typeof fs.readdirSync>) => {
    if (typeof args[0] === 'string' && args[0] === AGENTS_DIR) reads += 1;
    return real(...args);
  }) as typeof fs.readdirSync;
  fs.readdirSync = spy;
  syncBuiltinESMExports();
  try {
    return { result: fn(), reads };
  } finally {
    fs.readdirSync = real;
    syncBuiltinESMExports();
  }
}

test('the boot migrations move the legacy fields of the listed agents, exact folder names included', () => {
  const directives = migrateDirectivesToDocs();
  const stubs = migrateInjectedMcpStubs();
  const skills = migrateConfigSkills();

  assert.equal(directives, 1);
  assert.equal(fs.readFileSync(join(agentDir('Boot-Upper'), 'directives.md'), 'utf8'), '# Directives\n\nupper directives\n');
  assert.equal(loadConfig('Boot-Upper').directives, undefined);

  assert.deepEqual(stubs, { stubs: 0, agents: 1 });
  assert.deepEqual(loadConfig('boot-stub').excluded_mcp_servers, ['ext-acme']);

  assert.deepEqual(skills, { agents: 1, attached: 1, missing: 0, rejected: 0 });
  assert.deepEqual(listSkillAttachments({ scope: 'agent', target: ACCENTED }).map((a) => a.skill), ['boot-mig-a']);
  assert.equal(loadConfig(ACCENTED).skills, undefined);
});

test('a second pass finds nothing to do and reads the agents folder once per migration', () => {
  const before = fs.readdirSync(AGENTS_DIR).sort().map((n) => [n, fs.readFileSync(agentConfig(n), 'utf8')]);

  const directives = folderReads(() => migrateDirectivesToDocs());
  const stubs = folderReads(() => migrateInjectedMcpStubs());
  const skills = folderReads(() => migrateConfigSkills());

  assert.equal(directives.result, 0);
  assert.deepEqual(stubs.result, { stubs: 0, agents: 0 });
  assert.deepEqual(skills.result, { agents: 0, attached: 0, missing: 0, rejected: 0 });
  assert.deepEqual(fs.readdirSync(AGENTS_DIR).sort().map((n) => [n, fs.readFileSync(agentConfig(n), 'utf8')]), before);

  // The listing itself, nothing per agent: with 23 agents, 24 reads each before.
  assert.equal(directives.reads, 1);
  assert.equal(stubs.reads, 1);
  assert.equal(skills.reads, 1);
});

test('a broken configuration in the middle of the list stops the same migrations as before', () => {
  upsertAgent({ name: 'boot-broken', system_prompt: '# b\n', config: { role: 'coder' } });
  fs.writeFileSync(agentConfig('boot-broken'), '{ not json');
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    // The listing parses every configuration: the walk never starts.
    assert.throws(() => migrateDirectivesToDocs(), SyntaxError);
    assert.throws(() => migrateConfigSkills(), SyntaxError);
    assert.deepEqual(migrateInjectedMcpStubs(), { stubs: 0, agents: 0 });
  } finally {
    console.warn = warn;
    fs.rmSync(agentDir('boot-broken'), { recursive: true, force: true });
  }
});
