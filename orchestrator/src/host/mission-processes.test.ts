/**
 * `mission-processes` (TODO #565): what may be signalled is checked on fixed
 * seams first — every refusal before the one case that ends a process — then
 * end to end on the real OS (Linux and macOS) with a CLI, its detached
 * grandchild and an owner daemon that dies.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-mission-processes-'));
const {
  endRecordedMissionProcesses, missionProcessDir, parseMissionProcessRecord, parseProcStartTime,
  processIdentity, recordMissionProcess, sweepOpsFor, trackMissionProcess, windowsProcessIdentities,
} = await import('./mission-processes.js');
const { getHost } = await import('./index.js');
type SweepOps = import('./mission-processes.js').SweepOps;
type ProcessEntry = import('./process-tree.js').ProcessEntry;

const OWNER = 900;
const record = (pid: number, extra: Record<string, unknown> = {}) => ({
  pid, missionId: `m-${pid}`, identity: `id-${pid}`, owner: OWNER, ownerIdentity: 'daemon-a', recordedAt: 1, ...extra,
});

function freshDir(): string {
  return mkdtempSync(join(tmpdir(), 'timon-mission-records-'));
}

/** A fake OS: `ids` is who answers under which pid now, `table` the process list. */
function fakeOps({ ids = {}, table: initial = [], ...over }: Partial<SweepOps> & { ids?: Record<number, string>; table?: ProcessEntry[] } = {}) {
  const signals: [number, NodeJS.Signals][] = [];
  const trees: number[] = [];
  let table = initial;
  const ops: SweepOps = {
    platform: 'linux',
    identity: async (pid) => ids[pid] ?? null,
    table: async () => table,
    signal: (pid, signal) => {
      signals.push([pid, signal]);
      // Everything signalled goes away unless told otherwise.
      if (signal === 'SIGKILL' || !stubborn.has(pid)) table = table.filter((p) => p.pid !== pid);
    },
    endTree: async (pid) => { trees.push(pid); },
    wait: async () => {},
    now: () => 1_000_000,
    self: [7, 8],
    graceMs: 1_000,
    ...over,
  };
  const stubborn = new Set<number>();
  return { ops, signals, trees, stubborn, setTable: (t: ProcessEntry[]) => { table = t; } };
}

const put = (dir: string, name: string, body: unknown) =>
  writeFileSync(join(dir, name), typeof body === 'string' ? body : JSON.stringify(body));

test('parseProcStartTime reads field 22, whatever comm holds', () => {
  const tail = 'S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 424242 99';
  assert.equal(parseProcStartTime(`55 (a (b) c) ${tail}`), '424242');
  assert.equal(parseProcStartTime('55 (node) S 1'), null);
  assert.equal(parseProcStartTime('garbage'), null);
});

test('parseMissionProcessRecord refuses every record it could not act on safely', () => {
  const ok = JSON.stringify(record(4242));
  assert.deepEqual(parseMissionProcessRecord('4242.json', ok), record(4242));
  // The file name must be the pid it holds: no record speaks for another file.
  assert.equal(parseMissionProcessRecord('4243.json', ok), null);
  assert.equal(parseMissionProcessRecord('4242.txt', ok), null);
  assert.equal(parseMissionProcessRecord('../4242.json', ok), null);
  // `kill(0)`, `kill(-n)` reach whole groups; 1 is init.
  for (const pid of [0, 1, -4242, 1.5]) {
    assert.equal(parseMissionProcessRecord(`${pid}.json`, JSON.stringify(record(pid))), null, `pid ${pid}`);
  }
  assert.equal(parseMissionProcessRecord('4242.json', JSON.stringify(record(4242, { identity: '' }))), null);
  assert.equal(parseMissionProcessRecord('4242.json', JSON.stringify(record(4242, { identity: 'x'.repeat(201) }))), null);
  assert.equal(parseMissionProcessRecord('4242.json', JSON.stringify(record(4242, { owner: 4242 }))), null);
  assert.equal(parseMissionProcessRecord('4242.json', JSON.stringify(record(4242, { owner: -1 }))), null);
  assert.equal(parseMissionProcessRecord('4242.json', JSON.stringify(record(4242, { ownerIdentity: 3 }))), null);
  assert.equal(parseMissionProcessRecord('4242.json', '{not json'), null);
  assert.equal(parseMissionProcessRecord('4242.json', 'null'), null);
});

