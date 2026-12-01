import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorLabel, failureReasons, listAgents, groupAgents, listConversations, getHistory, sendMessage, setPanelWindow, createTask, getTask, listProjects, streamMission, pair, ping, ApiError } from '../src/api.js';

const conn = { baseUrl: 'http://127.0.0.1:3000', token: 't'.repeat(20) };
const withFetch = async (impl, fn) => {
  const real = globalThis.fetch;
  globalThis.fetch = impl;
  try { return await fn(); } finally { globalThis.fetch = real; }
};
const json = (status, body) => async () => new Response(JSON.stringify(body), { status });
const sse = (...frames) => async () => new Response(frames.map((f) => `event: ${f.kind}\ndata: ${JSON.stringify(f)}\n\n`).join(''), { status: 200 });

test('sends the bearer token to the extension route', async () => {
  const seen = [];
  await withFetch(async (url, init) => { seen.push({ url, init }); return new Response(url.endsWith('/projects') ? '{"projects":[]}' : '{"agents":[]}'); }, () => listAgents(conn));
  assert.deepEqual(seen.map((s) => s.url).sort(), ['http://127.0.0.1:3000/api/chrome-extension/agents', 'http://127.0.0.1:3000/api/chrome-extension/projects']);
  for (const s of seen) assert.equal(s.init.headers.authorization, `Bearer ${conn.token}`);
});

test('agents are grouped under their project, from the two real routes', () => {
  const groups = groupAgents(
    [{ slug: 'p1', name: 'Project one', color: '#fff' }, { slug: 'p2', name: 'Empty', color: '#000' }],
    [{ name: 'ada', project: 'p1', role: 'coder', emoji: '🤖', color: null, icon_url: '/api/uploads/a.png', look: { shape: 'hex', color: '#3fa9ff', eyes: 'happy', acc: 'quill' }, avatar: 'mascot' }, { name: 'solo', project: null }, { name: 'lost', project: 'unlisted' }],
  );
  assert.deepEqual(groups, [
    { id: 'p1', name: 'Project one', workspace: null, agents: [{ name: 'ada', emoji: '🤖', color: null, iconUrl: '/api/uploads/a.png', role: 'coder', look: { shape: 'hex', color: '#3fa9ff', eyes: 'happy', acc: 'quill' }, avatar: 'mascot' }] },
    { id: '', name: '', workspace: null, agents: [{ name: 'solo', emoji: null, color: null, iconUrl: null, role: null, look: null, avatar: null }, { name: 'lost', emoji: null, color: null, iconUrl: null, role: null, look: null, avatar: null }] },
  ]);
});

test('401 maps to unauthorized; a coded 403 is a refusal of the action, not of the token', async () => {
  await withFetch(json(401, {}), async () => {
    await assert.rejects(listConversations(conn, 'a'), (e) => e instanceof ApiError && e.kind === 'unauthorized');
    assert.equal(await ping(conn), 'unauthorized');
  });
  await withFetch(json(403, { error: 'spawn_not_allowed' }), async () => {
    await assert.rejects(sendMessage(conn, { agent: 'a', text: 'x' }), (e) => e.kind === 'http' && e.code === 'spawn_not_allowed');
  });
  await withFetch(json(403, { error: 'forbidden' }), async () => {
    await assert.rejects(sendMessage(conn, { agent: 'a', text: 'x' }), (e) => e.kind === 'http');
  });
  await withFetch(json(403, {}), async () => {
    await assert.rejects(ping(conn).then((r) => { throw Object.assign(new Error(r), { r }); }), (e) => e.r === 'unauthorized');
  });
});

test('network error maps to unreachable', async () => {
  await withFetch(async () => { throw new TypeError('fetch failed'); }, async () => {
    await assert.rejects(listConversations(conn, 'a'), (e) => e.kind === 'unreachable');
    assert.equal(await ping(conn), 'unreachable');
  });
});

test('pair sends the code and reads the token', async () => {
  let body;
  const token = await withFetch(async (url, init) => { body = JSON.parse(init.body); return new Response('{"token":"tcx_abc","id":"1"}', { status: 201 }); }, () => pair(conn.baseUrl, 'AAAAA-BBBBB'));
  assert.equal(token, 'tcx_abc');
  assert.deepEqual(body, { code: 'AAAAA-BBBBB', name: 'Chrome' });
});

