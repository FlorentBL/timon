/**
 * A doc task never goes to another project's librarian (TODO #1383): a lone
 * librarian used to document every project's tasks. The project's own
 * librarian, else a librarian with no project, else nobody.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { dbApi, type TaskRow } from './db.js';
import { agentDir } from './paths.js';
import { maybeCreateDocTask } from './doc-task.js';
await import('../tests/helpers/claude-provider.js');

function agent(name: string, config: Record<string, unknown>): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify(config));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'Test agent.');
}

agent('alpha.worker', { cwd: process.env.TIMON_HOME, project: 'alpha', role: 'ops' });

async function docOf(project: string): Promise<TaskRow | undefined> {
  const id = randomUUID();
  dbApi.createTask(id, 'chore task', 'alpha.worker', { type: 'chore', project });
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'alpha.worker', 'exec', { channel: 'dispatcher' });
  dbApi.assignTaskMission(id, missionId);
  dbApi.updateTaskStatus(id, 'DONE', { doneComment: 'done' });
  await maybeCreateDocTask(dbApi.getTask(id)!);
  return dbApi.listTasks().find((t) => t.type === 'doc' && t.deps.includes(id));
}

test('the lone librarian of another project documents nothing here', async () => {
  agent('beta.librarian', { cwd: process.env.TIMON_HOME, project: 'beta', role: 'librarian' });
  assert.equal(await docOf('alpha'), undefined);
  assert.equal((await docOf('beta'))?.agent_name, 'beta.librarian');
});

test('the legacy librarian stamped with another project documents nothing here', async () => {
  agent('TIMON.librarian', { cwd: process.env.TIMON_HOME, project: 'beta' });
  assert.equal(await docOf('alpha'), undefined);
});

test('a librarian with no project documents every project', async () => {
  agent('vault.librarian', { cwd: process.env.TIMON_HOME, role: 'librarian' });
  assert.equal((await docOf('alpha'))?.agent_name, 'vault.librarian');
});

test('the project\'s own librarian wins over the one with no project', async () => {
  agent('alpha.librarian', { cwd: process.env.TIMON_HOME, project: 'alpha', role: 'librarian' });
  assert.equal((await docOf('alpha'))?.agent_name, 'alpha.librarian');
});
