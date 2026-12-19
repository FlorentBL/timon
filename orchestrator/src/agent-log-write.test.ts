import './test-home.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { rotatedLogPath } from './agent-log.js';
import { agentDir, agentLog, agentMemoryDir } from './paths.js';
import { setRedactionSource } from './secrets/redact.js';

process.env.TIMON_AGENT_LOG_MAX_MB = '1';
const { appendAgentLog } = await import('./agent.js');

test('writes in order without calling mkdirSync when the memory directory exists', (t) => {
  const agent = 'log.nominal';
  fs.mkdirSync(agentMemoryDir(agent), { recursive: true });
  const mkdir = t.mock.method(fs, 'mkdirSync');
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  appendAgentLog(agent, { i: 1 });
  appendAgentLog(agent, { i: 2 });

  assert.equal(fs.readFileSync(agentLog(agent), 'utf8'), '{"i":1}\n{"i":2}\n');
  assert.equal(mkdir.mock.callCount(), 0);
});

test('recreates the memory directory on first write and after the agent directory is removed', () => {
  const agent = 'log.recreate';
  assert.equal(fs.existsSync(agentDir(agent)), false);

  appendAgentLog(agent, { i: 1 });
  assert.equal(fs.readFileSync(agentLog(agent), 'utf8'), '{"i":1}\n');

  fs.rmSync(agentDir(agent), { recursive: true });
  appendAgentLog(agent, { i: 2 });
  assert.equal(fs.readFileSync(agentLog(agent), 'utf8'), '{"i":2}\n');
});

test('rotates at the configured cap and masks nested values in both files', (t) => {
  const agent = 'log.rotate';
  const file = agentLog(agent);
  const secret = 'fixture-token-for-agent-log';
  const previous = setRedactionSource(() => [secret]);
  t.after(() => { setRedactionSource(previous); });

  const padding = 'x'.repeat(600 * 1024);
  appendAgentLog(agent, { i: 1, payload: { text: `${secret} ${padding}` } });
  appendAgentLog(agent, { i: 2, payload: { text: `${secret} ${padding}` } });

  assert.equal(fs.readFileSync(rotatedLogPath(file), 'utf8'), JSON.stringify({ i: 1, payload: { text: `*** ${padding}` } }) + '\n');
  assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify({ i: 2, payload: { text: `*** ${padding}` } }) + '\n');
});

test('retries ENOENT only once and warns once per agent until a successful write', (t) => {
  const missing = 'log.missing';
  const full = 'log.full';
  fs.mkdirSync(agentMemoryDir(full), { recursive: true });
  const realAppend = fs.appendFileSync;
  let diskFull = true;
  const append = t.mock.method(fs, 'appendFileSync', (...args: Parameters<typeof realAppend>) => {
    const [file] = args;
    if (file === agentLog(missing)) throw Object.assign(new Error('missing directory'), { code: 'ENOENT' });
    if (file === agentLog(full) && diskFull) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    return realAppend(...args);
  });
  const mkdir = t.mock.method(fs, 'mkdirSync');
  const warn = t.mock.method(console, 'warn', () => {});
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  appendAgentLog(missing, { i: 1 });
  assert.equal(append.mock.callCount(), 2);
  assert.deepEqual(mkdir.mock.calls.map((call) => call.arguments), [[agentMemoryDir(missing), { recursive: true }]]);

  appendAgentLog(full, { i: 1 });
  appendAgentLog(full, { i: 2 });
  assert.equal(append.mock.callCount(), 4);
  assert.equal(mkdir.mock.callCount(), 1);
  assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [
    [`[memory] ${missing}: log.jsonl not written: missing directory`],
    [`[memory] ${full}: log.jsonl not written: disk full`],
  ]);

  diskFull = false;
  appendAgentLog(full, { i: 3 });
  assert.equal(fs.readFileSync(agentLog(full), 'utf8'), '{"i":3}\n');
  diskFull = true;
  appendAgentLog(full, { i: 4 });
  assert.deepEqual(warn.mock.calls[2]?.arguments, [`[memory] ${full}: log.jsonl not written: disk full`]);
  assert.equal(warn.mock.callCount(), 3);
});