test('pair tells the daemon a Chrome on another computer pairs through its HTTPS address, and says nothing for the loopback', async () => {
  let body;
  const remote = 'https://server.tail1234.ts.net';
  await withFetch(async (url, init) => { body = JSON.parse(init.body); assert.equal(url, `${remote}/api/chrome-extension/pair`); return new Response('{"token":"tcx_abc","id":"1"}', { status: 201 }); }, () => pair(remote, 'AAAAA-BBBBB'));
  assert.deepEqual(body, { code: 'AAAAA-BBBBB', name: 'Chrome', remote_origin: remote });
});

test('conversations: the query carries the agent and the list is read as documented', async () => {
  let url;
  const out = await withFetch(async (u) => { url = u; return new Response('{"conversations":[{"id":"m1","agent":"ada","title":null,"preview":"hi"}]}'); }, () => listConversations(conn, 'ada lovelace'));
  assert.match(url, /conversations\?agent=ada%20lovelace$/);
  assert.equal(out[0].id, 'm1');
});

test('messages: the body is the documented one and the answer is mission_id', async () => {
  let body;
  const sent = await withFetch(async (u, init) => { body = JSON.parse(init.body); return new Response('{"mission_id":"m9","spawned":false,"page_attached":true,"page_truncated":true}'); },
    () => sendMessage(conn, { agent: 'ada', text: 'hello', conversation: 'm9', pageContext: { url: 'https://e.com', title: 'T', text: 'x', truncated: false } }));
  assert.deepEqual(body, { agent: 'ada', message: 'hello', mission_id: 'm9', page_context: { url: 'https://e.com', title: 'T', text: 'x', truncated: false } });
  assert.deepEqual(sent, { mission: 'm9', pageTruncated: true });
  await withFetch(async (u, init) => { body = JSON.parse(init.body); return new Response('{"mission_id":"new"}', { status: 201 }); }, async () => {
    await sendMessage(conn, { agent: 'ada', text: 'hi' });
    assert.deepEqual(body, { agent: 'ada', message: 'hi' });
  });
});

test('a conversation deleted on the daemon is "gone", so the panel can start a new one', async () => {
  await withFetch(json(404, { error: 'mission_not_found' }), async () => {
    await assert.rejects(sendMessage(conn, { agent: 'a', text: 'x', conversation: 'm' }), (e) => e.kind === 'gone');
    await assert.rejects(getHistory(conn, 'm'), (e) => e.kind === 'gone');
  });
});

test('history is read from the history route', async () => {
  let url;
  const out = await withFetch(async (u) => { url = u; return new Response('{"messages":[{"role":"user","text":"q"},{"role":"assistant","text":"a"}]}'); }, () => getHistory(conn, 'm1'));
  assert.match(url, /\/api\/chrome-extension\/history\?mission=m1$/);
  assert.deepEqual(out.map((m) => m.role), ['user', 'assistant']);
});

test('stream: fragments of a live turn are drawn, a replayed old turn is ignored, the turn end resolves', async () => {
  const sentAt = 1000;
  const frames = [
    { kind: 'event', type: 'assistant', timestamp: 10, payload: { message: { content: [{ type: 'text', text: 'OLD ANSWER' }] } } },
    { kind: 'event', type: 'result', timestamp: 11, payload: { subtype: 'success' } },
    { kind: 'event_delta', type: 'assistant_delta', payload: { text: 'Hel', mode: 'append' } },
    { kind: 'event_delta', type: 'assistant_delta', payload: { text: 'lo' } },
    { kind: 'event', type: 'assistant', timestamp: 1500, payload: { message: { content: [{ type: 'tool_use', id: 'x' }, { type: 'text', text: 'Hello' }] } } },
    { kind: 'event', type: 'result', timestamp: 1600, payload: { subtype: 'success' } },
    { kind: 'event_delta', type: 'assistant_delta', payload: { text: 'AFTER END' } },
  ];
  const deltas = [];
  const texts = [];
  await withFetch(sse(...frames), () => streamMission(conn, 'm1', { since: sentAt, onDelta: (t, m) => deltas.push([t, m]), onText: (t) => texts.push(t) }));
  assert.deepEqual(deltas, [['Hel', 'append'], ['lo', 'append']]);
  assert.deepEqual(texts, ['Hello']);
});

test('stream: a failed turn rejects, a completed one resolves', async () => {
  await withFetch(sse({ kind: 'turn_complete', outcome: 'failed' }), () => assert.rejects(streamMission(conn, 'm', { since: 0 }), (e) => e instanceof ApiError));
  await withFetch(sse({ kind: 'turn_complete', outcome: 'completed' }), () => streamMission(conn, 'm', { since: 0 }));
  await withFetch(sse({ kind: 'mission_complete', status: 'completed' }), () => streamMission(conn, 'm', { since: 0 }));
  await withFetch(sse({ kind: 'event', type: 'result', timestamp: 5, payload: { subtype: 'error_during_execution', is_error: true } }), () => assert.rejects(streamMission(conn, 'm', { since: 0 })));
});