test('the sweep signals nothing a record cannot vouch for, and drops those records', async () => {
  const dir = freshDir();
  put(dir, '100.json', record(100));                          // pid now someone else
  put(dir, '101.json', record(101));                          // gone
  put(dir, '102.json', '{broken');                             // malformed
  put(dir, '103.json', record(104));                          // name and content disagree
  put(dir, '1.json', record(1));                              // init
  put(dir, '7.json', record(7, { identity: 'me' }));         // the caller itself
  put(dir, 'notes.txt', 'hello');
  const { ops, signals, trees } = fakeOps({ ids: { 100: 'stranger', 7: 'me', 104: 'id-104', 1: 'id-1' } });
  const result = await endRecordedMissionProcesses(dir, ops);
  assert.deepEqual(signals, []);
  assert.deepEqual(trees, []);
  assert.deepEqual(result, { ended: [], dropped: 7, kept: 0 });
  assert.deepEqual(readdirSync(dir), []);
});

test('the records of a daemon still alive are left alone, even when it is the caller', async () => {
  const dir = freshDir();
  put(dir, '100.json', record(100));
  const { ops, signals } = fakeOps({ ids: { [OWNER]: 'daemon-a', 100: 'id-100' } });
  assert.deepEqual(await endRecordedMissionProcesses(dir, ops), { ended: [], dropped: 0, kept: 1 });
  assert.deepEqual(signals, []);
  assert.deepEqual(readdirSync(dir), ['100.json']);
  // Its pid recycled by another program: the daemon is dead, its CLI is not.
  const after = fakeOps({ ids: { [OWNER]: 'some-shell', 100: 'id-100' }, table: [{ pid: 100, ppid: 1, name: 'claude' }] });
  assert.deepEqual((await endRecordedMissionProcesses(dir, after.ops)).ended, [100]);
});

test('a CLI still alive under its identity goes with its whole tree, SIGKILL for the stubborn', async () => {
  const dir = freshDir();
  put(dir, '100.json', record(100));
  const table = [
    { pid: 100, ppid: 1, name: 'claude' },
    { pid: 101, ppid: 100, name: 'npm' },
    { pid: 102, ppid: 101, name: 'chrome' },   // started in its own group: no group signal reaches it
    { pid: 7, ppid: 100, name: 'node' },        // never the caller, whatever hangs where
    { pid: 300, ppid: 1, name: 'unrelated' },
  ];
  const fake = fakeOps({ ids: { 100: 'id-100' }, table });
  fake.stubborn.add(100).add(102);
  const result = await endRecordedMissionProcesses(dir, fake.ops);
  assert.deepEqual(result, { ended: [100], dropped: 0, kept: 0 });
  assert.deepEqual(fake.signals, [
    [100, 'SIGTERM'], [101, 'SIGTERM'], [102, 'SIGTERM'],
    [100, 'SIGKILL'], [102, 'SIGKILL'],
  ]);
});

test('after the grace, a pid that changed hands is not killed', async () => {
  const dir = freshDir();
  put(dir, '100.json', record(100));
  const ids: Record<number, string> = { 100: 'id-100' };
  const fake = fakeOps({ ids, table: [{ pid: 100, ppid: 1, name: 'claude' }, { pid: 101, ppid: 100, name: 'npm' }] });
  fake.stubborn.add(100).add(101);
  fake.ops.wait = async () => {
    ids[100] = 'someone-else';
    fake.setTable([{ pid: 100, ppid: 1, name: 'claude' }, { pid: 101, ppid: 1, name: 'bash' }]);
  };
  await endRecordedMissionProcesses(dir, fake.ops);
  assert.deepEqual(fake.signals, [[100, 'SIGTERM'], [101, 'SIGTERM']]);
});

test('Windows ends the recorded tree with taskkill and sends no POSIX signal', async () => {
  const dir = freshDir();
  put(dir, '100.json', record(100));
  const fake = fakeOps({ platform: 'win32', ids: { 100: 'id-100' } });
  assert.deepEqual((await endRecordedMissionProcesses(dir, fake.ops)).ended, [100]);
  assert.deepEqual(fake.trees, [100]);
  assert.deepEqual(fake.signals, []);
});

/**
 * One table of Windows records, every decision the sweep can take on one: the
 * batched identity query must give exactly the decisions the per-pid one does.
 */
