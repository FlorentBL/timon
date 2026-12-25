/**
 * Staging an idea's files into a mission's attachments folder
 * (`POST /api/project-todo/:id/attachments/stage`): refused to anyone but the
 * mission's own token, bounded to the mission's project, capped, never
 * following a link, idempotent, and removed with the mission's attachments.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { after, test } from 'node:test';
import express from 'express';
import { dbApi } from '../../db.js';
import { registerAttachmentRoutes } from './attachment-routes.js';
import { listTodoAttachments, saveTodoAttachmentBytes, stageTodoAttachments } from '../../attachments.js';
import { chatAttachmentsRoot, purgeChatAttachments } from '../../chat-attachments.js';
import { upsertAgent } from '../../agent.js';
await import('../../../tests/helpers/claude-provider.js');

const OWNER = randomUUID();
const STRANGER = randomUUID();

upsertAgent({ name: 'alpha.coder', system_prompt: 'witness', config: { backend: 'claude', project: 'alpha', skills: [], memory_scope: 'NONE' } });
upsertAgent({ name: 'loose.agent', system_prompt: 'witness', config: { backend: 'claude', skills: [], memory_scope: 'NONE' } });

function mission(agent: string): string {
  const id = randomUUID();
  dbApi.createMission(id, agent, 'witness', undefined, OWNER);
  return id;
}

type Who = { kind: 'api-token' | 'session'; permissions: string[]; missionId?: string };
let who: Who | null = null;

const app = express();
app.use((req, _res, next) => {
  if (who) {
    req.auth = {
      // A signed-in person is the operator here: even they get no staged copy.
      kind: who.kind, isSuperadmin: who.kind === 'session', actorId: OWNER, permissions: who.permissions,
      ...(who.missionId ? { missionId: who.missionId } : {}),
    };
  }
  next();
});
registerAttachmentRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => { server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const RW = ['kanban:read', 'kanban:write'];
const asMission = (missionId: string, permissions: string[] = RW): Who => ({ kind: 'api-token', permissions, missionId });

async function stage(todo: number, as: Who | null, headers: Record<string, string> = {}) {
  who = as;
  const res = await fetch(`${base}/api/project-todo/${todo}/attachments/stage`, { method: 'POST', headers });
  const body = await res.json() as { code?: string; attachments?: Array<{ id: string; name: string; path?: string }> };
  return { status: res.status, body };
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

function idea(project: string | null, owner = OWNER, names: string[] = ['mockup.png']): number {
  const id = dbApi.insertProjectTodo({ text: 'stage witness', project, ownerUserId: owner }).id;
  for (const name of names) saveTodoAttachmentBytes(id, name, name.endsWith('.png') ? PNG : Buffer.from(name));
  return id;
}
const stagedDir = (missionId: string, todo: number) => join(chatAttachmentsRoot(), missionId, `todo-${todo}`);

test('anonymous is refused with 401, a token without a mission with 403, and nothing is written', async () => {
  const todo = idea('alpha');
  const m = mission('alpha.coder');
  assert.equal((await stage(todo, null)).status, 401);
  for (const as of [
    { kind: 'api-token', permissions: RW } as Who,
    { kind: 'session', permissions: RW } as Who,
    asMission(randomUUID()),
  ]) {
    const refused = await stage(todo, as);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'mission_token_required');
  }
  // The header is what the caller says, not what it is.
  const spoofed = await stage(todo, { kind: 'api-token', permissions: RW }, { 'X-TIMON-Mission': m });
  assert.equal(spoofed.body.code, 'mission_token_required');
  assert.ok(!existsSync(stagedDir(m, todo)));
});

test('an idea the account does not see answers 404, one without the Kanban permission 403', async () => {
  const todo = idea('alpha', STRANGER);
  const m = mission('alpha.coder');
  assert.equal((await stage(todo, asMission(m))).status, 404);
  assert.equal((await stage(idea('alpha'), asMission(m, ['missions:read']))).status, 403);
  assert.ok(!existsSync(join(chatAttachmentsRoot(), m)));
});

test('a mission stages its own project\'s ideas only', async () => {
  const m = mission('alpha.coder');
  assert.equal((await stage(idea('alpha'), asMission(m))).status, 200);
  for (const todo of [idea('beta'), idea(null)]) {
    const refused = await stage(todo, asMission(m));
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'todo_other_project');
    assert.ok(!existsSync(stagedDir(m, todo)));
  }
});

test('a mission without a project, or piloting a series, reaches any visible idea if its account reads the Kanban', async () => {
  const loose = mission('loose.agent');
  const beta = idea('beta');
  assert.equal((await stage(beta, asMission(loose, ['kanban:write']))).status, 403);
  assert.equal((await stage(beta, asMission(loose))).status, 200);

  const pilot = mission('alpha.coder');
  assert.equal((await stage(beta, asMission(pilot))).status, 403);
  dbApi.createTask('pilot-job', 'job', 'alpha.coder', { creatorMissionId: pilot });
  assert.equal((await stage(beta, asMission(pilot, ['kanban:write']))).status, 403);
  assert.equal((await stage(beta, asMission(pilot))).status, 200);
});

test('a task mission, or one it delegated or forked, never counts as a series pilot', async () => {
  const beta = idea('beta');
  const conversation = mission('alpha.coder');
  // As the dispatcher launches it (task named in the source), then as it links it on the row.
  const launching = randomUUID();
  dbApi.createMission(launching, 'alpha.coder', 'witness', { channel: 'cron', meta: { task_id: randomUUID() } }, OWNER);
  const linked = mission('alpha.coder');
  dbApi.setMissionLineage(linked, { taskId: randomUUID(), parentMissionId: conversation });
  const delegated = mission('alpha.coder');
  dbApi.setMissionLineage(delegated, { parentMissionId: linked });
  const forked = mission('alpha.coder');
  dbApi.setForkedFrom(forked, linked);

  for (const [n, m] of [launching, linked, delegated, forked].entries()) {
    dbApi.createTask(`from-task-${n}`, 'job', 'alpha.coder', { creatorMissionId: m });
    const refused = await stage(beta, asMission(m));
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'todo_other_project');
    assert.ok(!existsSync(stagedDir(m, beta)));
    assert.equal((await stage(idea('alpha'), asMission(m))).status, 200, 'its own project stays open');
  }

  // A mission the pilot delegated is not a task's: the exception holds down its lineage.
  const child = mission('alpha.coder');
  dbApi.setMissionLineage(child, { parentMissionId: conversation });
  dbApi.createTask('from-child', 'job', 'alpha.coder', { creatorMissionId: child });
  assert.equal((await stage(beta, asMission(child))).status, 200);
});

test('the copy lands in the mission\'s own folder, once, and leaves with the mission\'s attachments', async () => {
  const todo = idea('alpha', OWNER, ['../../evil.png', 'trace.log']);
  const m = mission('alpha.coder');
  const first = await stage(todo, asMission(m));
  assert.equal(first.status, 200);
  const files = first.body.attachments!;
  assert.equal(files.length, 2);
  for (const file of files) {
    assert.ok(file.path!.startsWith(`${stagedDir(m, todo)}${sep}${file.id}${sep}`), file.path);
    assert.equal(file.path!.endsWith(`${sep}${file.name}`), true);
    if (process.platform !== 'win32') assert.equal(statSync(file.path!).mode & 0o777, 0o600);
  }
  assert.deepEqual(readFileSync(files.find((f) => f.name === 'evil.png')!.path!), PNG);
  const stamps = files.map((f) => statSync(f.path!).mtimeMs);
  assert.deepEqual((await stage(todo, asMission(m))).body.attachments, files);
  assert.deepEqual(files.map((f) => statSync(f.path!).mtimeMs), stamps);
  assert.ok(dbApi.listAuditLog(20).some((row) => row.action === 'todo.attachment_stage'));

  purgeChatAttachments(() => ({ live: false, endedAt: 0 }), 0);
  assert.ok(!existsSync(stagedDir(m, todo)));
  assert.equal(listTodoAttachments(todo).length, 2, 'the idea keeps its files');
});

test('past 100 MB for one mission, 413 and nothing of that idea is copied', async () => {
  const heavy = () => {
    const todo = idea('alpha', OWNER, ['big.log']);
    truncateSync(listTodoAttachments(todo)[0]!.path, 60 * 1024 * 1024);
    return todo;
  };
  const [one, two] = [heavy(), heavy()];
  const m = mission('alpha.coder');
  assert.equal((await stage(one, asMission(m))).status, 200);
  const over = await stage(two, asMission(m));
  assert.equal(over.status, 413);
  assert.equal(over.body.code, 'attachment_quota');
  assert.ok(!existsSync(stagedDir(m, two)));
  assert.equal((await stage(one, asMission(m))).status, 200, 'what is already staged costs nothing more');
  rmSync(join(chatAttachmentsRoot(), m), { recursive: true, force: true });
});

test('a link in the idea\'s folder is not followed', { skip: process.platform === 'win32' && 'file links need a privilege' }, () => {
  const todo = idea('alpha');
  const [file] = listTodoAttachments(todo);
  const secret = join(mkdtempSync(join(tmpdir(), 'stage-secret-')), 'secret.png');
  writeFileSync(secret, 'secret');
  rmSync(file!.path);
  symlinkSync(secret, file!.path);
  const m = mission('alpha.coder');
  assert.deepEqual(stageTodoAttachments(todo, m), []);
  assert.ok(!existsSync(stagedDir(m, todo)) || readdirSync(stagedDir(m, todo)).length === 0);
});
