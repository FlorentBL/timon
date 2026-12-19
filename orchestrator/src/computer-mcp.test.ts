import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import type { AddressInfo } from 'node:net';

async function harness(t: TestContext, respond: (path: string, body: any) => { status?: number; body: unknown }) {
  const requests: { path: string; auth?: string; call?: string; body: any }[] = [];
  const server = createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    requests.push({ path: req.url!, auth: req.headers.authorization, call: req.headers['x-timon-computer-call'] as string | undefined, body });
    const out = respond(req.url!, body);
    res.statusCode = out.status ?? 200;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(out.body));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/computer-mcp.mjs', import.meta.url))], {
    env: { ...process.env, TIMON_API_TOKEN: 'mission-token', TIMON_ORCH_URL: origin }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill(); });
  let id = 0;
  const replies = new Map<number, (value: any) => void>();
  createInterface({ input: child.stdout }).on('line', (line) => { const v = JSON.parse(line); replies.get(v.id)?.(v); replies.delete(v.id); });
  const call = (method: string, params?: unknown) => new Promise<any>((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => reject(new Error('MCP reply timed out')), 5000);
    replies.set(n, (v) => { clearTimeout(timer); resolve(v); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
  });
  return { requests, call };
}

/** The text beside an answer, without the call number every answer carries (checked on its own below). */
function facts(text: string): Record<string, unknown> {
  const { call, ...rest } = JSON.parse(text) as Record<string, unknown>;
  assert.match(String(call), /^[a-z0-9]{6}\.\d+$/);
  return rest;
}

test('computer MCP lists its tools and warns about screenshots, tokens and passwords', async (t) => {
  const { call } = await harness(t, () => ({ body: {} }));
  const { result } = await call('tools/list');
  assert.deepEqual(result.tools.map((x: any) => x.name).sort(), [
    'computer_a11y_action', 'computer_a11y_tree', 'computer_actions', 'computer_click', 'computer_cursor_position', 'computer_double_click', 'computer_drag', 'computer_focus_window', 'computer_key',
    'computer_list_windows', 'computer_minimize_timon', 'computer_move', 'computer_open_app', 'computer_screenshot', 'computer_scroll', 'computer_type', 'computer_wait', 'computer_wait_for',
  ]);
  const text = result.tools.map((x: any) => x.description).join(' ');
  assert.match(text, /screenshot/i);
  assert.match(text, /Never type a password/);
  assert.match(text, /save tokens/);
  assert.match(text, /Read the window first with computer_a11y_tree and act by element\. If the element is missing from the tree, take a screenshot with marks: true and act by mark number; click in pixels only when there is no mark either\./);
});

test('computer MCP posts to /api/computer/:command with the mission token and returns screenshots as images', async (t) => {
  const { requests, call } = await harness(t, (path) => path.endsWith('/screenshot')
    ? { body: { ok: true, result: { mimeType: 'image/png', data: 'AAAA', width: 10, height: 5 } } }
    : { body: { ok: true, result: { clicked: true } } });
  const shot = await call('tools/call', { name: 'computer_screenshot', arguments: {} });
  assert.deepEqual(shot.result.content[0], { type: 'image', data: 'AAAA', mimeType: 'image/png' });
  const click = await call('tools/call', { name: 'computer_click', arguments: { x: 1, y: 2 } });
  assert.match(click.result.content[0].text, /clicked/);
  assert.deepEqual(requests.map((r) => [r.path, r.auth, r.body]), [
    ['/api/computer/screenshot', 'Bearer mission-token', {}],
    ['/api/computer/click', 'Bearer mission-token', { x: 1, y: 2 }],
  ]);
});

test('computer MCP surfaces a daemon refusal as a tool error', async (t) => {
  const { call } = await harness(t, () => ({ status: 403, body: { error: 'computer_use_disabled', message: 'Computer use is turned off for this agent.' } }));
  const out = await call('tools/call', { name: 'computer_move', arguments: { x: 1, y: 1 } });
  assert.equal(out.result.isError, true);
  assert.match(out.result.content[0].text, /turned off/);
});