function windowsTable(): { dir: string; ids: Record<number, string> } {
  const dir = freshDir();
  put(dir, '100.json', record(100));                                          // alive and ours: ended
  put(dir, '101.json', record(101));                                          // gone
  put(dir, '102.json', record(102));                                          // pid reused by another program
  put(dir, '103.json', record(103, { owner: 950, ownerIdentity: 'daemon-b' })); // another living daemon's (another user's)
  put(dir, '104.json', record(104));                                          // a process the query cannot read
  put(dir, '105.json', record(105, { owner: 951, ownerIdentity: 'daemon-c' })); // its daemon's pid reused: owner dead
  put(dir, '7.json', record(7, { identity: 'me' }));                         // the caller itself
  put(dir, '106.json', '{broken');                                             // malformed
  return { dir, ids: { 100: 'id-100', 102: 'stranger', 103: 'id-103', 950: 'daemon-b', 105: 'id-105', 951: 'some-shell', 7: 'me' } };
}
const WINDOWS_DECISIONS = { ended: [100, 105], dropped: 5, kept: 1 };

test('Windows, one identity query per pid: the decisions of every kind of record', async () => {
  const { dir, ids } = windowsTable();
  const asked: number[] = [];
  const fake = fakeOps({ platform: 'win32', identity: async (pid) => { asked.push(pid); return ids[pid] ?? null; } });
  const result = await endRecordedMissionProcesses(dir, fake.ops);
  assert.deepEqual({ ...result, ended: [...result.ended].sort() }, WINDOWS_DECISIONS);
  assert.deepEqual([...fake.trees].sort(), [100, 105]);
  assert.deepEqual(readdirSync(dir), ['103.json']);
  // Owner then process for each record whose daemon is gone (2 × 5), the owner
  // alone for the kept one and the caller's own, nothing for the malformed one.
  assert.equal(asked.length, 12);
});

test('Windows, one batched identity query: the very same decisions, one query in all', async () => {
  const { dir, ids } = windowsTable();
  const batches: number[][] = [];
  const fake = fakeOps({
    platform: 'win32',
    identity: async () => { throw new Error('must not query one pid at a time'); },
    identities: async (pids) => { batches.push(pids); return new Map(pids.map((pid) => [pid, ids[pid] ?? null])); },
  });
  const result = await endRecordedMissionProcesses(dir, fake.ops);
  assert.deepEqual({ ...result, ended: [...result.ended].sort() }, WINDOWS_DECISIONS);
  assert.deepEqual([...fake.trees].sort(), [100, 105]);
  assert.deepEqual(readdirSync(dir), ['103.json']);
  assert.equal(batches.length, 1);
  assert.deepEqual([...batches[0]!].sort((a, b) => a - b), [7, 100, 101, 102, 103, 104, 105, 900, 950, 951]);
});

test('Windows, a batched query that fails ends nothing and forgets nothing', async () => {
  for (const identities of [
    async (): Promise<Map<number, string | null>> => { throw new Error('timed out'); },
    async (): Promise<Map<number, string | null>> => new Map(),
  ]) {
    const { dir } = windowsTable();
    const fake = fakeOps({ platform: 'win32', identity: async () => { throw new Error('must not query one pid at a time'); }, identities });
    const result = await endRecordedMissionProcesses(dir, fake.ops);
    // Every record is kept for the next sweep; only the malformed one, which
    // no identity could ever make actionable, goes.
    assert.deepEqual(result, { ended: [], dropped: 1, kept: 7 });
    assert.deepEqual(fake.trees, []);
    assert.deepEqual(readdirSync(dir).sort(), ['100.json', '101.json', '102.json', '103.json', '104.json', '105.json', '7.json']);
  }
});

test('Windows, a batched query that read only part of the pids keeps the records it could not decide', async () => {
  const dir = freshDir();
  put(dir, '100.json', record(100, { owner: 950, ownerIdentity: 'daemon-b' }));  // both read: alive and ours, ended
  put(dir, '101.json', record(101, { owner: 950, ownerIdentity: 'daemon-b' }));  // both read: gone, dropped
  put(dir, '102.json', record(102, { owner: 951, ownerIdentity: 'daemon-c' }));  // owner unread: kept
  put(dir, '103.json', record(103, { owner: 950, ownerIdentity: 'daemon-b' }));  // process unread: kept
  const read = new Map<number, string | null>([[950, 'some-shell'], [100, 'id-100'], [101, null], [102, 'id-102']]);
  const fake = fakeOps({ platform: 'win32', identity: async () => { throw new Error('must not query one pid at a time'); }, identities: async () => read });
  assert.deepEqual(await endRecordedMissionProcesses(dir, fake.ops), { ended: [100], dropped: 1, kept: 2 });
  assert.deepEqual(fake.trees, [100]);
  assert.deepEqual(readdirSync(dir).sort(), ['102.json', '103.json']);
});