test('ping probes /me and is ok on success', async () => {
  let url;
  await withFetch(async (u) => { url = u; return new Response('{}'); }, async () => assert.equal(await ping(conn), 'ok'));
  assert.match(url, /\/api\/chrome-extension\/me$/);
});

test('streamMission hands lend commands to onCommand and keeps them out of the thread', async () => {
  const commands = [];
  const texts = [];
  const frames = [
    { event: 'client-browser-command', data: JSON.stringify({ id: 'c1', tab: 4, action: 'snapshot', args: {}, deadline: 9 }) },
    { event: 'turn_complete', data: JSON.stringify({ kind: 'turn_complete', outcome: 'completed' }) },
  ].map((f) => `event: ${f.event}\ndata: ${f.data}\n\n`).join('');
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(frames, { status: 200 });
  try {
    await streamMission({ baseUrl: 'http://127.0.0.1:1', token: 't' }, 'm', { since: 0, onText: (t) => texts.push(t), onCommand: (c) => commands.push(c) });
  } finally { globalThis.fetch = original; }
  assert.equal(commands[0].action, 'snapshot');
  assert.deepEqual(texts, []);
});

test('streamMission reports what the agent is doing: a lend command is acting in the tab', async () => {
  const phases = [];
  const frames = [
    { event: 'message', data: JSON.stringify({ kind: 'event', type: 'assistant', timestamp: 9, payload: { message: { content: [{ type: 'tool_use', name: 'Bash' }] } } }) },
    { event: 'client-browser-command', data: JSON.stringify({ id: 'c1', tab: 4, action: 'click', args: {}, deadline: 9 }) },
    { event: 'message', data: JSON.stringify({ kind: 'event_delta', type: 'assistant_delta', payload: { text: 'ok' } }) },
    { event: 'turn_complete', data: JSON.stringify({ kind: 'turn_complete', outcome: 'completed' }) },
  ].map((f) => `event: ${f.event}\ndata: ${f.data}\n\n`).join('');
  await withFetch(async () => new Response(frames, { status: 200 }), () => streamMission(conn, 'm', { since: 0, onPhase: (p) => phases.push(p) }));
  assert.deepEqual(phases, ['working', 'acting', 'writing']);
});

test('a failed send carries the daemon reason, truncated, and a known code maps to a label', async () => {
  const long = 'x'.repeat(500);
  const err = await withFetch(json(500, { error: 'conversation_start_failed', params: { detail: `  isolation\n refused ${long}` } }), () => sendMessage(conn, { agent: 'a', text: 'hi' })).catch((e) => e);
  assert.equal(err.kind, 'http');
  assert.equal(err.code, 'conversation_start_failed');
  assert.ok(err.detail.startsWith('isolation refused x'));
  assert.equal(err.detail.length, 300);
  assert.equal(errorLabel(err.code), 'errConversationStartFailed');
});

test('an unknown code falls back to the daemon message; no body gives no detail', async () => {
  const a = await withFetch(json(500, { code: 'weird', message: 'disk full' }), () => sendMessage(conn, { agent: 'a', text: 'hi' })).catch((e) => e);
  assert.equal(a.code, 'weird');
  assert.equal(a.detail, 'disk full');
  assert.equal(errorLabel('weird'), undefined);
  assert.equal(errorLabel('constructor'), undefined);
  const b = await withFetch(async () => new Response('nope', { status: 502 }), () => sendMessage(conn, { agent: 'a', text: 'hi' })).catch((e) => e);
  assert.equal(b.detail, undefined);
});

test('failureReasons lists the known label and the daemon detail separately', () => {
  const tr = (k) => `T:${k}`;
  assert.deepEqual(failureReasons({ code: 'conversation_start_failed', detail: 'isolation refused' }, tr), ['T:errConversationStartFailed', 'isolation refused']);
  assert.deepEqual(failureReasons({ code: 'unauthorized' }, tr), ['T:errUnauthorized']);
  assert.deepEqual(failureReasons({ code: 'weird', detail: 'disk full' }, tr), ['disk full']);
  assert.deepEqual(failureReasons({ code: 'unauthorized', detail: 'T:errUnauthorized' }, tr), ['T:errUnauthorized']);
  assert.deepEqual(failureReasons({}, tr), []);
});

