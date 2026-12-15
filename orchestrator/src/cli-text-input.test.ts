/**
 * `timon spawn|send|steer --input-file|--input-stdin` and `task create|update
 * --description-file`. On Windows, `timon.cmd` runs through cmd.exe, which
 * ends the command line at the first line break: a multi-line input given as
 * an argument reached the mission cut after its first line, and every argument
 * after it was gone. From cmd.exe or PowerShell, the text comes from a file or
 * a pipe instead, and must arrive whole.
 *
 * HTTP witness on `127.0.0.1:0`, never the daemon of the machine.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-cli-text-input-test-'));
const files = mkdtempSync(join(tmpdir(), 'timon-cli-text-input-files-'));

const TIMON = fileURLToPath(new URL('../bin/timon', import.meta.url));
// french-ok: one accented letter proves the UTF-8 and UTF-16 decoding keeps non-ASCII text intact.
const TEXT = 'Task:\nContent: line two\nlast line — é';

type Seen = { method: string; url: string; body: Record<string, unknown> };
type Run = { code: number | null; stdout: string; stderr: string; seen: Seen[] };

function run(args: string[], stdin?: Buffer): Promise<Run> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: req.method ?? '', url: req.url ?? '', body: raw ? JSON.parse(raw) as Record<string, unknown> : {} });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ mission_id: 'm-1', ok: true, method: 'live', task: { id: 't-1' } }));
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      const env = { ...process.env, TIMON_API: `http://127.0.0.1:${port}`, TIMON_RESOURCE_GUARD_ENABLED: '0' };
      delete env.TIMON_API_TOKEN;
      // Inside a mission, spawn takes the delegate route: not the one under test.
      delete env.TIMON_MISSION_ID;
      delete env.TIMON_TRACE_ID;
      const child = spawn(process.execPath, [TIMON, ...args], { env, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c: Buffer | string) => { stdout += String(c); });
      child.stderr.on('data', (c: Buffer | string) => { stderr += String(c); });
      child.on('error', reject);
      child.on('close', (code) => server.close(() => resolve({ code, stdout, stderr, seen })));
      child.stdin.end(stdin ?? '');
    });
  });
}

test('spawn --input-file sends the whole multi-line text, from a UTF-16 file Windows PowerShell wrote', async () => {
  const file = join(files, 'utf16.txt');
  const crlf = TEXT.replaceAll('\n', '\r\n');
  writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${crlf}\r\n`, 'utf16le')]));
  const r = await run(['spawn', 'coder', '--input-file', file, '--title', 'Short']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.seen.map((s) => `${s.method} ${s.url}`), ['POST /api/missions']);
  assert.equal(r.seen[0]?.body.agent, 'coder');
  assert.equal(r.seen[0]?.body.title, 'Short');
  assert.equal(r.seen[0]?.body.input, crlf);
});

test('send --input-stdin reads the pipe, without the BOM Notepad leaves', async () => {
  const r = await run(['send', 'm-1', '--input-stdin'], Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(TEXT)]));
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.seen.map((s) => `${s.method} ${s.url}`), ['POST /api/agents/m-1/send']);
  assert.equal(r.seen[0]?.body.input, `${TEXT}\n`);
});

test('steer --input-file reaches the steer route whole', async () => {
  const file = join(files, 'utf8.txt');
  writeFileSync(file, TEXT);
  const r = await run(['steer', '--input-file', file, 'm-1', '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.seen.map((s) => `${s.method} ${s.url}`), ['POST /api/missions/m-1/steer']);
  assert.equal(r.seen[0]?.body.input, TEXT);
});

test('the input given twice is refused before any request', async () => {
  const file = join(files, 'twice.txt');
  writeFileSync(file, TEXT);
  for (const args of [
    ['spawn', 'coder', 'some words', '--input-file', file],
    ['send', 'm-1', '--input-file', file, '--input-stdin'],
  ]) {
    const r = await run(args, Buffer.from(TEXT));
    assert.equal(r.code, 64, args.join(' '));
    assert.match(r.stderr, /give the input once/);
    assert.deepEqual(r.seen, []);
  }
});

test('the words still work as before', async () => {
  const r = await run(['spawn', 'coder', 'do', 'the', 'thing']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.seen[0]?.body.input, 'do the thing');
});

test('task create and task update take a multi-line description from a file', async () => {
  const file = join(files, 'description.txt');
  writeFileSync(file, `${TEXT}\n`);
  const created = await run(['task', 'create', '--title', 'T', '--agent', 'coder', '--description-file', file]);
  assert.equal(created.code, 0, created.stderr);
  assert.deepEqual(created.seen.map((s) => `${s.method} ${s.url}`), ['POST /api/tasks']);
  assert.equal(created.seen[0]?.body.description, TEXT);
  const updated = await run(['task', 'update', 't-1', '--description-file', file]);
  assert.equal(updated.code, 0, updated.stderr);
  assert.equal(updated.seen.at(-1)?.body.description, TEXT);
  const both = await run(['task', 'create', '--title', 'T', '--agent', 'coder', '--description', 'x', '--description-file', file]);
  assert.equal(both.code, 64);
  assert.deepEqual(both.seen, []);
});
