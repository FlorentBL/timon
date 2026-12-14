/**
 * `--help` / `-h` after a subcommand prints that subcommand's usage and
 * writes nothing. Subcommands that join their arguments into text used to
 * record the flag itself: an idea "--help", a mission started with "--help",
 * a project whose slug is "--help".
 *
 * HTTP witness on `127.0.0.1:0`, never the daemon of the machine: every
 * request the CLI makes is recorded, and a help run must make none.
 */
import { mkdtempSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-cli-help-flag-test-'));

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));
const { dropEndOfOptions, helpRequested, usageFor } = await import('../bin/cli-help.mjs');

type Run = { code: number | null; stdout: string; stderr: string; seen: string[]; bodies: string[] };

function run(args: string[], answer: unknown = {}): Promise<Run> {
  const seen: string[] = [];
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    let body = '';
    req.on('data', (c: Buffer | string) => { body += String(c); });
    req.on('end', () => {
      bodies.push(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer));
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      const env = { ...process.env, TIMON_API: `http://127.0.0.1:${port}`, TIMON_RESOURCE_GUARD_ENABLED: '0' };
      delete env.TIMON_API_TOKEN;
      delete env.TIMON_MISSION_ID;
      const child = spawn(process.execPath, [TIMON, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer | string) => { stdout += String(c); });
      child.stderr.on('data', (c: Buffer | string) => { stderr += String(c); });
      child.on('error', reject);
      child.on('close', (code) => server.close(() => resolve({ code, stdout, stderr, seen, bodies })));
    });
  });
}

// Each one writes something when run for real.
const WRITERS: Array<{ args: string[]; usage: string }> = [
  { args: ['project-todo', 'add', '--help'], usage: 'timon project-todo add <text...>' },
  { args: ['project-todo', 'update', '41', '-h'], usage: 'timon project-todo update <id>' },
  { args: ['todo-later', 'add', '--help'], usage: 'timon project-todo add <text...>' },
  { args: ['spawn', 'some-agent', '--help'], usage: 'timon spawn <agent> <input...>' },
  { args: ['send', 'm-1', '--help'], usage: 'timon send <mission_id>' },
  { args: ['steer', 'm-1', '-h'], usage: 'timon steer <mission_id>' },
  { args: ['msg', 'send', 'someone', '--help'], usage: 'timon msg send <to_agent>' },
  { args: ['msg', 'reply', 'x', '--help'], usage: 'timon msg reply <message_id>' },
  { args: ['memory', 'rule', 'add', '--help'], usage: 'timon memory rule add <text…>' },
  { args: ['notify', 'report', '--help'], usage: 'timon notify report' },
  { args: ['task', 'create', '--agent', 'a', '--help'], usage: 'timon task create --title TEXT' },
  { args: ['project', 'create', '--help'], usage: 'timon project create <slug>' },
  { args: ['project', 'update', '-h'], usage: 'timon project update <slug>' },
];

for (const { args, usage } of WRITERS) {
  test(`timon ${args.join(' ')} prints its usage and calls nothing`, async () => {
    const r = await run(args);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.seen, []);
    assert.ok(r.stdout.includes(usage), r.stdout);
  });
}

test('the usage of a subcommand is narrowed to that subcommand', async () => {
  const r = await run(['project-todo', 'add', '--help']);
  assert.ok(r.stdout.includes('timon project-todo add'), r.stdout);
  assert.ok(!r.stdout.includes('timon project-todo rm'), r.stdout);
  assert.ok(!r.stdout.includes('timon spawn'), r.stdout);
});

test('a command the help does not list prints the full help, still without a call', async () => {
  const r = await run(['git-credential', 'get', '--help']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.seen, []);
  assert.ok(r.stdout.includes('timon — Timon control plane CLI'), r.stdout);
});

test('after --, --help is text and is recorded as such', async () => {
  const r = await run(['project-todo', 'add', '--', '--help'], { todo: { id: 1, text: '--help' } });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.seen, ['POST /api/project-todo']);
  assert.equal(JSON.parse(r.bodies[0] ?? '{}').text, '--help');
});

test('helpRequested only sees a flag of its own, before --', () => {
  assert.equal(helpRequested(['add', '--help']), true);
  assert.equal(helpRequested(['add', '-h']), true);
  assert.equal(helpRequested(['add', 'see --help for more']), false);
  assert.equal(helpRequested(['add', '--', '--help']), false);
  assert.equal(helpRequested(['add', '--helpful']), false);
});

test('dropEndOfOptions removes only the first --', () => {
  assert.deepEqual(dropEndOfOptions(['add', '--', '--help', '--']), ['add', '--help', '--']);
  assert.deepEqual(dropEndOfOptions(['add', 'x']), ['add', 'x']);
});

test('usageFor keeps the indented lines of a block and stops at a blank line or a title', () => {
  const text = [
    'Things:',
    '  timon thing add <x> [--a]',
    '             [--b]',
    '  timon thing rm <id>',
    '',
    'Other:',
    '  timon other',
  ].join('\n');
  assert.equal(usageFor(text, 'thing', 'add'), '  timon thing add <x> [--a]\n             [--b]');
  assert.equal(usageFor(text, 'thing', 'nope'), '  timon thing add <x> [--a]\n             [--b]\n  timon thing rm <id>');
  assert.equal(usageFor(text, 'missing', undefined), '');
});