test('Windows, a pid a successful query does not name is gone: its record is dropped, nothing ended', async () => {
  const dir = freshDir();
  put(dir, '100.json', record(100));
  const fake = fakeOps({ platform: 'win32', identities: async () => new Map([[OWNER, null], [100, null]]) });
  assert.deepEqual(await endRecordedMissionProcesses(dir, fake.ops), { ended: [], dropped: 1, kept: 0 });
  assert.deepEqual(fake.trees, []);
  assert.deepEqual(readdirSync(dir), []);
});

test('Windows, end to end over the batched reader: a failed chunk keeps its records, a pid answered twice keeps its own', async () => {
  const dir = freshDir();
  // 209 records and their owner: two chunks of the query, 200 pids (the owner
  // first) then the last 10.
  for (let pid = 1000; pid < 1209; pid++) put(dir, `${pid}.json`, record(pid));
  let calls = 0;
  let failed: number[] = [];
  const host = {
    platform: 'win32' as const,
    execAsync: async (_name: string, args: string[]) => {
      calls++;
      const pids = [...args.at(-1)!.matchAll(/ProcessId=(\d+)/g)].map((m) => Number(m[1]));
      if (calls === 2) { failed = pids; return { code: 1, stdout: '', stderr: 'timed out' }; }
      // The owner is gone; 1000 is alive under its identity, 1001 answered twice; the rest gone.
      const lines = pids.flatMap((pid) => pid === 1000 ? ['1000 id-1000'] : pid === 1001 ? ['1001 id-1001', '1001 id-1001'] : []);
      return { code: 0, stdout: lines.join('\r\n'), stderr: '' };
    },
  } as unknown as Parameters<typeof sweepOpsFor>[0];
  const ops = { ...sweepOpsFor(host), endTree: async () => {}, self: [7, 8] };
  const result = await endRecordedMissionProcesses(dir, ops);
  assert.equal(calls, 2);
  // Which records land in the failed chunk follows the directory's listing
  // order, which the file system decides: the expectation is read from it.
  assert.equal(failed.length, 10);
  assert.ok(!failed.includes(OWNER));
  const unread = readdirSync(dir).map((name) => Number(name.replace('.json', ''))).sort((a, b) => a - b);
  // The failed chunk's 10 pids were never read, nor 1001: their records stay.
  const expected = [...new Set([...failed, 1001])].sort((a, b) => a - b);
  assert.deepEqual(unread, expected);
  const ended = failed.includes(1000) ? [] : [1000];
  assert.deepEqual(result, { ended, dropped: 209 - expected.length - ended.length, kept: expected.length });
});

test('Windows, nothing recorded is no query at all', async () => {
  let calls = 0;
  const fake = fakeOps({ platform: 'win32', identities: async () => { calls++; return new Map(); } });
  await endRecordedMissionProcesses(freshDir(), fake.ops);
  assert.equal(calls, 0);
});

test('windowsProcessIdentities asks every pid in one PowerShell and reads each line as processIdentity would', async () => {
  const calls: { name: string; args: string[] }[] = [];
  let reply: { code: number; stdout: string } = {
    code: 0,
    stdout: '﻿100 2026-12-17T08:00:00.1234560Z\r\n102 2026-12-17T09:00:00.0000000Z\r\n999 2026-12-17T10:00:00.0000000Z\r\n'
      + `104 ${'x'.repeat(201)}\r\nnot a line\r\n`,
  };
  const host = {
    platform: 'win32' as const,
    execAsync: async (name: string, args: string[]) => { calls.push({ name, args }); return { ...reply, stderr: '' }; },
  } as unknown as Parameters<typeof windowsProcessIdentities>[0];
  const got = await windowsProcessIdentities(host, [100, 101, 102, 104]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.name, 'powershell');
  assert.match(calls[0]!.args.at(-1)!, /-Filter 'ProcessId=100 OR ProcessId=101 OR ProcessId=102 OR ProcessId=104'/);
  // Only the pids asked; one not listed, or answered with too long a text, is unknown.
  assert.deepEqual([...got.entries()].sort((a, b) => a[0] - b[0]), [
    [100, '2026-12-17T08:00:00.1234560Z'], [101, null], [102, '2026-12-17T09:00:00.0000000Z'], [104, null],
  ]);
  // A query that fails reads nobody: its pids are absent, not gone.
  reply = { code: 1, stdout: '100 2026-12-17T08:00:00.1234560Z' };
  assert.deepEqual([...(await windowsProcessIdentities(host, [100])).entries()], []);
  const throwing = { platform: 'win32' as const, execAsync: async () => { throw new Error('spawn failed'); } } as unknown as typeof host;
  assert.deepEqual([...(await windowsProcessIdentities(throwing, [100])).entries()], []);
  // A pid answered twice cannot be vouched for, even when both lines agree: absent too.
  reply = {
    code: 0,
    stdout: '100 2026-12-17T08:00:00.1234560Z\r\n100 2026-12-17T08:00:00.1234560Z\r\n102 2026-12-17T09:00:00.0000000Z\r\n',
  };
  assert.deepEqual([...(await windowsProcessIdentities(host, [100, 102])).entries()].sort((a, b) => a[0] - b[0]), [
    [102, '2026-12-17T09:00:00.0000000Z'],
  ]);
  // Not a pid that may be signalled: never put in a query.
  calls.length = 0;
  assert.deepEqual([...(await windowsProcessIdentities(host, [1, 0])).values()], [null, null]);
  assert.equal(calls.length, 0);
});