test('listConversations sends an optional agent and limit', async () => {
  const urls = [];
  const fetchOk = async (u) => { urls.push(u); return new Response('{"conversations":[]}'); };
  await withFetch(fetchOk, () => listConversations(conn));
  await withFetch(fetchOk, () => listConversations(conn, 'ada', 1));
  assert.ok(urls[0].endsWith('/conversations'));
  assert.ok(urls[1].endsWith('/conversations?agent=ada&limit=1'));
});

test('messages: a captured zone travels as `image`, and only when there is one', async () => {
  const bodies = [];
  const fake = async (u, init) => { bodies.push(JSON.parse(init.body)); return new Response('{"mission_id":"m1","spawned":true}'); };
  await withFetch(fake, async () => {
    await sendMessage(conn, { agent: 'ada', text: 'what is this?', image: { media_type: 'image/png', data: 'iVBORw0KGgo=' } });
    await sendMessage(conn, { agent: 'ada', text: 'hello' });
  });
  assert.deepEqual(bodies[0].image, { media_type: 'image/png', data: 'iVBORw0KGgo=' });
  assert.equal('image' in bodies[1], false);
});

test('createTask posts the form to /tasks and reads what was made', async () => {
  const seen = [];
  const made = await withFetch(async (url, init) => { seen.push({ url, init }); return new Response(JSON.stringify({ kind: 'task', id: 'abc', status: 'PENDING', screenshot: true, app_path: '/kanban' }), { status: 201 }); },
    () => createTask(conn, { project: 'p', title: 'T', type: 'code', ideaOnly: false, page: { url: 'https://example.com/' }, screenshot: 'AAAA' }));
  assert.deepEqual(made, { kind: 'task', id: 'abc', status: 'PENDING', screenshot: true, appPath: '/kanban' });
  assert.equal(seen[0].url, 'http://127.0.0.1:3000/api/chrome-extension/tasks');
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.headers.authorization, `Bearer ${conn.token}`);
  assert.deepEqual(JSON.parse(seen[0].init.body), { project: 'p', title: 'T', type: 'code', idea_only: false, page: { url: 'https://example.com/' }, screenshot: 'AAAA' });
});

test('createTask: a refusal keeps its status, an answer without an id is an error', async () => {
  await assert.rejects(withFetch(json(403, { error: 'forbidden', code: 'permission_denied' }), () => createTask(conn, { project: 'p', title: 'T' })), (e) => e.kind === 'http' && e.status === 403);
  await assert.rejects(withFetch(json(201, {}), () => createTask(conn, { project: 'p', title: 'T' })), ApiError);
});

test('getTask: the status of a task, null once it is gone', async () => {
  assert.equal((await withFetch(json(200, { id: 'abc', status: 'DONE' }), () => getTask(conn, 'abc'))).status, 'DONE');
  assert.equal(await withFetch(json(404, { error: 'task_not_found' }), () => getTask(conn, 'abc')), null);
});

test('listProjects keeps the projects that have a slug', async () => {
  assert.deepEqual(await withFetch(json(200, { projects: [{ slug: 'a', name: 'A' }, { name: 'no slug' }, null] }), () => listProjects(conn)), [{ slug: 'a', name: 'A' }]);
});

test('pair keeps the daemon\'s refusal apart: the stable code wins over the English sentence', async () => {
  // The shape the daemon's apiError sends: `error` is the sentence, `code` the stable name.
  await withFetch(json(401, { error: 'invalid_code', code: 'invalid_code' }), async () => {
    await assert.rejects(pair(conn.baseUrl, 'AAAAA-BBBBB'), (e) => e.status === 401 && e.code === 'invalid_code');
  });
  await withFetch(json(403, { error: 'pairing comes from the extension itself', code: 'extension_origin_required' }), async () => {
    await assert.rejects(pair(conn.baseUrl, 'AAAAA-BBBBB'), (e) => e.kind === 'http' && e.status === 403 && e.code === 'extension_origin_required');
  });
});

test('messages: the side panel tells the daemon which window it sits in, so the agent opens its tabs there', async () => {
  const bodies = [];
  const fetchImpl = async (u, init) => { bodies.push(JSON.parse(init.body)); return new Response('{"mission_id":"m1"}'); };
  try {
    await withFetch(fetchImpl, () => sendMessage(conn, { agent: 'ada', text: 'hi' }));
    setPanelWindow(42);
    await withFetch(fetchImpl, () => sendMessage(conn, { agent: 'ada', text: 'hi' }));
  } finally { setPanelWindow(null); }
  assert.equal(bodies[0].window_id, undefined);
  assert.equal(bodies[1].window_id, 42);
});
