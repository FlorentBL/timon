import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { dbApi } from '../../db.js';
import { agentConfig, agentDir } from '../../paths.js';
import { chatAttachmentsRoot } from '../../chat-attachments.js';
import { issueMissionApiToken } from '../../users/api-tokens.js';
import { hashSessionToken, SESSION_COOKIE } from '../../users/session.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { registerComputerRoutes } from './routes.js';
import { ACTION_THUMBS_KEPT, appOfResult, saveThumbnail, withoutThumbData } from './thumbs.js';
import { NativeComputerError } from '../../native-computer-provider.js';
import { apiError } from '../../api-error.js';

const alice = createTestAccount(dbApi, { email: 'computer-thumbs@example.test', name: 'Alice', passwordHash: 'unused' });
const cookie = randomUUID();
dbApi.createSession({ tokenHash: hashSessionToken(cookie), userId: alice.id, expiresAt: Date.now() + 60_000 });
mkdirSync(agentDir('thumbs-agent'), { recursive: true });
writeFileSync(agentConfig('thumbs-agent'), JSON.stringify({ computer_use: true }));
const missionId = randomUUID();
dbApi.createMission(missionId, 'thumbs-agent', 'test', undefined, alice.id);
const token = issueMissionApiToken(missionId);

const PICTURE = Buffer.from('not-really-a-jpeg-but-bytes');
let next: 'shot' | 'excluded' | 'text' | 'small' | 'batch-click' | 'action' = 'shot';
const SMALL = Buffer.from('reduced-copy');
const app = express();
app.use(createDaemonAuthMiddleware({ required: true, token: 'thumbs-daemon' }));
app.use(express.json());
registerComputerRoutes(app, {
  call: async () => {
    if (next === 'excluded') throw new NativeComputerError(apiError('computer_app_excluded', 'excluded'), 403);
    if (next === 'text') return { ok: true };
    if (next === 'action') return { ok: true, thumbData: SMALL.toString('base64') };
    if (next === 'small') return { data: PICTURE.toString('base64'), thumbData: SMALL.toString('base64'), mimeType: 'image/png', width: 1024, height: 640 };
    if (next === 'batch-click') return { clicked: true, data: PICTURE.toString('base64'), mimeType: 'image/jpeg', width: 640, height: 400 };
    return { data: PICTURE.toString('base64'), mimeType: 'image/jpeg', width: 640, height: 400, window: { id: '7', title: 'Untitled', app: 'Calculator' } };
  },
});
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
test.after(() => server.close());
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/computer`;
const agentHeaders = { 'content-type': 'application/json', authorization: `Bearer ${token}` };
const person = { cookie: `${SESSION_COOKIE}=${cookie}` };

async function shoot() {
  const res = await fetch(`${base}/screenshot`, { method: 'POST', headers: agentHeaders, body: '{}' });
  return { status: res.status, json: await res.json() as any };
}
async function entries() {
  const res = await fetch(`${base}/journal?mission=${missionId}`, { headers: person });
  return { status: res.status, json: await res.json() as any };
}

test('a screenshot is kept as a thumbnail, named in the answer and in the journal, and the person can read it', async () => {
  next = 'shot';
  const { json } = await shoot();
  assert.match(json.result.thumb, /^[0-9a-f-]{36}\.jpg$/);
  const last = (await entries()).json.entries.at(-1);
  assert.equal(last.command, 'screenshot');
  assert.equal(last.thumb, json.result.thumb);
  assert.equal(last.args.app, 'Calculator');
  const img = await fetch(`${base}/thumb/${missionId}/${json.result.thumb}`, { headers: person });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), PICTURE);
  assert.ok(existsSync(join(chatAttachmentsRoot(), missionId, 'computer', json.result.thumb)), 'stored under the conversation folder');
});

test('a refused screenshot (excluded application) leaves no capture', async () => {
  next = 'excluded';
  const before = (await entries()).json.entries.length;
  const { status } = await shoot();
  assert.equal(status, 403);
  const all = (await entries()).json.entries;
  assert.equal(all.length, before + 1);
  assert.equal(all.at(-1).result, 'computer_app_excluded');
  assert.equal(all.at(-1).thumb, null);
});

test('the reduced copy is what is kept, and the agent never reads it', async () => {
  next = 'small';
  const { json } = await shoot();
  assert.equal('thumbData' in json.result, false);
  assert.equal(json.result.data, PICTURE.toString('base64'));
  assert.match(json.result.thumb, /\.jpg$/);
  const img = await fetch(`${base}/thumb/${missionId}/${json.result.thumb}`, { headers: person });
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), SMALL);
  assert.deepEqual(withoutThumbData({ a: 1, thumbData: 'x' }), { a: 1 });
});

test('a capture returned by any command is kept, with the call number the MCP sent', async () => {
  next = 'batch-click';
  // A move, not a click: a click with no action rule is refused by default.
  const res = await fetch(`${base}/move`, { method: 'POST', headers: { ...agentHeaders, 'x-timon-computer-call': 'ab12cd.7' }, body: JSON.stringify({ x: 1, y: 2 }) });
  const json = await res.json() as any;
  assert.match(json.result.thumb, /^[0-9a-f-]{36}\.jpg$/);
  const last = (await entries()).json.entries.at(-1);
  assert.equal(last.command, 'move');
  assert.equal(last.thumb, json.result.thumb);
  assert.equal(last.call_key, 'ab12cd.7');
  await fetch(`${base}/move`, { method: 'POST', headers: { ...agentHeaders, 'x-timon-computer-call': '../../x' }, body: JSON.stringify({ x: 1, y: 2 }) });
  assert.equal((await entries()).json.entries.at(-1).call_key, null);
});

test('the live thumbnail of an action is kept for the card, not named to the agent, and only the newest ones stay on disk', async () => {
  next = 'action';
  const names: string[] = [];
  for (let i = 0; i < ACTION_THUMBS_KEPT + 3; i += 1) {
    const res = await fetch(`${base}/type`, { method: 'POST', headers: agentHeaders, body: JSON.stringify({ text: 'x' }) });
    const json = await res.json() as any;
    assert.deepEqual(json.result, { ok: true }, 'the agent reads neither the picture nor its name');
    names.push((await entries()).json.entries.at(-1).thumb);
  }
  assert.ok(names.every((n) => /^[0-9a-f-]{36}\.jpg$/.test(n)), 'each journal line carries its thumbnail');
  const dir = join(chatAttachmentsRoot(), missionId, 'computer');
  assert.equal(existsSync(join(dir, names[0]!)), false, 'the oldest action thumbnails are dropped');
  assert.equal(existsSync(join(dir, names.at(-1)!)), true);
  const img = await fetch(`${base}/thumb/${missionId}/${names.at(-1)}`, { headers: person });
  assert.equal(img.status, 200);
});

test('a command that is not a screenshot keeps no capture, and typed text stays out of the journal', async () => {
  next = 'text';
  const secret = 'card-secret-text';
  await fetch(`${base}/type`, { method: 'POST', headers: agentHeaders, body: JSON.stringify({ text: secret }) });
  const res = await entries();
  assert.equal(JSON.stringify(res.json).includes(secret), false);
  const last = res.json.entries.at(-1);
  assert.deepEqual(last.args, { length: secret.length });
  assert.equal(last.thumb, null);
});

test('the thumbnail and the conversation journal are for people who see that conversation, never agents or anonymous callers', async () => {
  next = 'shot';
  const { json } = await shoot();
  const url = `${base}/thumb/${missionId}/${json.result.thumb}`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status, 403);
  assert.equal((await fetch(`${base}/journal?mission=${missionId}`, { headers: { authorization: `Bearer ${token}` } })).status, 403);
  assert.equal((await fetch(`${base}/journal?mission=${missionId}`)).status, 401);
  assert.equal((await fetch(`${base}/thumb/${missionId}/..%2F..%2Fsecret.jpg`, { headers: person })).status, 404);
  assert.equal((await fetch(`${base}/thumb/${randomUUID()}/${json.result.thumb}`, { headers: person })).status, 404);
});

test('saveThumbnail refuses what is not a plain picture or is too big', () => {
  assert.equal(saveThumbnail(missionId, { data: 'AAAA', mimeType: 'image/svg+xml' }), null);
  assert.equal(saveThumbnail(missionId, { text: 'x' }), null);
  assert.equal(saveThumbnail(missionId, { data: Buffer.alloc(700_000).toString('base64'), mimeType: 'image/jpeg' }), null);
});

test('appOfResult reads the application from a window, an open_app answer or nothing', () => {
  assert.equal(appOfResult('screenshot', { window: { app: 'Notes' } }), 'Notes');
  assert.equal(appOfResult('open_app', { name: 'Calculator', pid: 1 }), 'Calculator');
  assert.equal(appOfResult('click', { ok: true }), null);
});