test('windowsProcessIdentities: a chunk that fails leaves only its own pids unread', async () => {
  const asked = Array.from({ length: 250 }, (_, i) => 2000 + i);
  let calls = 0;
  const host = {
    platform: 'win32' as const,
    execAsync: async (_name: string, args: string[]) => {
      calls++;
      if (calls === 1) throw new Error('timed out');
      const pids = [...args.at(-1)!.matchAll(/ProcessId=(\d+)/g)].map((m) => Number(m[1]));
      return { code: 0, stdout: pids.filter((pid) => pid % 2 === 0).map((pid) => `${pid} at-${pid}`).join('\r\n'), stderr: '' };
    },
  } as unknown as Parameters<typeof windowsProcessIdentities>[0];
  const got = await windowsProcessIdentities(host, asked);
  assert.equal(calls, 2);
  // The first 200 are absent; of the last 50, the named ones read, the others gone.
  assert.deepEqual([...got.keys()].sort((a, b) => a - b), asked.slice(200));
  for (const pid of asked.slice(200)) assert.equal(got.get(pid), pid % 2 === 0 ? `at-${pid}` : null);
});

test('windowsProcessIdentities words a live process as processIdentity does', { skip: process.platform !== 'win32' }, async () => {
  const host = getHost();
  const one = await processIdentity(host, process.pid);
  assert.ok(one);
  const many = await windowsProcessIdentities(host, [process.pid, process.ppid]);
  assert.equal(many.get(process.pid), one);
  assert.equal(many.get(process.ppid), await processIdentity(host, process.ppid));
});

test('sweepOpsFor batches the identity queries on Windows only', () => {
  const host = { execAsync: async () => ({ code: 0, stdout: '', stderr: '' }) };
  for (const platform of ['linux', 'darwin'] as const) {
    assert.equal(sweepOpsFor({ ...host, platform } as unknown as Parameters<typeof sweepOpsFor>[0]).identities, undefined);
  }
  assert.equal(typeof sweepOpsFor({ ...host, platform: 'win32' } as unknown as Parameters<typeof sweepOpsFor>[0]).identities, 'function');
});

test('a record being written is left in place, a stale half-written one is removed', async () => {
  const dir = freshDir();
  put(dir, '100.json.55.tmp', '{"pid":');
  put(dir, '101.json.55.tmp', '{"pid":');
  const old = (1_000_000 - 120_000) / 1000;
  utimesSync(join(dir, '101.json.55.tmp'), old, old);
  const { ops } = fakeOps();
  await endRecordedMissionProcesses(dir, ops);
  assert.deepEqual(readdirSync(dir), ['100.json.55.tmp']);
});

test('a missing registry is an empty one', async () => {
  const { ops } = fakeOps();
  assert.deepEqual(await endRecordedMissionProcesses(join(freshDir(), 'nope'), ops), { ended: [], dropped: 0, kept: 0 });
});

test('recordMissionProcess refuses a pid that would signal a group', () => {
  const dir = freshDir();
  for (const pid of [0, 1, -5]) recordMissionProcess(dir, { ...record(pid) });
  assert.deepEqual(readdirSync(dir), []);
});

