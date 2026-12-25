/**
 * Stands in for `codex app-server`: JSON-RPC lines on stdio, a behaviour chosen
 * by the first argument, and every message received written to the file named
 * by the second.
 */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [scenario, log] = process.argv.slice(2);
const record = (entry) => appendFileSync(log, `${JSON.stringify(entry)}\n`);
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method, params) => send({ method, params });

const home = process.env.CODEX_HOME;
record({
  boot: {
    pid: process.pid,
    env: Object.keys(process.env),
    home,
    cwd: process.cwd(),
    config: existsSync(join(home, 'config.toml')),
    auth: existsSync(join(home, 'auth.json')),
  },
});

if (scenario === 'stubborn') {
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1_000);
}

/** What the CLI does when it refreshes the sign-in: a new file renamed over it. */
function refreshAuth() {
  const file = join(home, 'auth.json');
  const auth = JSON.parse(readFileSync(file, 'utf8'));
  auth.tokens.access_token = 'refreshed';
  auth.last_refresh = '2030-01-01T00:00:00Z';
  writeFileSync(`${file}.tmp`, JSON.stringify(auth));
  renameSync(`${file}.tmp`, file);
}

function afterAnswer() {
  const threadId = 't1';
  if (scenario === 'delegates') {
    notify('turn/started', { threadId, turn: { id: 'turn-1' } });
    notify('thread/realtime/itemAdded', {
      threadId, item: { type: 'handoff_request', handoff_id: 'h1', input_transcript: 'run the tests' },
    });
    notify('thread/realtime/item/completed', {
      threadId, item: { type: 'turnInputAccepted', handoffId: 'h1', input: '<input>run the tests</input>' },
    });
    notify('thread/realtime/item/completed', {
      threadId, item: { type: 'turnInputAccepted', handoffId: 'h2', input: '<input>a &lt;b&gt;</input>' },
    });
    notify('thread/realtime/itemAdded', { threadId, item: { type: 'somethingNew', secret: 'never logged' } });
    send({ id: 900, method: 'execCommandApproval', params: {} });
  }
  if (scenario === 'refresh') refreshAuth();
  if (scenario === 'dies') setTimeout(() => process.exit(1), 30);
  if (scenario === 'closes') notify('thread/realtime/closed', { threadId, reason: 'usage limit reached' });
}

function handle(message) {
  record({ message });
  const { id, method, params } = message;
  if (id === undefined || method === undefined) return;
  const ok = (result) => send({ id, result });
  switch (method) {
    case 'initialize':
      ok({ userAgent: 'fake' });
      return;
    case 'account/read':
      ok({ account: scenario === 'apikey' ? { type: 'apiKey' } : { type: 'chatgpt', email: null } });
      return;
    case 'thread/start':
      ok({ thread: { id: 't1' } });
      return;
    case 'thread/realtime/start':
      if (scenario === 'usage') { send({ id, error: { code: -32603, message: 'You have hit your usage limit' } }); return; }
      if (scenario === 'incompatible') { send({ id, error: { code: -32600, message: 'Invalid request: unknown variant `v3`' } }); return; }
      ok({});
      if (scenario === 'refused') { notify('thread/realtime/error', { threadId: 't1', message: 'HTTP 403 Forbidden' }); return; }
      if (scenario === 'silent') return;
      notify('thread/realtime/started', { threadId: 't1', realtimeSessionId: 's1', version: 'v3' });
      notify('thread/realtime/sdp', { threadId: 't1', sdp: `v=0 answer to ${params.transport.sdp}` });
      setTimeout(afterAnswer, 10);
      return;
    default:
      ok({});
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
    handle(JSON.parse(buffer.slice(0, at)));
    buffer = buffer.slice(at + 1);
  }
});
process.stdin.on('end', () => { if (scenario !== 'stubborn') process.exit(0); });
