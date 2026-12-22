import assert from 'node:assert/strict';
import test from 'node:test';
import { openInEditor, vscodeFileUrl, type OpenInEditorDeps } from './open-in-editor.js';

const ORIGIN = 'http://127.0.0.1:3100';
const page = { isWindow: true, isMainFrame: true, url: `${ORIGIN}/chat` };

function deps(over: Partial<OpenInEditorDeps> = {}) {
  const calls: string[] = [];
  const value: OpenInEditorDeps = {
    platform: 'linux',
    localPage: true,
    callRoute: async (agentId, path, external) => {
      calls.push(`route:${agentId}:${path}:${external}`);
      return { status: 200, body: { kind: 'client', absolutePath: '/home/u/a b#1.ts' } };
    },
    stat: () => ({ isFile: () => true }),
    openExternal: async (url) => { calls.push(`open:${url}`); },
    ...over,
  };
  return { value, calls };
}

test('the daemon names the file, and VS Code gets an encoded address', async () => {
  const { value, calls } = deps();
  assert.deepEqual(await openInEditor(page, ORIGIN, { agentId: 'a', path: 'a b#1.ts' }, value), { status: 'opened' });
  assert.deepEqual(calls, ['route:a:a b#1.ts:false', 'open:vscode://file/home/u/a%20b%231.ts']);
});

test('the external flag reaches the route, whose refusal opens nothing', async () => {
  const { value, calls } = deps({
    callRoute: async (_agent, path, external) => {
      calls.push(`route:${path}:${external}`);
      return { status: 403, body: { error: 'forbidden' } };
    },
  });
  assert.deepEqual(await openInEditor(page, ORIGIN, { agentId: 'a', path: '/etc/hosts', external: true }, value), { status: 'failed', message: 'forbidden' });
  assert.deepEqual(calls, ['route:/etc/hosts:true']);
});

test('another machine, another origin, a network share or a missing file open nothing', async () => {
  const remote = deps({ localPage: false });
  assert.deepEqual(await openInEditor(page, ORIGIN, { agentId: 'a', path: 'x' }, remote.value), { status: 'remote' });
  assert.deepEqual(remote.calls, []);
  await assert.rejects(openInEditor({ ...page, url: 'https://evil.example/' }, ORIGIN, { agentId: 'a', path: 'x' }, deps().value));
  const share = deps({ platform: 'win32', callRoute: async () => ({ status: 200, body: { kind: 'client', absolutePath: '\\\\host\\share\\a' } }) });
  assert.equal((await openInEditor(page, ORIGIN, { agentId: 'a', path: 'a' }, share.value)).status, 'failed');
  const missing = deps({ stat: () => null });
  assert.equal((await openInEditor(page, ORIGIN, { agentId: 'a', path: 'a' }, missing.value)).status, 'failed');
  assert.ok(!missing.calls.some((c) => c.startsWith('open:')));
});

test('a Windows path keeps its drive', () => {
  assert.equal(vscodeFileUrl('C:\\Users\\me\\a?.ts', 'win32'), 'vscode://file/C:/Users/me/a%3F.ts');
});
