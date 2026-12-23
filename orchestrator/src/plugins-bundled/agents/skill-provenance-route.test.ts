/**
 * `GET /api/skills` says which Timon plugin created a skill. Refused to an
 * anonymous caller; an import never carries the mark over. Isolated
 * TIMON_HOME, witness on 127.0.0.1:0.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const SANDBOX = mkdtempSync(join(tmpdir(), 'timon-skill-provenance-'));
process.env.TIMON_HOME = join(SANDBOX, 'home');
mkdirSync(process.env.TIMON_HOME, { recursive: true });
process.env.CLAUDE_CONFIG_DIR = join(SANDBOX, 'claude');
await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/claude-provider.js');

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const TOKEN = 'witness-daemon-token';
writeFileSync(join(process.env.TIMON_HOME, 'daemon-token'), TOKEN, { encoding: 'utf8', mode: 0o600 });

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerAgents } = await import('./routes.js');
const { SKILLS_DIR } = await import('../../paths.js');
const { upsertSkill, SKILL_CREATOR_MARK } = await import('../../skills.js');
const { findImportableSkill, planSkillImport } = await import('../../skill-registry.js');

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerAgents(app);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
test.after(() => { server.close(); });

async function list(bearer?: string): Promise<{ status: number; text: string }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/skills`, bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {});
  return { status: res.status, text: await res.text() };
}

upsertSkill('from-plugin', '---\nname: from-plugin\ndescription: Brought.\n---\n\nBody.\n');
writeFileSync(join(SKILLS_DIR, 'from-plugin', SKILL_CREATOR_MARK), 'plugin:acme-mail');
upsertSkill('from-person', '---\nname: from-person\ndescription: Written.\n---\n\nBody.\n');
upsertSkill('odd-mark', '---\nname: odd-mark\ndescription: Odd.\n---\n\nBody.\n');
writeFileSync(join(SKILLS_DIR, 'odd-mark', SKILL_CREATOR_MARK), 'someone.else');

test('an anonymous caller is refused, and learns no provenance', async () => {
  const r = await list();
  assert.equal(r.status, 401);
  assert.ok(!r.text.includes('acme-mail'));
});

test('the list names the plugin that created a skill, and only that', async () => {
  const r = await list(TOKEN);
  assert.equal(r.status, 200);
  const skills = (JSON.parse(r.text) as { skills: { id: string; provided_by?: string }[] }).skills;
  const providedBy = Object.fromEntries(skills.map((s) => [s.id, s.provided_by ?? null]));
  assert.equal(providedBy['from-plugin'], 'acme-mail');
  assert.equal(providedBy['from-person'], null);
  assert.equal(providedBy['odd-mark'], null, 'an origin that is not a plugin names none');
});

test('an imported folder does not keep a creator mark of its own', () => {
  const source = join(process.env.CLAUDE_CONFIG_DIR!, 'skills', 'copied');
  mkdirSync(source, { recursive: true });
  writeFileSync(join(source, 'SKILL.md'), '---\nname: copied\ndescription: Copied.\n---\n\nBody.\n');
  writeFileSync(join(source, SKILL_CREATOR_MARK), 'plugin:acme-mail');
  const plan = planSkillImport(findImportableSkill('copied', 'claude-user')!);
  assert.deepEqual(plan.files, []);
  assert.deepEqual(plan.skipped, [SKILL_CREATOR_MARK]);
});