test('computer_actions runs the steps in order and returns one screenshot at the end', async (t) => {
  const { requests, call } = await harness(t, (path) => path.endsWith('/screenshot')
    ? { body: { ok: true, result: { mimeType: 'image/jpeg', data: 'BBBB', width: 1024, height: 640 } } }
    : { body: { ok: true, result: {} } });
  const out = await call('tools/call', { name: 'computer_actions', arguments: { steps: [
    { action: 'key', keys: 'cmd+space' }, { action: 'type', text: 'TextEdit' }, { action: 'wait', ms: 500 },
  ] } });
  assert.deepEqual(out.result.content[0], { type: 'image', data: 'BBBB', mimeType: 'image/jpeg' });
  assert.deepEqual(facts(out.result.content[1].text), { width: 1024, height: 640, steps: 3 });
  assert.deepEqual(requests.map((r) => [r.path, r.body]), [
    ['/api/computer/key', { keys: 'cmd+space' }], ['/api/computer/type', { text: 'TextEdit' }],
    ['/api/computer/wait', { ms: 500 }], ['/api/computer/screenshot', {}],
  ]);
});

test('computer_screenshot and the capture of computer_actions pass windowId on, and the answer names the window', async (t) => {
  const { requests, call } = await harness(t, (path) => path.endsWith('/screenshot')
    ? { body: { ok: true, result: { mimeType: 'image/jpeg', data: 'CCCC', width: 1024, height: 768, window: { id: '4242', title: 'Docs', app: 'Firefox' } } } }
    : { body: { ok: true, result: {} } });
  const shot = await call('tools/call', { name: 'computer_screenshot', arguments: { windowId: 'front', maxWidth: 1024 } });
  assert.deepEqual(facts(shot.result.content[1].text), { width: 1024, height: 768, windowId: '4242', app: 'Firefox' });
  const out = await call('tools/call', { name: 'computer_actions', arguments: { windowId: '4242', steps: [{ action: 'key', keys: 'Enter' }] } });
  assert.deepEqual(facts(out.result.content[1].text), { width: 1024, height: 768, windowId: '4242', app: 'Firefox', steps: 1 });
  assert.deepEqual(requests.map((r) => [r.path, r.body]), [
    ['/api/computer/screenshot', { windowId: 'front', maxWidth: 1024 }],
    ['/api/computer/key', { keys: 'Enter' }], ['/api/computer/screenshot', { windowId: '4242' }],
  ]);
  const listed = (await call('tools/list')).result.tools as Array<{ name: string; inputSchema: { properties: Record<string, { type: string }> } }>;
  for (const name of ['computer_screenshot', 'computer_actions']) {
    assert.equal(listed.find((entry) => entry.name === name)?.inputSchema.properties.windowId?.type, 'string', name);
  }
});

test('computer_actions stops at the first refused step, says which, and reads nothing', async (t) => {
  const { requests, call } = await harness(t, (path) => path.endsWith('/type')
    ? { status: 409, body: { error: 'Computer use was stopped by the user.', code: 'computer_stopped' } }
    : { body: { ok: true, result: {} } });
  const out = await call('tools/call', { name: 'computer_actions', arguments: { steps: [
    { action: 'click', x: 1, y: 1 }, { action: 'type', text: 'hello' }, { action: 'key', keys: 'Enter' },
  ] } });
  assert.equal(out.result.isError, true);
  assert.match(out.result.content[0].text, /Step 2 \(type\) failed: Computer use was stopped by the user\.; 1 step\(s\) done/);
  assert.deepEqual(requests.map((r) => r.path), ['/api/computer/click', '/api/computer/type']);
});

test('computer_actions refuses a step that is not an action, before doing anything', async (t) => {
  const { requests, call } = await harness(t, () => ({ body: { ok: true, result: {} } }));
  const out = await call('tools/call', { name: 'computer_actions', arguments: { steps: [{ action: 'screenshot' }] } });
  assert.equal(out.result.isError, true);
  assert.deepEqual(requests, []);
});

test('computer_actions accepts focus_window as a step, and the window tools reach their commands', async (t) => {
  const { requests, call } = await harness(t, () => ({ body: { ok: true, result: {} } }));
  await call('tools/call', { name: 'computer_actions', arguments: { screenshot: false, steps: [{ action: 'focus_window', id: '12:1' }, { action: 'type', text: 'x' }] } });
  await call('tools/call', { name: 'computer_list_windows', arguments: {} });
  await call('tools/call', { name: 'computer_focus_window', arguments: { id: '7' } });
  assert.deepEqual(requests.map((r) => r.path), ['/api/computer/focus_window', '/api/computer/type', '/api/computer/list_windows', '/api/computer/focus_window']);
});

