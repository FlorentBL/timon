import '../src/test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import {
  bindDialect, createAcpReplayPeer, createProviderContext, spawnOptions, type AcpScriptStep,
} from '../../packages/provider-testing/src/index.js';
import { apply } from '../official-providers/provider-acp/lib/index.js';

const init = {
  on: 'initialize',
  reply: {
    protocolVersion: 1, agentCapabilities: { loadSession: true },
    authMethods: [{ id: 'oauth-personal', name: 'Continue with Google' }],
  },
};
const failed = {
  code: -32603,
  message: 'Failed to start Antigravity: language server failed to start: open /private/account/installation_id: permission denied',
};
const signedOut = { code: -32000, message: 'Authentication required' };

function startupError(err: Error): boolean {
  assert.match(err.message, /language server failed to start/i);
  assert.match(err.message, /installation_id.*permission denied/i);
  assert.doesNotMatch(err.message, /sign in|private|account/i);
  return true;
}

async function open(steps: AcpScriptStep[], resumeSession: string | null = null) {
  const peer = createAcpReplayPeer([init, ...steps]);
  const ctx = createProviderContext();
  apply(ctx);
  const backend = bindDialect(ctx.registered.dialect('antigravity'), { id: 'antigravity' });
  const driver = backend.openSession!({
    io: peer.io, spawn: spawnOptions({ cwd: tmpdir() }, 'gemini-flash', resumeSession),
    host: { emit: () => undefined, requestPermission: async () => ({ allow: false }) },
  });
  try {
    return await driver.start();
  } finally {
    driver.close();
    peer.close();
    ctx.cleanup();
  }
}

test('a failed agy load followed by auth_required keeps the language server failure', async () => {
  await assert.rejects(open([
    { on: 'session/load', error: failed },
    { on: 'session/new', error: signedOut },
  ], 'previous'), startupError);
});

test('a successful retry supersedes an earlier failure and a genuine sign-in still gets advice', async () => {
  const session = await open([
    { on: 'session/load', error: failed },
    { on: 'session/new', reply: { sessionId: 'fresh' } },
  ], 'previous');
  assert.equal(session.sessionId, 'fresh');
  await assert.rejects(open([{ on: 'session/new', error: signedOut }]), /sign in first.*run `agy`/);
  const authOnly = { code: -32000, message: 'Failed to start Antigravity: Authentication required' };
  await assert.rejects(open([{ on: 'session/new', error: authOnly }]), /sign in first/);
});

test('a startup diagnostic in the RPC error details is recognised without echoing those details', async () => {
  const error = { code: -32000, message: 'Internal error', data: { message: failed.message } };
  await assert.rejects(open([{ on: 'session/new', error }]), startupError);
});

test('a language server crash reports the failure and a recovery step without exposing the raw response', async () => {
  const error = { code: -32000, message: 'Failed to start Antigravity: language server crashed (someone@example.test)' };
  await assert.rejects(open([{ on: 'session/new', error }]), (err: Error) => {
    assert.match(err.message, /process crashed.*agy usage/);
    assert.doesNotMatch(err.message, /someone|sign in/);
    return true;
  });
});

for (const code of [-32603, -32000]) {
  const error = { ...failed, code };
  test(`agy startup failure (${code}) is reported without the private path`, async () => {
    await assert.rejects(open([{ on: 'session/new', error }]), startupError);
  });

  test(`a failed agy quota session (${code}) leaves sign-in unknown`, async () => {
    const peer = createAcpReplayPeer([init, { on: 'session/new', error }]);
    const ctx = createProviderContext({ binaries: { agy: { converse: () => peer.conversation() } } });
    apply(ctx);
    const provider = ctx.registered.providers.get('antigravity')!;
    try {
      await assert.rejects(provider.usage!.probe(), startupError);
      const home = process.env.TIMON_HOME!;
      await assert.rejects(async () => provider.declares!.authStatus!({ HOME: home, USERPROFILE: home }), /unknown/);
      assert.deepEqual(peer.received.map((m) => m.method), ['initialize', 'session/new']);
    } finally {
      peer.close();
      ctx.cleanup();
    }
  });
}
