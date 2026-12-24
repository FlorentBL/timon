import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

type Reply = { status?: number; error?: string; code?: string; result?: unknown };
async function harness(t: TestContext, respond: (body: any) => Reply | Promise<Reply>) {
  const requests: { path: string; auth?: string; body: Record<string, unknown>; click?: string | string[]; deadline?: string | string[] }[] = [];
  const diagnostics: string[] = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    requests.push({ path: req.url!, auth: req.headers.authorization, body, click: req.headers['x-timon-click'], deadline: req.headers['x-timon-deadline-ms'] });
    res.setHeader('content-type', 'application/json');
    const response = await respond(body);
    res.statusCode = response.status ?? 200;
    res.end(JSON.stringify(response));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const client = (token: string, timing = '0') => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/browser-mcp.mjs', import.meta.url))], {
      env: { ...process.env, TIMON_API_TOKEN: token, TIMON_ORCH_URL: origin, TIMON_BROWSER_CLICK_TIMING: timing }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    t.after(() => { child.kill(); });
    createInterface({ input: child.stderr }).on('line', line => diagnostics.push(line));
    let id = 0;
    const replies = new Map<number, (value: any) => void>();
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => { const value = JSON.parse(line); replies.get(value.id)?.(value); replies.delete(value.id); });
    return async (method: string, params?: unknown) => {
      if (method === 'notifications/cancelled') {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
        return;
      }
      const sequence = ++id;
      const reply = new Promise<any>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('MCP reply timed out')), 5000);
        replies.set(sequence, (value) => { clearTimeout(timeout); resolve(value); });
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: sequence, method, params })}\n`);
      return reply;
    };
  };
  return { requests, client, diagnostics };
}

test('cancellation during startup stops a click, cancellation after dispatch requires fresh evidence', async t => {
  const gates = [Promise.withResolvers<Reply>(), Promise.withResolvers<Reply>()];
  t.after(() => gates.forEach(gate => gate.resolve({ result: {} })));
  let starts = 0;
  let publications = 0;
  const { requests, client } = await harness(t, body => {
    if (body.action === 'start' && ++starts === 1) return gates[0]!.promise;
    if (body.action === 'input' && ++publications === 1) return gates[1]!.promise;
    return { result: { publications } };
  });
  const rpc = client('mock');
  const click = () => rpc('tools/call', { name: 'click', arguments: { x: 10, y: 20 } });
  const early = click();
  await t.waitFor(() => assert.equal(starts, 1));
  await rpc('notifications/cancelled', { requestId: 1 });
  assert.equal((await early).result.isError, true);
  gates[0]!.resolve({ result: {} });
  assert.equal(publications, 0);
  const late = click();
  await t.waitFor(() => assert.equal(publications, 1));
  assert.ok(Number(requests[1]!.deadline) > Date.now());
  assert.equal(requests[1]!.deadline, requests[2]!.deadline);
  await rpc('notifications/cancelled', { requestId: 2 });
  const { result } = await late;
  gates[1]!.resolve({ result: {} });
  assert.equal(result.structuredContent.outcome, 'unknown');
  assert.equal(result.structuredContent.requiresObservation, true);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.equal((await click()).result.structuredContent.code, 'browser_result_unknown');
  const observed = await rpc('tools/call', { name: 'take_snapshot' });
  assert.equal(JSON.parse(observed.result.content[0].text).publications, 1);
  assert.equal(publications, 1);
});

test('press_key and fill carry one gesture deadline, and a key cancelled after dispatch requires fresh evidence', async t => {
  const gate = Promise.withResolvers<Reply>();
  t.after(() => gate.resolve({ result: {} }));
  let keys = 0;
  const { requests, client } = await harness(t, body => {
    if (body.event?.type === 'key' && ++keys === 1) return gate.promise;
    return { result: { keys } };
  });
  const rpc = client('mock');
  const call = (name: string, args: Record<string, unknown>) => rpc('tools/call', { name, arguments: args });
  await call('fill', { uid: '3', value: 'Ada' });
  await call('fill_form', { elements: [{ uid: '4', value: 'x' }, { uid: '5', value: 'y' }] });
  const filled = requests.filter(({ body }) => body.operation === 'fill');
  assert.equal(filled.length, 3);
  assert.ok(filled.every(({ deadline }) => Number(deadline) > Date.now() - 1000), 'every fill carries a deadline');
  const key = call('press_key', { key: 'Enter' });
  await t.waitFor(() => assert.equal(keys, 1));
  const sent = requests.at(-1)!;
  assert.deepEqual(sent.body, { action: 'input', event: { type: 'key', key: 'Enter' } });
  assert.ok(Number(sent.deadline) > Date.now());
  await rpc('notifications/cancelled', { requestId: 3 });
  const { result } = await key;
  gate.resolve({ result: {} });
  assert.equal(result.structuredContent.code, 'browser_result_unknown');
  assert.equal(result.structuredContent.requiresObservation, true);
  // Neither a repeat nor a fill goes out until the page has been observed again.
  const before = requests.length;
  assert.equal((await call('press_key', { key: 'Enter' })).result.structuredContent.code, 'browser_result_unknown');
  assert.equal((await call('fill', { uid: '3', value: 'again' })).result.structuredContent.code, 'browser_result_unknown');
  assert.deepEqual(requests.slice(before).map(({ body }) => body.action), ['start', 'start']);
  await call('take_snapshot', {});
  assert.equal(JSON.parse((await call('press_key', { key: 'Tab' })).result.content[0].text).keys, 2, 'the first key was the only one sent before the observation');
});

test('only opted-in clicks share an opaque id across start and target or input', async (t) => {
  const { requests, client, diagnostics } = await harness(t, () => ({ result: { result: { x: 12345, y: 12345 }, title: 'secret' } }));
  const click = { name: 'click', arguments: { uid: '7' } };
  await client('secret')('tools/call', click);
  const rpc = client('secret', '1');
  await rpc('tools/call', { name: 'list_pages' });
  assert.ok(requests.every(req => !req.click));
  await rpc('tools/call', click);
  await rpc('tools/call', { name: 'click', arguments: { x: 12345, y: 12345 } });
  // stderr and the JSON-RPC response travel through independent pipes.
  await t.waitFor(() => assert.equal(diagnostics.length, 2));
  const ids = requests.slice(-4).map(req => req.click);
  assert.ok(ids[0] && ids[2]);
  assert.notEqual(ids[0], ids[2]);
  assert.deepEqual(ids, [ids[0], ids[0], ids[2], ids[2]]);
  assert.doesNotMatch(diagnostics.join(''), /secret|12345|uid|expression/);
  assert.deepEqual(diagnostics.map(line => JSON.parse(line).clickId), [ids[0], ids[2]]);
});

test('browser MCP uses only mission-authenticated commands and returns native screenshots as images', async (t) => {
  const { requests, client } = await harness(t, (body) => body.action === 'input'
    ? { status: 409, error: 'Another controller is using this browser.' }
    : { result: body.action === 'screenshot'
      ? { data: 'aW1hZ2U=', mimeType: 'image/jpeg', width: 1366, height: 768 }
      : { running: true, tabs: [{ id: 'only-this-profile', url: 'https://example.com' }] } });
  const rpc = client('mission-scoped-secret');
  assert.equal((await rpc('initialize')).result.serverInfo.name, 'timon-browser');
  const catalogue = (await rpc('tools/list')).result.tools;
  assert.ok(catalogue.find((entry: any) => entry.name === 'take_snapshot'));
  assert.ok(catalogue.every((entry: any) => !entry.inputSchema.properties.profileId));
  const shot = await rpc('tools/call', { name: 'take_screenshot', arguments: { profileId: 'spoof-other-profile' } });
  assert.deepEqual(shot.result.content, [{ type: 'image', data: 'aW1hZ2U=', mimeType: 'image/jpeg' }]);
  assert.ok(requests.every(({ path, auth, body }) => path === '/api/native-browser/mission/command'
    && auth === 'Bearer mission-scoped-secret' && !('profileId' in body)));
  const conflict = await rpc('tools/call', { name: 'press_key', arguments: { key: 'Enter' } });
  assert.equal(conflict.result.isError, true);
  assert.match(conflict.result.content[0].text, /Another controller/);
  const noToken = client('');
  const count = requests.length;
  const denied = await noToken('tools/call', { name: 'list_pages' });
  assert.equal(denied.result.isError, true);
  assert.match(denied.result.content[0].text, /mission token is required/);
  assert.equal(requests.length, count, 'no daemon-token fallback or unscoped browser request');
});

test('navigation suggestions ask once without starting a browser, selecting a provider or acting', async (t) => {
  const { requests, client } = await harness(t, () => ({ result: { kind: 'main' } }));
  const rpc = client('mission-only');
  const candidates = [{ uid: '7', role: 'link', label: 'Help' }];
  const response = await rpc('tools/call', { name: 'choose_navigation', arguments: {
    candidates, target: 'Help', backend: 'foreign', profileId: 'other', action: 'input',
  } });
  assert.deepEqual(JSON.parse(response.result.content[0].text), { kind: 'main' });
  assert.deepEqual(requests, [{ path: '/api/native-browser/mission/command', auth: 'Bearer mission-only',
    body: { action: 'chooseNavigation', target: 'Help', candidates }, click: undefined, deadline: undefined }]);
});

test('credential and dialog MCP tools forward identifiers without accepting plaintext or human-only permission operations', async (t) => {
  const { requests, client } = await harness(t, (body) => ({ result: body.action === 'listCredentials'
    ? { credentials: [{ id: 'bc-test', origin: 'https://client.example', usernameHint: 'a•••' }] }
    : body.action === 'fillCredential' ? { filled: true } : { running: true } }));
  const rpc = client('mission-only');
  const catalogue = (await rpc('tools/list')).result.tools;
  assert.ok(catalogue.some((tool: any) => tool.name === 'list_credentials'));
  assert.deepEqual(Object.keys(catalogue.find((tool: any) => tool.name === 'fill_credential').inputSchema.properties), ['credentialId']);
  assert.ok(catalogue.every((tool: any) => !/capture|save_credential|permission/.test(tool.name)));
  const list = await rpc('tools/call', { name: 'list_credentials' });
  assert.equal(JSON.parse(list.result.content[0].text).credentials[0].id, 'bc-test');
  const filled = await rpc('tools/call', { name: 'fill_credential', arguments: { credentialId: 'bc-test', password: 'must-not-forward', username: 'must-not-forward', origin: 'https://evil.test', profileId: 'foreign' } });
  assert.deepEqual(JSON.parse(filled.result.content[0].text), { filled: true });
  assert.deepEqual(requests.at(-1)?.body, { action: 'fillCredential', credentialId: 'bc-test' });
  await rpc('tools/call', { name: 'handle_dialog', arguments: { dialogId: 'dialog-id', accept: true, promptText: 'Answer' } });
  assert.deepEqual(requests.at(-1)?.body, { action: 'dialogRespond', dialogId: 'dialog-id', accept: true, promptText: 'Answer' });
  const count = requests.length;
  assert.equal((await rpc('tools/call', { name: 'permissionRespond', arguments: { allow: true } })).result.isError, true);
  assert.equal(requests.length, count);
});

test('MCP transfers local files through bounded profile commands without sending host paths or overwriting existing files', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'timon-browser-mcp-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const payload = Buffer.alloc(128 * 1024 * 2 + 17, 'transfer-file-data');
  const source = join(directory, 'input.txt'); const empty = join(directory, 'empty.txt'); const destination = join(directory, 'output.txt');
  await writeFile(source, payload); await writeFile(empty, '');
  const uploads = new Map<string, Buffer>(); let uploadCount = 0;
  const { requests, client } = await harness(t, (body) => {
    if (body.action === 'fileUploadBegin') { const uploadId = `upload-${++uploadCount}`; uploads.set(uploadId, Buffer.alloc(0)); return { result: { uploadId, offset: 0 } }; }
    if (body.action === 'fileUploadChunk') {
      const previous = uploads.get(body.uploadId)!; const chunk = Buffer.from(body.data, 'base64');
      assert.equal(body.offset, previous.length); assert.ok(chunk.length <= 128 * 1024);
      uploads.set(body.uploadId, Buffer.concat([previous, chunk]));
      return { result: { uploadId: body.uploadId, offset: previous.length + chunk.length } };
    }
    if (body.action === 'downloadRead') {
      const bytes = payload.subarray(body.offset, body.offset + body.length);
      return { result: { data: bytes.toString('base64'), offset: body.offset, size: payload.length, eof: body.offset + bytes.length === payload.length } };
    }
    return { result: { running: true } };
  });
  const rpc = client('mission-transfer');
  const uploaded = await rpc('tools/call', { name: 'upload_file', arguments: { chooserId: 'chooser-id', filePaths: [source, empty] } });
  assert.ok(!uploaded.result.isError);
  assert.deepEqual(uploads.get('upload-1'), payload); assert.equal(uploads.get('upload-2')?.length, 0);
  assert.deepEqual(requests.at(-1)?.body, { action: 'fileUploadCommit', chooserId: 'chooser-id', uploadIds: ['upload-1', 'upload-2'] });
  const downloaded = await rpc('tools/call', { name: 'download_file', arguments: { downloadId: 'download-id', filePath: destination } });
  assert.ok(!downloaded.result.isError); assert.deepEqual(await readFile(destination), payload);
  // Windows reports 0o666 for any writable file: owner-only there is an ACL, not mode bits.
  if (process.platform !== 'win32') assert.equal((await stat(destination)).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(requests).includes(directory), 'filesystem paths never leave the MCP process');
  const previousReads = requests.filter(({ body }) => body.action === 'downloadRead').length;
  const collision = await rpc('tools/call', { name: 'download_file', arguments: { downloadId: 'download-id', filePath: destination } });
  assert.equal(collision.result.isError, true); assert.deepEqual(await readFile(destination), payload);
  assert.equal(requests.filter(({ body }) => body.action === 'downloadRead').length, previousReads);
});

test('failed transfers cancel uploads and remove only their newly created partial download', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'timon-browser-mcp-fail-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'input.txt'); const destination = join(directory, 'incomplete.txt');
  await writeFile(source, 'selected-data');
  const { requests, client } = await harness(t, (body) => {
    if (body.action === 'fileUploadBegin') return { result: { uploadId: 'upload-failed', offset: 0 } };
    if (body.action === 'fileUploadChunk') return { status: 409, error: 'Control changed.' };
    if (body.action === 'downloadRead') return { result: { offset: 0, data: '', size: 12, eof: false } };
    return { result: { running: true } };
  });
  const rpc = client('mission-transfer');
  assert.equal((await rpc('tools/call', { name: 'upload_file', arguments: { chooserId: 'chooser-id', filePaths: [source] } })).result.isError, true);
  assert.deepEqual(requests.at(-1)?.body, { action: 'fileUploadCancel', chooserId: 'chooser-id' });
  assert.equal(await readFile(source, 'utf8'), 'selected-data');
  assert.equal((await rpc('tools/call', { name: 'download_file', arguments: { downloadId: 'download-id', filePath: destination } })).result.isError, true);
  await assert.rejects(stat(destination), { code: 'ENOENT' });
});

test('cancelling an MCP wait closes the request and leaves the server responsive', { timeout: 5000 }, async (t) => {
  const started = Promise.withResolvers<void>();
  const disconnected = Promise.withResolvers<void>();
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    if (JSON.parse(raw).action === 'wait') {
      res.once('close', () => disconnected.resolve());
      started.resolve();
    } else res.end('{"result":{}}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/browser-mcp.mjs', import.meta.url))], {
    env: { ...process.env, TIMON_API_TOKEN: 'mission', TIMON_ORCH_URL: origin }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill(); });
  const lines = createInterface({ input: child.stdout });
  const reply = once(lines, 'line');
  const send = (message: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  send({ method: 'tools/call', id: 'one', params: { name: 'wait_for', arguments: { condition: 'stable' } } });
  await started.promise;
  send({ method: 'notifications/cancelled', params: { requestId: 'one' } });
  await disconnected.promise;
  send({ method: 'ping', id: 'two' });
  assert.equal(JSON.parse((await reply)[0]).id, 'two');
});

test('devtools MCP tools keep chrome-devtools-mcp names and forward only their own bounded arguments', async (t) => {
  const { requests, client } = await harness(t, (body) => {
    if (body.action === 'wait') return { result: body.condition === 'text' ? { found: body.text } : { ready: body.condition } };
    return { result: { ok: true } };
  });
  const rpc = client('mission-devtools');
  const names = (await rpc('tools/list')).result.tools.map((tool: any) => tool.name);
  for (const name of ['list_console_messages', 'get_console_message', 'list_network_requests', 'get_network_request', 'emulate',
    'performance_start_trace', 'performance_stop_trace', 'hover', 'drag', 'fill_form', 'wait_for']) assert.ok(names.includes(name), name);
  const forwarded = async (name: string, args: Record<string, unknown>) => {
    assert.ok(!(await rpc('tools/call', { name, arguments: { ...args, profileId: 'foreign' } })).result.isError, name);
    return requests.at(-1)?.body;
  };
  assert.deepEqual(await forwarded('list_console_messages', { types: ['error'] }), { action: 'consoleList', types: ['error'] });
  assert.deepEqual(await forwarded('get_network_request', { reqid: 3 }), { action: 'networkGet', reqid: 3 });
  assert.deepEqual(await forwarded('emulate', { networkConditions: 'Slow 3G', cpuThrottlingRate: 4 }), { action: 'emulate', networkConditions: 'Slow 3G', cpuThrottlingRate: 4 });
  assert.deepEqual(await forwarded('performance_start_trace', { reload: true, autoStop: true }), { action: 'performanceStart', reload: true, autoStop: true });
  assert.deepEqual(await forwarded('take_snapshot', { role: 'button', name: 'Pay', limit: 3, expression: 'unused' }),
    { action: 'snapshot', role: 'button', name: 'Pay', limit: 3 });
  assert.deepEqual(await forwarded('click', { uid: '12345678901234', x: 10, y: 20 }), { action: 'target', operation: 'click', uid: '12345678901234' });
  assert.deepEqual(await forwarded('click', { x: 10, y: 20 }), { action: 'input', event: { type: 'click', x: 10, y: 20, natural: true } });
  assert.deepEqual(await forwarded('hover', { uid: '4' }), { action: 'target', operation: 'hover', uid: '4' });
  assert.deepEqual(await forwarded('drag', { from_uid: '1', to_uid: '2' }), { action: 'target', operation: 'drag', uid: '1', toUid: '2' });
  assert.deepEqual(await forwarded('fill_form', { elements: [{ uid: '1', value: 'Ada' }] }), { action: 'target', operation: 'fill', uid: '1', value: 'Ada' });
  assert.deepEqual(await forwarded('fill', { uid: '2', value: 'London' }), { action: 'target', operation: 'fill', uid: '2', value: 'London' });
  assert.ok(requests.every(({ body }) => body.action !== 'evaluate'), 'snapshot and uid operations send no page script');
  assert.deepEqual(JSON.parse((await rpc('tools/call', { name: 'wait_for', arguments: { text: 'Done', timeout: 2000 } })).result.content[0].text), { found: 'Done' });
  assert.deepEqual(requests.at(-1)?.body, { action: 'wait', condition: 'text', text: 'Done', timeout: 2000 });
  assert.deepEqual(await forwarded('take_snapshot', { since: 'previous', snapshotOwner: 'foreign' }), { action: 'snapshot', since: 'previous' });
  for (const args of [{ condition: 'url', url: '/done' }, { condition: 'stable', stableMs: 200 },
    { condition: 'visible', selector: '#done' }, { condition: 'enabled', uid: '5' },
    { condition: 'gone', uid: '9' }, { condition: 'upload', selector: 'progress', timeout: 60000 }]) {
    assert.deepEqual(await forwarded('wait_for', { ...args, expression: 'unused', snapshotOwner: 'foreign' }), { action: 'wait', ...args });
  }
  assert.equal(requests.filter(({ body }) => body.action === 'wait').length, 7);
  assert.ok(requests.every(({ body }) => body.action !== 'evaluate'));
  assert.ok(requests.every(({ body }) => !('profileId' in body)));
  const injected = await rpc('tools/call', { name: 'hover', arguments: { uid: '1"]);alert(1)//' } });
  assert.equal(injected.result.isError, true, 'uids are validated before reaching the page');
});

test('the Google refusal rule of the browser MCP is the one the browser panel applies', async () => {
  const shim = await readFile(fileURLToPath(new URL('../bin/browser-mcp.mjs', import.meta.url)), 'utf8');
  const app = await readFile(fileURLToPath(new URL('../../app/src/lib/google-signin.ts', import.meta.url)), 'utf8');
  const literal = (source: string, name: string) => new RegExp(`const ${name} = ([^;\\n]+);`).exec(source)?.[1];
  assert.ok(literal(app, 'REJECTED_PATH'), 'the app still names its rule REJECTED_PATH');
  assert.equal(literal(shim, 'GOOGLE_SIGNIN_REJECTED_PATH'), literal(app, 'REJECTED_PATH'));
  assert.equal(literal(shim, 'GOOGLE_ACCOUNTS_HOST'), literal(app, 'GOOGLE_ACCOUNTS_HOST'));
  // Both read the host and the path the same way: https only, the exact host, the parsed pathname.
  assert.match(app, /url\.protocol === 'https:' && url\.hostname === GOOGLE_ACCOUNTS_HOST/);
  assert.match(app, /REJECTED_PATH\.test\(new URL\(value!\)\.pathname\)/);
  assert.match(shim, /url\.protocol === 'https:' && url\.hostname === GOOGLE_ACCOUNTS_HOST && GOOGLE_SIGNIN_REJECTED_PATH\.test\(url\.pathname\)/);
});

test('navigate_page and take_snapshot tell the agent to hand a Google refusal to the user', async (t) => {
  let shown = 'https://accounts.google.com/v3/signin/rejected?continue=https://mail.google.com/';
  const { requests, client } = await harness(t, (body) => {
    if (body.action === 'snapshot') return { result: { result: { url: shown, title: 'Couldn’t sign you in', text: '', elements: [] } } };
    if (body.action === 'screenshot') return { result: { data: 'aW1hZ2U=', mimeType: 'image/jpeg' } };
    return { result: { running: true, activeTabId: 'b', tabs: [{ id: 'a', url: 'https://example.com/' }, { id: 'b', url: shown }] } };
  });
  const rpc = client('mission-google');
  const note = /Google refused this browser; ask the user to run Sign in with Chrome in the browser panel/;
  const content = async (name: string, args: Record<string, unknown> = {}) => {
    const reply = await rpc('tools/call', { name, arguments: args });
    assert.ok(!reply.result.isError, name);
    return reply.result.content as { type: string; text?: string }[];
  };

  for (const [name, args] of [['navigate_page', { url: 'https://accounts.google.com/' }], ['navigate_page', { type: 'reload' }], ['take_snapshot', {}]] as const) {
    const reply = await content(name, args);
    assert.equal(reply.length, 2, name);
    assert.equal(typeof JSON.parse(reply[0]!.text!), 'object', 'the page data stays the first, parsable block');
    assert.match(reply[1]!.text!, note);
    assert.match(reply[1]!.text!, /You cannot start it yourself/);
  }
  assert.ok(requests.every(({ body }) => !/chromeSignin/i.test(String(body.action))), 'the MCP never starts the human-only sign-in');
  // Other tools report the page as it is: the note goes with the two that read where the tab landed.
  assert.equal((await content('list_pages')).length, 1);
  assert.equal((await content('take_screenshot')).length, 1);

  for (const url of ['https://accounts.google.com/signin/rejected', 'https://accounts.google.com/v2/signin/v1/rejected/']) {
    shown = url;
    assert.match((await content('take_snapshot')).at(-1)!.text!, note, url);
  }
  for (const url of ['https://accounts.google.com/v3/signin/identifier', 'http://accounts.google.com/signin/rejected',
    'https://accounts.google.com.evil.test/signin/rejected', 'https://evil.test/?u=https://accounts.google.com/signin/rejected', 'not a url']) {
    shown = url;
    assert.equal((await content('take_snapshot')).length, 1, url);
    assert.equal((await content('navigate_page', { url: 'https://example.com/' })).length, 1, url);
  }
});

test('a fill whose reply is lost reports an unknown outcome and blocks the next gesture until an observation', async t => {
  const gate = Promise.withResolvers<Reply>();
  t.after(() => gate.resolve({ result: {} }));
  let fills = 0;
  const { requests, client } = await harness(t, body => {
    if (body.operation === 'fill' && ++fills === 1) return gate.promise;
    return { result: { fills } };
  });
  const rpc = client('mock');
  const call = (name: string, args: Record<string, unknown>) => rpc('tools/call', { name, arguments: args });
  const first = call('fill', { uid: '3', value: 'Ada' });
  await t.waitFor(() => assert.equal(fills, 1));
  assert.ok(Number(requests.at(-1)!.deadline) > Date.now(), 'the fill carries its gesture deadline');
  await rpc('notifications/cancelled', { requestId: 1 });
  const { result } = await first;
  gate.resolve({ result: {} });
  assert.equal(result.structuredContent.code, 'browser_result_unknown');
  assert.equal(result.structuredContent.outcome, 'unknown');
  assert.equal(result.structuredContent.requiresObservation, true);
  const before = requests.length;
  assert.equal((await call('fill', { uid: '3', value: 'again' })).result.structuredContent.code, 'browser_result_unknown');
  assert.equal((await call('press_key', { key: 'Enter' })).result.structuredContent.code, 'browser_result_unknown');
  assert.deepEqual(requests.slice(before).map(({ body }) => body.action), ['start', 'start'], 'nothing but the start reaches the daemon');
  await call('take_snapshot', {});
  assert.equal(JSON.parse((await call('fill', { uid: '3', value: 'again' })).result.content[0].text).fills, 2, 'a fill in time answers once observed');
  assert.equal(fills, 2, 'the interrupted fill was the only one sent before the observation');
});


test('a command refused because the user drives blocks changes until a fresh observation', async t => {
  let driving = true;
  const { requests, client } = await harness(t, body => (driving && body.action === 'target'
    ? { status: 409, code: 'browser_user_driving', error: 'The user is driving this tab.' }
    : { result: { ok: true } }));
  const rpc = client('mock');
  const call = (name: string, args: Record<string, unknown> = {}) => rpc('tools/call', { name, arguments: args });
  const { result } = await call('fill', { uid: '3', value: 'Ada' });
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
  assert.equal(result.structuredContent.code, 'browser_user_driving');
  assert.equal(result.structuredContent.outcome, 'refused');
  assert.equal(result.structuredContent.requiresObservation, true);
  assert.match(result.structuredContent.message, /user is driving/);
  driving = false;
  const before = requests.length;
  for (const reply of [await call('fill', { uid: '3', value: 'Ada' }), await call('navigate_page', { url: 'https://x.example/' })]) {
    assert.equal(reply.result.structuredContent.code, 'browser_user_driving');
  }
  assert.deepEqual(requests.slice(before).map(({ body }) => body.action), ['start', 'start'], 'nothing but the start reaches the daemon');
  await call('take_screenshot');
  assert.equal((await call('fill', { uid: '3', value: 'Ada' })).result.isError, undefined);
});

/**
 * A fake post editor behind the daemon route: a title and a body field, an attach button that opens a
 * file chooser, an attachment marker, and a publish button (uid 15, or at 400,300) that counts publications.
 * `react` lets a test turn a step into a surprise.
 */
function fakeEditor(react: (body: any, page: EditorPage) => Reply | Promise<Reply> | undefined = () => undefined) {
  const page: EditorPage = { url: 'https://editor.test/new', tabs: ['t1'], active: 't1', fields: {}, chooser: null,
    attached: 0, published: 0, dialog: null, stale: false };
  const respond = async (body: any): Promise<Reply> => {
    const surprise = await react(body, page);
    if (surprise) return surprise;
    const publish = () => { page.published++; page.url = 'https://editor.test/posts/1'; page.stale = true; return { result: {} }; };
    switch (body.action) {
      case 'start': return { result: { running: true } };
      case 'status': return { result: { running: true, activeTabId: page.active, dialog: page.dialog, permissions: [],
        fileChooser: page.chooser, tabs: page.tabs.map((id) => ({ id, url: id === 't1' ? page.url : 'https://editor.test/preview', title: 'Editor' })) } };
      case 'snapshot': page.stale = false; return { result: { snapshotId: 's2', url: page.url } };
      case 'target': {
        if (page.stale) return { status: 409, code: 'browser_command_failed', error: 'Browser command failed: Stale target. Take a new snapshot.' };
        if (body.operation === 'fill') { page.fields[body.uid] = body.value; return { result: {} }; }
        if (body.uid === '13') { page.chooser = { id: 'chooser-1', tabId: 't1', multiple: false }; return { result: {} }; }
        if (body.uid === '15') return publish();
        return { status: 409, code: 'browser_command_failed', error: 'Browser command failed: Stale target. Take a new snapshot.' };
      }
      case 'input': return body.event?.type === 'click' && body.event.x === 400 && body.event.y === 300 ? publish() : { result: {} };
      case 'fileUploadBegin': return { result: { uploadId: 'up-1', offset: 0 } };
      case 'fileUploadChunk': return { result: { uploadId: body.uploadId, offset: body.offset + Buffer.from(body.data, 'base64').length } };
      case 'fileUploadCommit': page.chooser = null; page.attached++; return { result: { files: 1 } };
      case 'wait':
        if (body.condition === 'upload') return page.attached ? { result: { ready: 'upload' } } : { status: 504, error: 'Timed out waiting for the page condition.' };
        if (body.condition === 'url') return page.url.includes(body.url) ? { result: { ready: 'url' } } : { status: 504, error: 'Timed out waiting for the page condition.' };
        return { result: { ready: body.condition } };
      default: return { result: {} };
    }
  };
  return { page, respond };
}
type EditorPage = { url: string; tabs: string[]; active: string; fields: Record<string, string>; chooser: { id: string; tabId: string; multiple: boolean } | null;
  attached: number; published: number; dialog: { id: string; type: string } | null; stale: boolean };
const sequenceOf = (reply: any) => JSON.parse(reply.result.content[0].text);
const actions = (requests: { body: Record<string, unknown> }[]) => requests.map(({ body }) => body.action).filter((action) => action !== 'status');

test('a sequence fills, uploads, waits and publishes an editor post once, through the single tools\' commands', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'timon-browser-sequence-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'cover.png');
  await writeFile(file, 'png-bytes');
  const editor = fakeEditor();
  const { requests, client } = await harness(t, editor.respond);
  const rpc = client('mission-editor');
  const steps = [
    { op: 'expect', origin: 'https://editor.test', url: '/new', condition: 'visible', uid: '11' },
    { op: 'fill', uid: '11', value: 'Release notes' },
    { op: 'fill', uid: '12', value: 'What changed.' },
    { op: 'click', uid: '13' },
    { op: 'upload', files: [file] },
    { op: 'wait', condition: 'upload', uid: '14' },
    { op: 'click', x: 400, y: 300 },
    { op: 'wait', condition: 'url', url: '/posts/' },
    { op: 'expect', url: '/posts/1' },
  ];
  const result = sequenceOf(await rpc('tools/call', { name: 'run_sequence', arguments: { steps } }));
  assert.equal(result.stopped, undefined);
  assert.equal(result.completed, steps.length);
  assert.equal(result.actions, 5);
  assert.deepEqual(result.steps.map((line: any) => [line.op, line.ok]), steps.map((step) => [step.op, true]));
  assert.ok(result.steps.every((line: any) => Number.isInteger(line.ms)));
  assert.deepEqual(result.final, { url: 'https://editor.test/posts/1', title: 'Editor' });
  assert.deepEqual(editor.page.fields, { 11: 'Release notes', 12: 'What changed.' });
  assert.equal(editor.page.attached, 1);
  assert.equal(editor.page.published, 1);
  // The same bodies as fill, click (uid and coordinates), upload_file and wait_for.
  const sent = requests.map(({ body }) => body);
  assert.deepEqual(sent.find((body) => body.operation === 'fill'), { action: 'target', operation: 'fill', uid: '11', value: 'Release notes' });
  assert.deepEqual(sent.find((body) => body.operation === 'click'), { action: 'target', operation: 'click', uid: '13' });
  assert.deepEqual(sent.find((body) => body.action === 'input'), { action: 'input', event: { type: 'click', x: 400, y: 300, natural: true } });
  assert.deepEqual(sent.find((body) => body.action === 'fileUploadCommit'), { action: 'fileUploadCommit', chooserId: 'chooser-1', uploadIds: ['up-1'] });
  assert.deepEqual(sent.find((body) => body.condition === 'visible'), { action: 'wait', condition: 'visible', uid: '11', timeout: 1000 });
  // The two fills and the two clicks carry the gesture deadline; nothing carries a host path.
  const deadlines = requests.filter((request) => request.deadline).map(({ body }) => [body.action, body.operation ?? (body.event as { type: string }).type]);
  assert.deepEqual(deadlines, [['target', 'fill'], ['target', 'fill'], ['target', 'click'], ['input', 'click']]);
  assert.ok(!JSON.stringify(requests).includes(directory));
  assert.ok(requests.every(({ path, auth }) => path === '/api/native-browser/mission/command' && auth === 'Bearer mission-editor'));
});

test('the uid click path publishes once and a stale target stops the sequence without a retry', async (t) => {
  const editor = fakeEditor();
  const { requests, client } = await harness(t, editor.respond);
  const rpc = client('mission-editor');
  const result = sequenceOf(await rpc('tools/call', { name: 'run_sequence', arguments: { steps: [
    { op: 'fill', uid: '11', value: 'Title' }, { op: 'click', uid: '15' }, { op: 'fill', uid: '12', value: 'Too late' },
  ] } }));
  assert.equal(editor.page.published, 1);
  assert.equal(result.completed, 2);
  assert.deepEqual(result.stopped && { step: result.stopped.step, reason: result.stopped.reason }, { step: 3, reason: 'target_changed' });
  assert.match(result.stopped.next, /new snapshot/);
  assert.equal(editor.page.fields[12], undefined);
  assert.equal(requests.filter(({ body }) => body.operation === 'click').length, 1);
  assert.equal(requests.filter(({ body }) => body.operation === 'fill').length, 2, 'the stale fill is sent once, never retried');
});

test('a malformed step stops the whole sequence before anything is sent', async (t) => {
  const { requests, client } = await harness(t, fakeEditor().respond);
  const rpc = client('mission-editor');
  for (const steps of [
    [{ op: 'fill', uid: '11', value: 'ok' }, { op: 'click', uid: '15', x: 1, y: 2 }],
    [{ op: 'fill', uid: '11', value: 'ok' }, { op: 'evaluate', function: '() => 1' }],
    [{ op: 'upload', files: ['relative/path.png'] }],
    [{ op: 'wait', condition: 'visible' }],
    [{ op: 'expect', origin: 'https://editor.test/path' }],
    [{ op: 'fill', uid: '11', value: 'ok', credentialId: 'bc-1' }],
    Array.from({ length: 21 }, () => ({ op: 'fill', uid: '11', value: 'x' })),
  ]) {
    const reply = await rpc('tools/call', { name: 'run_sequence', arguments: { steps } });
    assert.equal(reply.result.isError, true, JSON.stringify(steps).slice(0, 80));
  }
  assert.equal((await rpc('tools/call', { name: 'run_sequence', arguments: { steps: [{ op: 'fill', uid: '1', value: '' }], timeout: 999 } })).result.isError, true);
  assert.deepEqual(requests, [], 'not even start');
});

test('a dialog, another origin, another tab or an unexpected chooser stops the sequence at the step that caused it', async (t) => {
  const cases: [string, (body: any, page: EditorPage) => Reply | undefined, string][] = [
    ['confirm', (body, page) => { if (body.action === 'input') { page.dialog = { id: 'd1', type: 'confirm' }; return { result: {} }; } }, 'confirmation_required'],
    ['sign-in', (body, page) => { if (body.action === 'input') { page.url = 'https://login.other.test/'; return { result: {} }; } }, 'origin_changed'],
    ['popup', (body, page) => { if (body.action === 'input') { page.tabs.push('t2'); page.active = 't2'; return { result: {} }; } }, 'target_changed'],
    ['chooser', (body, page) => { if (body.action === 'input') { page.chooser = { id: 'c', tabId: 't1', multiple: false }; return { result: {} }; } }, 'unexpected'],
  ];
  for (const [name, react, reason] of cases) {
    const editor = fakeEditor(react);
    const { requests, client } = await harness(t, editor.respond);
    const result = sequenceOf(await client('mission-editor')('tools/call', { name: 'run_sequence', arguments: { steps: [
      { op: 'click', x: 400, y: 300 }, { op: 'fill', uid: '12', value: 'after' }, { op: 'click', uid: '15' },
    ] } }));
    assert.equal(result.stopped?.reason, reason, name);
    assert.equal(result.stopped.step, 1, name);
    assert.equal(result.completed, 1, name);
    assert.deepEqual(actions(requests), ['start', 'input'], `${name}: nothing after the surprise`);
  }
  // A decision already pending is the agent's: no step runs.
  const pending = fakeEditor();
  pending.page.dialog = { id: 'd0', type: 'alert' };
  const { requests, client } = await harness(t, pending.respond);
  const result = sequenceOf(await client('mission-editor')('tools/call', { name: 'run_sequence', arguments: { steps: [{ op: 'click', uid: '15' }] } }));
  assert.deepEqual([result.stopped?.reason, result.completed, result.final.pending], ['confirmation_required', 0, ['dialog']]);
  assert.deepEqual(actions(requests), ['start']);
});

test('an uncertain click stops the sequence, and the next sequence is refused until a fresh observation', async (t) => {
  const editor = fakeEditor((body, page) => {
    if (body.action === 'target' && body.uid === '15') { page.published++; return { status: 409, code: 'browser_result_unknown', error: 'The action may have taken effect.' }; }
  });
  const { requests, client } = await harness(t, editor.respond);
  const rpc = client('mission-editor');
  const run = async () => sequenceOf(await rpc('tools/call', { name: 'run_sequence', arguments: { steps: [
    { op: 'click', uid: '15' }, { op: 'wait', condition: 'url', url: '/posts/' },
  ] } }));
  const first = await run();
  assert.deepEqual([first.stopped?.reason, first.completed, first.actions], ['result_unknown', 0, 0]);
  assert.match(first.stopped.next, /never repeat it blindly/);
  const blocked = await run();
  assert.equal(blocked.stopped?.reason, 'result_unknown');
  assert.equal(requests.filter(({ body }) => body.uid === '15').length, 1, 'the uncertain click is never sent again');
  assert.equal(editor.page.published, 1);
  assert.ok(!(await rpc('tools/call', { name: 'take_snapshot' })).result.isError);
  editor.page.stale = false;
  const after = await rpc('tools/call', { name: 'run_sequence', arguments: { steps: [{ op: 'fill', uid: '11', value: 'checked' }] } });
  assert.equal(sequenceOf(after).completed, 1);
});

test('a sequence stops where the user takes the tab, sending none of the later steps', async (t) => {
  const editor = fakeEditor((body) => (body.action === 'target' && body.uid === '12'
    ? { status: 409, code: 'browser_user_driving', error: 'The user is driving this tab.' } : undefined));
  const { requests, client } = await harness(t, editor.respond);
  const rpc = client('mission-editor');
  const ran = sequenceOf(await rpc('tools/call', { name: 'run_sequence', arguments: { steps: [
    { op: 'fill', uid: '11', value: 'Title' }, { op: 'fill', uid: '12', value: 'Body' }, { op: 'click', uid: '15' },
  ] } }));
  assert.deepEqual([ran.stopped?.reason, ran.stopped?.step, ran.completed], ['user_driving', 2, 1]);
  assert.equal(requests.filter(({ body }) => body.uid === '15').length, 0);
  assert.equal(editor.page.published, 0);
});

test('a sequence stops on its own deadline and on cancellation, leaving the later steps unsent', async (t) => {
  const slow = fakeEditor(async (body) => {
    if (body.action === 'wait') { await new Promise((resolve) => setTimeout(resolve, 1300)); return { result: { ready: 'stable' } }; }
  });
  const timed = await harness(t, slow.respond);
  const expired = sequenceOf(await timed.client('mission-editor')('tools/call', { name: 'run_sequence', arguments: {
    timeout: 1000, steps: [{ op: 'wait', condition: 'stable' }, { op: 'click', uid: '15' }],
  } }));
  assert.equal(expired.stopped?.reason, 'expired');
  assert.equal(slow.page.published, 0);
  assert.ok(!timed.requests.some(({ body }) => body.action === 'target'));

  const reached = Promise.withResolvers<void>();
  const held = Promise.withResolvers<Reply>();
  t.after(() => held.resolve({ result: {} }));
  const hanging = fakeEditor((body) => { if (body.action === 'wait') { reached.resolve(); return held.promise; } });
  const { requests, client } = await harness(t, hanging.respond);
  const rpc = client('mission-editor');
  const pending = rpc('tools/call', { name: 'run_sequence', arguments: { steps: [
    { op: 'fill', uid: '11', value: 'draft' }, { op: 'wait', condition: 'stable' }, { op: 'click', x: 400, y: 300 },
  ] } });
  await reached.promise;
  await rpc('notifications/cancelled', { requestId: 1 });
  const cancelled = sequenceOf(await pending);
  assert.deepEqual([cancelled.stopped?.reason, cancelled.stopped?.step, cancelled.completed], ['cancelled', 2, 1]);
  assert.ok(!requests.some(({ body }) => body.action === 'input'));
  assert.equal(hanging.page.published, 0);
});

test('a sequence interrupted during a fill reports an unknown outcome, and the next gesture waits for an observation', async (t) => {
  const reached = Promise.withResolvers<void>();
  const held = Promise.withResolvers<Reply>();
  t.after(() => held.resolve({ result: {} }));
  const editor = fakeEditor((body) => {
    if (body.action === 'target' && body.operation === 'fill' && body.uid === '12') { reached.resolve(); return held.promise; }
  });
  const { requests, client } = await harness(t, editor.respond);
  const rpc = client('mission-editor');
  const pending = rpc('tools/call', { name: 'run_sequence', arguments: { steps: [
    { op: 'fill', uid: '11', value: 'Title' }, { op: 'fill', uid: '12', value: 'Body' }, { op: 'click', uid: '15' },
  ] } });
  await reached.promise;
  await rpc('notifications/cancelled', { requestId: 1 });
  const interrupted = sequenceOf(await pending);
  held.resolve({ result: {} });
  assert.deepEqual([interrupted.stopped?.reason, interrupted.stopped?.step, interrupted.completed], ['result_unknown', 2, 1]);
  assert.match(interrupted.stopped.next, /never repeat it blindly/);
  assert.equal(editor.page.published, 0, 'the later click was never sent');
  const before = requests.length;
  const blocked = sequenceOf(await rpc('tools/call', { name: 'run_sequence', arguments: { steps: [{ op: 'fill', uid: '12', value: 'Body' }] } }));
  assert.equal(blocked.stopped?.reason, 'result_unknown');
  assert.ok(!requests.slice(before).some(({ body }) => body.action === 'target'), 'no fill goes out before an observation');
  assert.ok(!(await rpc('tools/call', { name: 'take_snapshot' })).result.isError);
  const after = sequenceOf(await rpc('tools/call', { name: 'run_sequence', arguments: { steps: [{ op: 'fill', uid: '12', value: 'Body' }] } }));
  assert.equal(after.completed, 1);
});
