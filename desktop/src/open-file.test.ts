import assert from 'node:assert/strict';
import test from 'node:test';
import { openEntryWithApp, type OpenFileDeps } from './open-file.js';

const origin = 'http://127.0.0.1:4312';
const sender = { isWindow: true, isMainFrame: true, url: `${origin}/chat` };

function fake(
  platform: NodeJS.Platform,
  entries: Record<string, 'file' | 'dir'>,
  reply: { status: number; body: unknown } | Error,
  opts: { localPage?: boolean; openFailure?: string } = {},
) {
  const calls: string[] = [];
  const deps: OpenFileDeps = {
    platform,
    localPage: opts.localPage ?? true,
    callRoute: async (agentId, path) => {
      calls.push(`route:${agentId}:${path}`);
      if (reply instanceof Error) throw reply;
      return reply;
    },
    stat: (p) => (p in entries ? { isFile: () => entries[p] === 'file' } : null),
    openPath: async (p) => { calls.push(`open:${p}`); return opts.openFailure ?? ''; },
  };
  return { deps, calls };
}

const client = (absolutePath: string) => ({ status: 200, body: { kind: 'client', path: 'x', absolutePath } });

test('a document the daemon returned is opened with its application', async () => {
  const { deps, calls } = fake('win32', { 'C:\\work\\report.xlsx': 'file' }, client('C:\\work\\report.xlsx'));
  assert.deepEqual(await openEntryWithApp(sender, origin, { agentId: 'a', path: 'report.xlsx' }, deps), { status: 'opened' });
  assert.deepEqual(calls, ['route:a:report.xlsx', 'open:C:\\work\\report.xlsx']);
});

test('what the OS would run is never opened, whatever the daemon answered', async () => {
  for (const [platform, path] of [
    ['win32', 'C:\\work\\setup.exe'], ['win32', 'C:\\work\\run.bat'], ['win32', 'C:\\work\\link.lnk'],
    ['darwin', '/u/Calculator.app'], ['darwin', '/u/script.command'], ['linux', '/u/no-extension'],
  ] as const) {
    const { deps, calls } = fake(platform, { [path]: 'file' }, client(path));
    const outcome = await openEntryWithApp(sender, origin, { agentId: 'a', path: 'x' }, deps);
    assert.equal(outcome.status, 'failed', path);
    assert.equal(calls.some((c) => c.startsWith('open:')), false, path);
  }
});

test('a folder named like a document, a missing file, a share or a relative path are refused', async () => {
  for (const [platform, path, entries] of [
    ['darwin', '/u/Fake.pdf', { '/u/Fake.pdf': 'dir' }],
    ['linux', '/u/gone.pdf', {}],
    ['win32', '\\\\host\\share\\a.pdf', { '\\\\host\\share\\a.pdf': 'file' }],
    ['linux', 'relative.pdf', { 'relative.pdf': 'file' }],
  ] as const) {
    const { deps, calls } = fake(platform, entries, client(path));
    assert.equal((await openEntryWithApp(sender, origin, { agentId: 'a', path: 'x' }, deps)).status, 'failed', path);
    assert.equal(calls.some((c) => c.startsWith('open:')), false, path);
  }
});

test('a page of another machine is told so, and the daemon is not even asked', async () => {
  const { deps, calls } = fake('linux', {}, client('/u/a.pdf'), { localPage: false });
  assert.deepEqual(await openEntryWithApp(sender, origin, { agentId: 'a', path: 'a.pdf' }, deps), { status: 'remote' });
  assert.deepEqual(calls, []);
});

test('a refusal from the daemon, or from the OS, is a failure with its message', async () => {
  const refused = fake('linux', {}, { status: 415, body: { error: 'this file cannot be opened with a system application' } });
  assert.deepEqual(await openEntryWithApp(sender, origin, { agentId: 'a', path: 'n.txt' }, refused.deps), {
    status: 'failed', message: 'this file cannot be opened with a system application',
  });
  const noApp = fake('linux', { '/u/a.pdf': 'file' }, client('/u/a.pdf'), { openFailure: 'No application is associated' });
  assert.deepEqual(await openEntryWithApp(sender, origin, { agentId: 'a', path: 'a.pdf' }, noApp.deps), {
    status: 'failed', message: 'No application is associated',
  });
});

test('only the Timon main frame may ask, with an agent and a relative path', async () => {
  const { deps } = fake('linux', {}, client('/u/a.pdf'));
  await assert.rejects(openEntryWithApp({ ...sender, url: 'https://evil.example/' }, origin, { agentId: 'a', path: 'a.pdf' }, deps));
  await assert.rejects(openEntryWithApp({ ...sender, isMainFrame: false }, origin, { agentId: 'a', path: 'a.pdf' }, deps));
  for (const bad of [null, {}, { agentId: '', path: 'a.pdf' }, { agentId: 'a', path: '' }, { agentId: 'a', path: 'a\0.pdf' }]) {
    await assert.rejects(openEntryWithApp(sender, origin, bad, deps), /Invalid path/);
  }
});
