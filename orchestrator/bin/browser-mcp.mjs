#!/usr/bin/env node
/** Browser-only MCP. Identity and the fixed profile are derived from the mission
 * token by the daemon. Never read daemon-token and never launch a local Chrome. */
import readline from 'node:readline';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';
import { compactRequested, compactTool } from './mcp-compact.mjs';
import { parseSequence, runSequence, RUN_SEQUENCE_COMPACT, RUN_SEQUENCE_TOOL } from './browser-sequence.mjs';

const origin = process.env.TIMON_ORCH_URL || 'http://127.0.0.1:3000';
const token = process.env.TIMON_API_TOKEN;
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = { type: 'string' };
const num = { type: 'number' };
const COMMAND_TIMEOUT_MS = 55_000;
const GESTURE_BUDGET_MS = 45_000;
const COMMAND_TIMEOUT_NOTE = 'The browser command took too long or was cancelled. Check the page before continuing.';
const active = new Map();
const requests = new AsyncLocalStorage();
/** Why the page must be observed again before anything changes it; a new object each time it is set. */
let observationRequired;
const observationError = ({ code, message }) => Object.assign(new Error(message), { code });
function unknownResult() {
  observationRequired = { code: 'browser_result_unknown', message: 'The action may have taken effect. Use take_snapshot or take_screenshot to verify the outcome before continuing. Never repeat an unconfirmed action.' };
  return observationError(observationRequired);
}
const USER_DRIVING_NOTE = 'The user is driving this tab, or used it since you last looked. Use take_snapshot or take_screenshot and continue from what you see; never repeat your last action blindly. If it is refused again, wait a few seconds.';
function userDriving() {
  const refusal = { code: 'browser_user_driving', message: USER_DRIVING_NOTE };
  // An unconfirmed gesture stays the stronger warning.
  observationRequired ??= refusal;
  return observationError(refusal);
}
const FILE_CHUNK_BYTES = 128 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const tools = [
  { name: 'list_pages', description: 'List tabs in the browser profile assigned to this mission.', inputSchema: schema() },
  { name: 'navigate_page', description: 'Navigate the active tab in the assigned browser profile.', inputSchema: schema({ url: str, type: { type: 'string', enum: ['url','back','forward','reload'] } }) },
  { name: 'new_page', description: 'Open a tab in the assigned profile.', inputSchema: schema({ url: str }) },
  { name: 'select_page', description: 'Select a tab returned by list_pages.', inputSchema: schema({ pageId: str }, ['pageId']) },
  { name: 'choose_navigation', description: 'Suggest a link or tab for an unclear destination. Send only short public captions from the current snapshot. Skip for known steps, forms and sensitive actions. A suggestion never clicks or grants approval. Check the target again before acting. On main decide yourself, on stopped halt.', inputSchema: schema({
    target: { type: 'string', maxLength: 80 },
    candidates: { type: 'array', minItems: 1, maxItems: 12, items: schema({
      uid: str, role: { type: 'string', enum: ['link', 'tab'] }, label: { type: 'string', maxLength: 80 },
    }, ['uid', 'role', 'label']) },
  }, ['target', 'candidates']) },
  { name: 'close_page', description: 'Close a tab in the assigned profile.', inputSchema: schema({ pageId: str }, ['pageId']) },
  { name: 'take_screenshot', description: 'See the currently displayed page in this profile.', inputSchema: schema() },
  { name: 'take_snapshot', description: 'Read page text and accessible elements. Filter by exact role and/or part of the name (case insensitive). Pass the last snapshotId as since with the same filters for a diff or fresh snapshot. For missing targets use take_screenshot.', inputSchema: schema({
    role: { type: 'string', minLength: 1, maxLength: 64 }, name: { type: 'string', minLength: 1, maxLength: 160 },
    limit: { type: 'integer', minimum: 1, maximum: 250 },
    since: { type: 'string', minLength: 1, maxLength: 128 },
  }) },
  { name: 'click', description: 'Click an element uid from take_snapshot, or page coordinates.', inputSchema: schema({ uid: str, x: num, y: num }) },
  { name: 'fill', description: 'Fill an editable field or select an option by snapshot uid.', inputSchema: schema({ uid: str, value: str }, ['uid','value']) },
  { name: 'press_key', description: 'Send a key (Enter, Tab, Escape, ArrowDown…) to the active page.', inputSchema: schema({ key: str }, ['key']) },
  { name: 'scroll_page', description: 'Scroll at a page location.', inputSchema: schema({ x: num, y: num, deltaX: num, deltaY: num }, ['deltaY']) },
  { name: 'evaluate_script', description: 'Run a JavaScript function in the active page of the assigned profile.', inputSchema: schema({ function: str }, ['function']) },
  { name: 'resize_page', description: 'Set the viewport size in CSS pixels.', inputSchema: schema({ width: num, height: num, mobile: { type: 'boolean' } }, ['width','height']) },
  { name: 'list_credentials', description: 'List saved login metadata in this mission profile, plus the values the user typed for this mission with secret_request and an origin (ids sr-…). Passwords and full usernames are never returned.', inputSchema: schema() },
  { name: 'fill_credential', description: 'Fill a saved login, or a value from secret_request (id sr-…: its password or one-time-code field only, the username is yours to fill), by ID only. The current page and form must have the exact origin; this does not submit the form. A once value is spent by the fill.', inputSchema: schema({ credentialId: str }, ['credentialId']) },
  { name: 'handle_dialog', description: 'Accept or dismiss a pending JavaScript dialog from list_pages; optionally answer a prompt. Site permission requests require the user.', inputSchema: schema({ dialogId: str, accept: { type: 'boolean' }, promptText: str }, ['dialogId','accept']) },
  { name: 'upload_file', description: 'Select files from the agent filesystem for a pending file chooser from list_pages. Open the site’s file picker first. Up to 100 MiB per file; multiple files require a multiple chooser.', inputSchema: schema({ chooserId: str, filePaths: { type: 'array', items: str, minItems: 1, maxItems: 20 } }, ['chooserId','filePaths']) },
  { name: 'hover', description: 'Hover an element uid from take_snapshot.', inputSchema: schema({ uid: str }, ['uid']) },
  { name: 'drag', description: 'Drag an element onto another one, both identified by snapshot uids.', inputSchema: schema({ from_uid: str, to_uid: str }, ['from_uid','to_uid']) },
  { name: 'fill_form', description: 'Fill several inputs, textareas or selects at once, identified by snapshot uids.', inputSchema: schema({ elements: { type: 'array', minItems: 1, maxItems: 50, items: schema({ uid: str, value: str }, ['uid','value']) } }, ['elements']) },
  RUN_SEQUENCE_TOOL,
  { name: 'wait_for', description: 'Wait on this tab for text (default), a URL substring, stable DOM, or a visible, enabled, gone or upload target (one uid or CSS selector). Upload needs a completed progress or status indicator. Times in ms, timeout defaults to 10000 and stableMs to 500.', inputSchema: schema({
    condition: { type: 'string', enum: ['text','visible','enabled','gone','url','stable','upload'] },
    uid: str, selector: { type: 'string', minLength: 1, maxLength: 1024 },
    text: { type: 'string', minLength: 1, maxLength: 4096 }, url: { type: 'string', minLength: 1, maxLength: 2048 },
    timeout: { type: 'integer', minimum: 1, maximum: 60000 }, stableMs: { type: 'integer', minimum: 50, maximum: 5000 },
  }) },
  { name: 'list_console_messages', description: 'List console messages, uncaught errors and browser warnings of the active page since it loaded. Reporting starts on the first debug call, which also replays what the page had already logged.', inputSchema: schema({ pageSize: num, pageIdx: num, types: { type: 'array', items: str } }) },
  { name: 'get_console_message', description: 'Get a console message by msgid from list_console_messages, with its arguments and stack.', inputSchema: schema({ msgid: num }, ['msgid']) },
  { name: 'list_network_requests', description: 'List network requests of the active page since it loaded (recorded from the first debug call; reload to capture the page load).', inputSchema: schema({ pageSize: num, pageIdx: num, resourceTypes: { type: 'array', items: { type: 'string', enum: ['document','stylesheet','image','media','font','script','texttrack','xhr','fetch','prefetch','eventsource','websocket','manifest','signedexchange','ping','cspviolationreport','preflight','other'] } } }) },
  { name: 'get_network_request', description: 'Get a request by reqid from list_network_requests: headers, status, timing and response body (text, up to 100 kB). Cookie, Set-Cookie and Authorization values are redacted.', inputSchema: schema({ reqid: num }, ['reqid']) },
  { name: 'emulate', description: 'Throttle the active page: network conditions and/or CPU slowdown (1 = none). The user sees the same throttled page.', inputSchema: schema({ networkConditions: { type: 'string', enum: ['No emulation','Offline','Slow 3G','Fast 3G','Slow 4G','Fast 4G'] }, cpuThrottlingRate: { type: 'number', minimum: 1, maximum: 20 } }) },
  { name: 'performance_start_trace', description: 'Start recording performance on the active page. With reload, reloads it first; with autoStop, returns the summary once loaded.', inputSchema: schema({ reload: { type: 'boolean' }, autoStop: { type: 'boolean' } }) },
  { name: 'performance_stop_trace', description: 'Stop the recording and return a summary: script, layout and style time, JS heap, navigation timing and Core Web Vitals (LCP, CLS, INP, long tasks). No raw trace file.', inputSchema: schema() },
  { name: 'download_file', description: 'Copy a completed download from list_pages to a new absolute file path on the agent filesystem. Existing files are never overwritten; browser host paths are not exposed.', inputSchema: schema({ downloadId: str, filePath: str }, ['downloadId','filePath']) },
];
/** The short descriptions of the compact catalogue (`mcp-compact.mjs`). */
const COMPACT = {
  list_pages: 'Tabs/dialogs/choosers/downloads',
  navigate_page: 'Navigate active tab',
  new_page: 'Open tab',
  select_page: 'Pick tab',
  choose_navigation: 'Suggest unclear public link. Recheck first',
  close_page: 'Close tab',
  take_screenshot: 'Capture page',
  take_snapshot: 'Text/uids, since for diff',
  click: 'Click uid or x,y',
  fill: 'Fill by uid',
  press_key: 'Key press',
  scroll_page: 'Scroll',
  evaluate_script: 'Run page JS',
  resize_page: 'Set viewport',
  list_credentials: 'Saved logins',
  fill_credential: 'Fill saved login by id',
  handle_dialog: 'Answer JS dialog',
  upload_file: 'File chooser',
  hover: 'Hover uid',
  drag: 'Drag uid to uid',
  fill_form: 'Fill [{uid,value}]',
  run_sequence: RUN_SEQUENCE_COMPACT,
  wait_for: 'Page condition',
  list_console_messages: 'Console log',
  get_console_message: 'Log entry',
  list_network_requests: 'Requests',
  get_network_request: 'One request',
  emulate: 'Throttle net/CPU',
  performance_start_trace: 'Start trace',
  performance_stop_trace: 'Stop trace',
  download_file: 'Save file',
};
/** Tools whose short description spells out their list items: the nested schema would not fit the budget. */
const COMPACT_SHALLOW = new Set(['fill_form', RUN_SEQUENCE_TOOL.name]);
function compactCatalogue() {
  return tools.map((tool) => {
    const short = compactTool(tool, COMPACT[tool.name], { shallow: COMPACT_SHALLOW.has(tool.name) });
    // The desktop checks the resource types: their list alone would cost a whole tool of the budget.
    if (tool.name === 'list_network_requests') short.inputSchema.properties.resourceTypes = { type: 'array', items: { type: 'string' } };
    return short;
  });
}
const listed = compactRequested() ? compactCatalogue() : tools;
// Copied from isGoogleSigninRejected in app/src/lib/google-signin.ts: `bin/` cannot import the
// app's sources, so a test holds the two rules equal.
const GOOGLE_ACCOUNTS_HOST = 'accounts.google.com';
const GOOGLE_SIGNIN_REJECTED_PATH = /^\/(?:v\d+\/)?signin(?:\/v\d+)?\/rejected\/?$/;
// Starting Sign in with Chrome is a human-only command: the agent can only hand it to the user.
const GOOGLE_SIGNIN_REJECTED_NOTE = 'Google refused this browser; ask the user to run Sign in with Chrome in the browser panel (its options menu). You cannot start it yourself: once the user says the sign-in is copied, take a new snapshot.';
function isGoogleSigninRejected(value) {
  if (typeof value !== 'string') return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  return url.protocol === 'https:' && url.hostname === GOOGLE_ACCOUNTS_HOST && GOOGLE_SIGNIN_REJECTED_PATH.test(url.pathname);
}
/** The page a navigate_page (browser status) or take_snapshot (evaluated page) result shows. */
function shownUrl(value) {
  if (typeof value?.result?.url === 'string') return value.result.url;
  if (Array.isArray(value?.tabs)) return value.tabs.find(tab => tab?.id === value.activeTabId)?.url;
  return undefined;
}
function agentNote(name, value) {
  if (name !== 'navigate_page' && name !== 'take_snapshot') return null;
  return isGoogleSigninRejected(shownUrl(value)) ? GOOGLE_SIGNIN_REJECTED_NOTE : null;
}
async function command(action, extra = {}, timing) {
  if (!token) throw new Error('A mission token is required. No fallback browser is permitted.');
  const { deadlineMs, budgetMs, signal } = requests.getStore();
  const remaining = deadlineMs === undefined ? budgetMs ?? COMMAND_TIMEOUT_MS : deadlineMs - Date.now();
  if (remaining <= 0 || signal.aborted) throw new Error(COMMAND_TIMEOUT_NOTE);
  const gesture = extra.operation === 'click' || extra.operation === 'drag' || extra.operation === 'fill'
    || extra.event?.type === 'click' || extra.event?.type === 'key';
  if (observationRequired && !['start', 'status', 'snapshot', 'screenshot', 'dialogRespond'].includes(action)) throw observationError(observationRequired);
  const observation = observationRequired;
  const started = timing && performance.now();
  let answered = false;
  try {
    // Only the reply may travel after the deadline, never a new command.
    const timeout = AbortSignal.timeout(remaining + (deadlineMs === undefined ? 0 : 1000));
    const response = await fetch(`${origin}/api/native-browser/mission/command`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`,
        ...(deadlineMs && { 'x-timon-deadline-ms': String(deadlineMs) }),
        ...(timing && { 'x-timon-click': timing.clickId }) },
      body: JSON.stringify({ ...extra, action }), signal: AbortSignal.any([signal, timeout]), redirect: 'error',
    });
    const body = await response.json();
    answered = response.ok ? Object.hasOwn(body, 'result') : response.status < 500 || body.code === 'browser_command_timeout';
    if (body.code === 'browser_result_unknown') throw unknownResult();
    if (body.code === 'browser_user_driving') throw userDriving();
    if (gesture && !answered) throw unknownResult();
    if (!response.ok) {
      throw Object.assign(new Error(body.error || `Browser request failed (${response.status}).`), typeof body.code === 'string' ? { code: body.code } : {});
    }
    if (body.result && observation === observationRequired && (action === 'snapshot' || action === 'screenshot')) observationRequired = undefined;
    return body.result;
  } catch (error) {
    if (gesture && !answered && error.code !== 'browser_result_unknown') throw unknownResult();
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new Error(COMMAND_TIMEOUT_NOTE);
    throw error;
  } finally {
    if (timing) timing.calls.push({ action, ms: performance.now() - started });
  }
}
function targetUid(uid) {
  if (typeof uid !== 'string' || !/^\d{1,14}$/.test(uid)) throw new Error('Use an element uid from take_snapshot.');
  return uid;
}
function click(args, timing) {
  if (args.uid !== undefined) return command('target', { operation: 'click', uid: targetUid(args.uid) }, timing);
  const { x, y } = args;
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('Supply a uid or valid coordinates.');
  return command('input', { event: { type:'click',x,y,natural:true } }, timing);
}
/** run_sequence: each step is the single tool's own call, under a budget cut from the sequence's. */
async function sequence(args) {
  const startedAt = Date.now();
  const plan = parseSequence(args);
  const { signal } = requests.getStore();
  const within = (limits, work) => requests.run({ signal, ...limits }, work);
  await within({ budgetMs: plan.timeoutMs }, () => command('start'));
  return runSequence(plan, {
    signal, startedAt, gestureBudgetMs: GESTURE_BUDGET_MS, timeoutNote: COMMAND_TIMEOUT_NOTE,
    status: (budgetMs) => within({ budgetMs }, () => command('status')),
    fill: (step, deadlineMs) => within({ deadlineMs }, () => fill(step.uid, step.value)),
    click: (step, deadlineMs) => within({ deadlineMs }, () => click(step)),
    wait: (wait, budgetMs) => within({ budgetMs }, () => command('wait', wait)),
    upload: (chooserId, filePaths, budgetMs) => within({ budgetMs }, () => uploadFiles({ chooserId, filePaths })),
  });
}
function fill(uid, value) {
  if (typeof value !== 'string' || value.length > 32_768) throw new Error('Supply a valid field value.');
  return command('target', { operation: 'fill', uid: targetUid(uid), value });
}
function opaqueId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new Error('Supply a valid identifier returned by this browser.');
  return value;
}
function localFilePath(value) {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) throw new Error('Supply an absolute path on the agent filesystem.');
  return value;
}
async function uploadFiles(args) {
  const chooserId = opaqueId(args.chooserId);
  if (!Array.isArray(args.filePaths) || !args.filePaths.length || args.filePaths.length > 20) throw new Error('Supply between 1 and 20 file paths.');
  const files = [];
  const uploadIds = [];
  try {
    // Check all selected local files before starting a remote upload. Paths
    // stay in this MCP process; the browser host receives a name and bytes.
    for (const value of args.filePaths) {
      const path = localFilePath(value);
      const handle = await open(path, 'r');
      files.push({ handle, name: basename(path), size: 0 });
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('Browser uploads require regular files of at most 100 MiB.');
      files.at(-1).size = info.size;
    }
    for (const file of files) {
      const started = await command('fileUploadBegin', { chooserId, name: file.name, size: file.size });
      const uploadId = opaqueId(started.uploadId);
      uploadIds.push(uploadId);
      let offset = 0;
      const bytes = Buffer.alloc(FILE_CHUNK_BYTES);
      while (offset < file.size) {
        const { bytesRead } = await file.handle.read(bytes, 0, Math.min(bytes.length, file.size - offset), offset);
        if (!bytesRead) throw new Error('The selected file changed during upload.');
        const next = await command('fileUploadChunk', { uploadId, offset, data: bytes.subarray(0, bytesRead).toString('base64') });
        offset += bytesRead;
        if (next.offset !== offset || next.uploadId !== uploadId) throw new Error('The browser returned an invalid upload offset.');
      }
    }
    return await command('fileUploadCommit', { chooserId, uploadIds });
  } catch (error) {
    if (uploadIds.length) await command('fileUploadCancel', { chooserId }).catch(() => {});
    throw error;
  } finally { await Promise.allSettled(files.map(file => file.handle.close())); }
}
async function downloadFile(args) {
  const downloadId = opaqueId(args.downloadId);
  const filePath = localFilePath(args.filePath);
  const file = await open(filePath, 'wx', 0o600);
  let complete = false;
  try {
    let offset = 0, size;
    while (true) {
      const chunk = await command('downloadRead', { downloadId, offset, length: FILE_CHUNK_BYTES });
      if (chunk.offset !== offset || !Number.isInteger(chunk.size) || chunk.size < 0 || chunk.size > MAX_FILE_BYTES
        || (size !== undefined && chunk.size !== size) || typeof chunk.data !== 'string'
        || chunk.data.length > Math.ceil(FILE_CHUNK_BYTES / 3) * 4) throw new Error('The browser returned an invalid download range.');
      const bytes = Buffer.from(chunk.data, 'base64');
      size = chunk.size;
      if (bytes.toString('base64') !== chunk.data || bytes.length > FILE_CHUNK_BYTES || offset + bytes.length > size
        || chunk.eof !== (offset + bytes.length === size) || (!bytes.length && !chunk.eof)) throw new Error('The browser returned an invalid download chunk.');
      await file.writeFile(bytes);
      offset += bytes.length;
      if (chunk.eof) { complete = true; return { downloadId, filePath, size }; }
    }
  } finally {
    await file.close();
    if (!complete) await unlink(filePath).catch(() => {});
  }
}
async function run(name, args, timing) {
  if (!tools.some(tool => tool.name === name)) throw new Error('Unknown browser tool.');
  if (name === 'choose_navigation') return command('chooseNavigation', { target: args.target, candidates: args.candidates });
  if (name === 'run_sequence') return sequence(args);
  await command('start', {}, timing);
  switch (name) {
    case 'list_pages': return command('status');
    case 'navigate_page': return command(['back','forward','reload'].includes(args.type) ? args.type : 'navigate', { url: args.url });
    case 'new_page': return command('newTab', { url: args.url || 'about:blank' });
    case 'select_page': return command('activateTab', { tabId: args.pageId });
    case 'close_page': return command('closeTab', { tabId: args.pageId });
    case 'take_screenshot': return { screenshot: await command('screenshot') };
    case 'take_snapshot': return command('snapshot', { role: args.role, name: args.name, limit: args.limit, since: args.since });
    case 'evaluate_script': return command('evaluate', { expression: `(${args.function})()` });
    case 'click': return click(args, timing);
    case 'fill': return fill(args.uid, args.value);
    case 'press_key': return command('input', { event:{type:'key',key:args.key} });
    case 'scroll_page': return command('input', { event:{type:'wheel',x:args.x ?? 100,y:args.y ?? 100,deltaX:args.deltaX ?? 0,deltaY:args.deltaY} });
    case 'resize_page': return command('resize', { width:args.width,height:args.height,mobile:args.mobile === true });
    case 'list_credentials': return command('listCredentials');
    case 'fill_credential': return command('fillCredential', { credentialId: opaqueId(args.credentialId) });
    case 'handle_dialog': {
      if (typeof args.accept !== 'boolean' || (args.promptText !== undefined && (typeof args.promptText !== 'string' || args.promptText.length > 32_768))) throw new Error('Supply a dialog acceptance flag and optional prompt text.');
      return command('dialogRespond', { dialogId: opaqueId(args.dialogId), accept: args.accept, promptText: args.promptText });
    }
    case 'hover': return command('target', { operation: 'hover', uid: targetUid(args.uid) });
    case 'drag': return command('target', { operation: 'drag', uid: targetUid(args.from_uid), toUid: targetUid(args.to_uid) });
    case 'fill_form': {
      if (!Array.isArray(args.elements) || !args.elements.length || args.elements.length > 50) throw new Error('Supply between 1 and 50 elements.');
      // Each field is its own gesture: one deadline for the whole form would leave late fields no time.
      const { signal } = requests.getStore();
      for (const { uid, value } of args.elements) await requests.run({ signal, deadlineMs: Date.now() + GESTURE_BUDGET_MS }, () => fill(uid, value));
      return { filled: args.elements.length };
    }
    case 'wait_for': {
      const { condition = 'text', uid, selector, text, url, timeout, stableMs } = args;
      return command('wait', { condition, uid, selector, text, url, timeout, stableMs });
    }
    case 'list_console_messages': return command('consoleList', { pageSize: args.pageSize, pageIdx: args.pageIdx, types: args.types });
    case 'get_console_message': return command('consoleGet', { msgid: args.msgid });
    case 'list_network_requests': return command('networkList', { pageSize: args.pageSize, pageIdx: args.pageIdx, resourceTypes: args.resourceTypes });
    case 'get_network_request': return command('networkGet', { reqid: args.reqid });
    case 'emulate': return command('emulate', { networkConditions: args.networkConditions, cpuThrottlingRate: args.cpuThrottlingRate });
    case 'performance_start_trace': return command('performanceStart', { reload: args.reload === true, autoStop: args.autoStop === true });
    case 'performance_stop_trace': return command('performanceStop');
    case 'upload_file': return uploadFiles(args);
    case 'download_file': return downloadFile(args);
  }
}
const send = value => process.stdout.write(JSON.stringify(value)+'\n');
const lines = readline.createInterface({input:process.stdin});
lines.once('close', () => { for (const controller of active.values()) controller.abort(); });
lines.on('line', async line => {
  let msg;
  try { msg=JSON.parse(line); } catch { return; }
  if (msg?.method === 'notifications/cancelled') {
    active.get(msg.params?.requestId)?.abort();
    return;
  }
  if (msg?.id === undefined || active.has(msg.id)) return;
  const timing = process.env.TIMON_BROWSER_CLICK_TIMING === '1' && msg.method === 'tools/call' && msg.params?.name === 'click'
    ? { clickId: randomUUID(), layer: 'mcp', calls: [] } : undefined;
  const started = timing && performance.now();
  let ok = false;
  // A cancelled wait gets no reply at all, as MCP asks for cancelled requests.
  let silentOnCancel;
  try {
    let result;
    if (msg.method === 'initialize') result={protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'timon-browser',version:'1.0.0'}};
    else if (msg.method === 'ping') result={};
    else if (msg.method === 'tools/list') result={tools:listed};
    else if (msg.method === 'tools/call') {
      const controller = new AbortController();
      active.set(msg.id, controller);
      const name = msg.params?.name;
      const args = msg.params?.arguments ?? {};
      const deadlineMs = ['click', 'hover', 'drag', 'fill', 'press_key'].includes(name) ? Date.now() + GESTURE_BUDGET_MS : undefined;
      let budgetMs;
      if (name === 'wait_for') {
        const timeout = args.timeout === undefined ? 10000 : args.timeout;
        if (!Number.isInteger(timeout) || timeout < 1 || timeout > 60000) throw new Error('Supply a timeout of 1 to 60000 ms.');
        silentOnCancel = controller.signal;
        // Bound startup too, leaving time for the provider and daemon to report a condition timeout.
        budgetMs = timeout + 5000;
      }
      const value = await requests.run({ signal: controller.signal, deadlineMs, budgetMs }, () => run(name, args, timing));
      if (silentOnCancel?.aborted) return;
      result={content:value?.screenshot
        ? [{type:'image',data:value.screenshot.data,mimeType:value.screenshot.mimeType}]
        : [{type:'text',text:JSON.stringify(value)}]};
      const note=agentNote(msg.params?.name,value);
      if (note) result.content.push({type:'text',text:note});
    } else return send({jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'Method not found'}});
    send({jsonrpc:'2.0',id:msg.id,result});
    ok = true;
  } catch(error) {
    if (silentOnCancel?.aborted) return;
    const outcome = { browser_result_unknown: 'unknown', browser_user_driving: 'refused' }[error.code];
    const structuredContent = outcome ? { code: error.code, outcome, requiresObservation: true, message: error.message } : undefined;
    send({jsonrpc:'2.0',id:msg.id,result:{isError:true,structuredContent,
      content:[{type:'text',text:structuredContent ? JSON.stringify(structuredContent) : error.message}]}});
  }
  finally {
    active.delete(msg.id);
    if (timing) console.error(JSON.stringify({ ...timing, ok, ms: performance.now() - started }));
  }
});