class FakeChild extends EventEmitter { constructor(readonly pid: number | undefined) { super(); } }
const flush = () => new Promise((resolve) => setImmediate(resolve));
const identityHost = (ids: Record<number, string>) => ({
  platform: 'darwin' as const,
  execAsync: async (_name: string, args: string[]) => {
    const said = ids[Number(args[args.length - 1])];
    return { code: said ? 0 : 1, stdout: said ? `${said}\n` : '', stderr: '' };
  },
});

test('trackMissionProcess writes the record, and removes it when the CLI exits', async () => {
  const dir = freshDir();
  const child = new FakeChild(4242);
  trackMissionProcess(child, 'mission-x', { dir, host: identityHost({ 4242: 'Thu Oct 30 02:00:00 2026', 900: 'daemon' }), owner: 900, now: () => 5 });
  await flush();
  assert.deepEqual(readdirSync(dir), ['4242.json']);
  assert.deepEqual(parseMissionProcessRecord('4242.json', readFileSync(join(dir, '4242.json'), 'utf8')), {
    pid: 4242, missionId: 'mission-x', identity: 'Thu Oct 30 02:00:00 2026', owner: 900, ownerIdentity: 'daemon', recordedAt: 5,
  });
  child.emit('exit', 0, null);
  assert.deepEqual(readdirSync(dir), []);
});

test('trackMissionProcess writes nothing for a CLI gone first, or a daemon that cannot name itself', async () => {
  const dir = freshDir();
  const early = new FakeChild(4242);
  trackMissionProcess(early, 'm', { dir, host: identityHost({ 4242: 'x', 900: 'daemon' }), owner: 900 });
  early.emit('exit', 1, null);
  await flush();
  trackMissionProcess(new FakeChild(4243), 'm', { dir, host: identityHost({ 4243: 'x' }), owner: 901 });
  trackMissionProcess(new FakeChild(undefined), 'm', { dir, host: identityHost({}), owner: 900 });
  await flush();
  assert.equal(existsSync(dir) ? readdirSync(dir).length : 0, 0);
});

const posix = process.platform === 'linux' || process.platform === 'darwin';

test('end to end: the CLI of a dead daemon and its detached grandchild are ended', { skip: !posix }, async () => {
  const host = getHost();
  const dir = missionProcessDir(process.env.TIMON_HOME!);
  mkdirSync(dir, { recursive: true });
  // The "daemon": alive while the record is written, then gone.
  const owner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  // The "CLI", which starts something in a group of its own, as a browser helper does.
  const cli = spawn(process.execPath, ['-e', `
    const { spawn } = require('node:child_process');
    const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    console.log(g.pid);
    setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'ignore'] });
  const grandchild = await new Promise<number>((resolve) => cli.stdout!.once('data', (d: Buffer) => resolve(Number(d.toString().trim()))));
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  try {
    trackMissionProcess(cli, 'mission-e2e', { dir, host, owner: owner.pid! });
    for (let i = 0; i < 50 && !existsSync(join(dir, `${cli.pid}.json`)); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(existsSync(join(dir, `${cli.pid}.json`)), 'recorded');

    // While its daemon lives, nothing is touched.
    assert.equal((await endRecordedMissionProcesses(dir, sweepOpsFor(host))).kept, 1);
    assert.ok(alive(cli.pid!));

    owner.kill('SIGKILL');
    await new Promise((resolve) => owner.once('exit', resolve));
    const exited = new Promise((resolve) => cli.once('exit', resolve));
    const result = await endRecordedMissionProcesses(dir, sweepOpsFor(host));
    assert.deepEqual(result.ended, [cli.pid]);
    await exited;
    for (let i = 0; i < 50 && alive(grandchild); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(alive(grandchild), false, 'the detached grandchild went too');
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    for (const pid of [owner.pid, cli.pid, grandchild]) {
      if (pid && pid > 1) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    }
  }
});

test('processIdentity names a live process the same way twice, and a dead one not at all', { skip: !posix }, async () => {
  const host = getHost();
  const first = await processIdentity(host, process.pid);
  assert.ok(first);
  assert.equal(await processIdentity(host, process.pid), first);
  assert.equal(await processIdentity(host, 1.5), null);
  assert.equal(await processIdentity(host, -1), null);
});

test('after a service stop: nothing recorded is nothing said', async () => {
  const { endMissionsOfStoppedDaemon } = await import('./mission-processes.js');
  assert.equal(await endMissionsOfStoppedDaemon(freshDir(), getHost()), null);
});