test('computer_open_app reaches open_app, also as a step, and its description and the instructions forbid the shell, Spotlight and the Finder', async (t) => {
  const { requests, call } = await harness(t, () => ({ body: { ok: true, result: { name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 5, launched: true, windowId: '5:1' } } }));
  const rule = /To launch or bring back an application, use computer_open_app\. Do not use `open` in the shell \(refused by the mission's isolation\), Spotlight or the Finder\./;
  const init = await call('initialize', {});
  assert.match(init.result.instructions, rule);
  const listed = (await call('tools/list')).result.tools as Array<{ name: string; description: string; inputSchema: { required: string[] } }>;
  const tool = listed.find((entry) => entry.name === 'computer_open_app')!;
  assert.match(tool.description, rule);
  assert.deepEqual(tool.inputSchema.required, ['app']);
  const actions = listed.find((entry) => entry.name === 'computer_actions')!.description;
  assert.match(actions, rule);
  assert.doesNotMatch(actions, /cmd\+space/, 'the example no longer teaches Spotlight');
  const out = await call('tools/call', { name: 'computer_open_app', arguments: { app: 'TextEdit' } });
  assert.deepEqual(facts(out.result.content[0].text), { name: 'TextEdit', bundleId: 'com.apple.TextEdit', pid: 5, launched: true, windowId: '5:1' });
  await call('tools/call', { name: 'computer_actions', arguments: { screenshot: false, steps: [{ action: 'open_app', app: 'com.apple.TextEdit' }, { action: 'type', text: 'x' }] } });
  assert.deepEqual(requests.map((r) => [r.path, r.body]), [
    ['/api/computer/open_app', { app: 'TextEdit' }], ['/api/computer/open_app', { app: 'com.apple.TextEdit' }], ['/api/computer/type', { text: 'x' }],
  ]);
});

test('computer_minimize_timon reaches minimize_timon, is not a step, and says it follows the user\'s answer and their card', async (t) => {
  const { requests, call } = await harness(t, () => ({ body: { ok: true, result: { minimized: 1, note: 'Timon is minimised.' } } }));
  const listed = (await call('tools/list')).result.tools as Array<{ name: string; description: string }>;
  const tool = listed.find((entry) => entry.name === 'computer_minimize_timon')!;
  assert.match(tool.description, /Never minimise Timon on your own initiative/);
  assert.match(tool.description, /Minimise Timon and take over/);
  assert.match(tool.description, /approval card for 30 seconds/);
  assert.match(listed.find((entry) => entry.name === 'computer_list_windows')!.description, /ask the user with the question tool/);
  const out = await call('tools/call', { name: 'computer_minimize_timon', arguments: {} });
  assert.deepEqual(facts(out.result.content[0].text), { minimized: 1, note: 'Timon is minimised.' });
  assert.deepEqual(requests.map((r) => [r.path, r.body]), [['/api/computer/minimize_timon', {}]]);
  const step = await call('tools/call', { name: 'computer_actions', arguments: { screenshot: false, steps: [{ action: 'minimize_timon' }] } });
  assert.equal(step.result.isError, true, 'a person decides each minimising: never chained with other steps');
  assert.equal(requests.length, 1);
});

const TREE = {
  window: { id: '10:1', title: 'Form', app: 'TextEdit' }, truncated: false,
  nodes: [
    { id: '10:1#0', parent: null, depth: 0, role: 'window', name: 'Form', enabled: true, actions: [], bounds: { x: 0, y: 0, width: 400, height: 300 } },
    { id: '10:1#0.0', parent: '10:1#0', depth: 1, role: 'textfield', name: 'Nom', value: 'abc', enabled: true, focused: true, actions: ['focus', 'set_value'], bounds: { x: 20, y: 30, width: 100, height: 20 } },
    { id: '10:1#0.1', parent: '10:1#0', depth: 1, role: 'button', name: '', enabled: false, actions: ['press'] },
  ],
};

test('computer_a11y_tree renders an indented text, with positions only on request', async (t) => {
  const { requests, call } = await harness(t, () => ({ body: { ok: true, result: TREE } }));
  const plain = await call('tools/call', { name: 'computer_a11y_tree', arguments: { query: 'nom', maxDepth: 3 } });
  assert.equal(plain.result.content.length, 1);
  assert.equal(plain.result.content[0].text, [
    'window #10:1 "Form" (TextEdit)',
    '#10:1#0 window "Form"',
    '  #10:1#0.0 textfield "Nom" = "abc" (focused) [focus,set_value]',
    '  #10:1#0.1 button (disabled) [press]',
  ].join('\n'));
  const bounded = await call('tools/call', { name: 'computer_a11y_tree', arguments: { withBounds: true } });
  assert.match(bounded.result.content[0].text, /\[focus,set_value\] @20,30/);
  assert.deepEqual(requests.map((r) => [r.path, r.body]), [['/api/computer/a11y_tree', { query: 'nom', maxDepth: 3 }], ['/api/computer/a11y_tree', {}]]);
});

test('computer_a11y_tree says why a tree is cut: a limit to raise, or a reading that took too long', async (t) => {
  let result: Record<string, unknown> = { ...TREE, truncated: true };
  const { call } = await harness(t, () => ({ body: { ok: true, result } }));
  const limited = await call('tools/call', { name: 'computer_a11y_tree', arguments: {} });
  assert.match(limited.result.content[0].text.split('\n')[0], /truncated: raise maxNodes or maxDepth, or use query$/);
  result = { ...TREE, truncated: true, timedOut: true };
  const slow = await call('tools/call', { name: 'computer_a11y_tree', arguments: {} });
  assert.match(slow.result.content[0].text.split('\n')[0], /truncated: reading took too long, use query, the windowId of a smaller window or a lower maxDepth$/);
});

test('computer_a11y_action reaches its command, with or without the # an id is shown with, also as a step', async (t) => {
  const { requests, call } = await harness(t, () => ({ body: { ok: true, result: { ok: true } } }));
  await call('tools/call', { name: 'computer_a11y_action', arguments: { id: '#10:1#0.0', action: 'set_value', value: 'timon' } });
  await call('tools/call', { name: 'computer_actions', arguments: { screenshot: false, steps: [{ action: 'a11y_action', id: '10:1#0.1', do: 'press' }] } });
  assert.deepEqual(requests.map((r) => [r.path, r.body]), [
    ['/api/computer/a11y_action', { id: '10:1#0.0', action: 'set_value', value: 'timon' }],
    ['/api/computer/a11y_action', { id: '10:1#0.1', action: 'press' }],
  ]);
});

test('click by number: an annotated capture lists its marks beside the image, and the actions take a mark', async (t) => {
  const marks = [{ n: 1, id: '10:1#0.2', role: 'button', name: 'Save', x: 10, y: 20, w: 30, h: 12 }];
  const { requests, call } = await harness(t, (path) => path.endsWith('/screenshot')
    ? { body: { ok: true, result: { mimeType: 'image/jpeg', data: 'AAAA', width: 10, height: 5, marks, marksMs: 40 } } }
    : { body: { ok: true, result: {} } });
  const tools = (await call('tools/list')).result.tools;
  const screenshot = tools.find((tool: any) => tool.name === 'computer_screenshot');
  assert.deepEqual(Object.keys(screenshot.inputSchema.properties).sort(), ['marks', 'maxMarks', 'maxWidth', 'windowId']);
  assert.match(screenshot.description, /mark: n instead of x and y/);
  for (const name of ['computer_click', 'computer_double_click', 'computer_move', 'computer_scroll', 'computer_a11y_action']) {
    assert.ok(tools.find((tool: any) => tool.name === name).inputSchema.properties.mark, name);
  }
  const shot = await call('tools/call', { name: 'computer_screenshot', arguments: { marks: true } });
  assert.deepEqual(facts(shot.result.content[1].text), { width: 10, height: 5, marks });
  await call('tools/call', { name: 'computer_click', arguments: { mark: 1 } });
  await call('tools/call', { name: 'computer_a11y_action', arguments: { mark: 1, action: 'press' } });
  const batch = await call('tools/call', { name: 'computer_actions', arguments: { marks: true, maxMarks: 20, steps: [{ action: 'click', mark: 1 }, { action: 'a11y_action', mark: 1, do: 'press' }] } });
  assert.deepEqual(facts(batch.result.content[1].text).marks, marks);
  assert.deepEqual(requests.map((r) => [r.path, r.body]), [
    ['/api/computer/screenshot', { marks: true }],
    ['/api/computer/click', { mark: 1 }],
    ['/api/computer/a11y_action', { mark: 1, action: 'press' }],
    ['/api/computer/click', { mark: 1 }],
    ['/api/computer/a11y_action', { mark: 1, action: 'press' }],
    ['/api/computer/screenshot', { marks: true, maxMarks: 20 }],
  ]);
});

test('computer_wait_for reaches wait_for, also as a step whose timeout is reported, and computer_wait points to it', async (t) => {
  let met = true;
  const { requests, call } = await harness(t, (path) => path.endsWith('/wait_for')
    ? { body: { ok: true, result: { met, waitedMs: met ? 120 : 3000, condition: 'window' } } }
    : path.endsWith('/screenshot') ? { body: { ok: true, result: { mimeType: 'image/jpeg', data: 'DDDD', width: 100, height: 50 } } } : { body: { ok: true, result: {} } });
  const direct = await call('tools/call', { name: 'computer_wait_for', arguments: { condition: 'window', match: 'Save', timeoutMs: 3000 } });
  assert.deepEqual(facts(direct.result.content[0].text), { met: true, waitedMs: 120, condition: 'window' });
  met = false;
  const batch = await call('tools/call', { name: 'computer_actions', arguments: { steps: [
    { action: 'key', keys: 'cmd+s' }, { action: 'wait_for', condition: 'window', match: 'Save', timeoutMs: 3000 }, { action: 'key', keys: 'Enter' },
  ] } });
  assert.deepEqual(facts(batch.result.content[1].text), { width: 100, height: 50, steps: 3, waits: [{ step: 2, met: false, waitedMs: 3000 }] });
  assert.deepEqual(requests.map((r) => r.path), ['/api/computer/wait_for', '/api/computer/key', '/api/computer/wait_for', '/api/computer/key', '/api/computer/screenshot']);
  assert.deepEqual(requests[2]!.body, { condition: 'window', match: 'Save', timeoutMs: 3000 });
  const listed = (await call('tools/list')).result.tools as Array<{ name: string; description: string; inputSchema: { required: string[]; properties: Record<string, unknown> } }>;
  const tool = listed.find((entry) => entry.name === 'computer_wait_for')!;
  assert.deepEqual(tool.inputSchema.required, ['condition']);
  assert.match(tool.description, /met: false/);
  assert.match(listed.find((entry) => entry.name === 'computer_wait')!.description, /Prefer computer_wait_for/);
  assert.match(listed.find((entry) => entry.name === 'computer_actions')!.description, /prefer computer_wait_for to a fixed computer_wait/);
  // The method lives in the preamble (computer-use-method.ts): the server's instructions point to it instead of repeating it.
  const instructions = (await call('initialize', {})).result.instructions as string;
  assert.match(instructions, /Follow the "Computer use" section of your system prompt\./);
  assert.match(instructions, /computer_screen_locked/);
  assert.match(instructions, /Never type a password/);
});

test('every command of one tool call carries the same call number, and the next call a new one', async (t) => {
  const { requests, call } = await harness(t, (path) => path.endsWith('/screenshot')
    ? { body: { ok: true, result: { mimeType: 'image/jpeg', data: 'DDDD', width: 10, height: 5 } } }
    : { body: { ok: true, result: {} } });
  const first = await call('tools/call', { name: 'computer_actions', arguments: { steps: [{ action: 'key', keys: 'a' }, { action: 'key', keys: 'b' }] } });
  await call('tools/call', { name: 'computer_key', arguments: { keys: 'c' } });
  const keys = requests.map((r) => r.call);
  assert.equal(keys.length, 4);
  assert.equal(new Set(keys.slice(0, 3)).size, 1);
  assert.notEqual(keys[3], keys[0]);
  assert.equal(JSON.parse(first.result.content[1].text).call, keys[0]);
});
