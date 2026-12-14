/**
 * Where the agent client comes from, and the shape check on a pair set by
 * hand: the environment or `google.agentClient` holding a template must say
 * so at once, by the setting's name, instead of ending on Google's
 * `invalid_client` after a whole consent. Nothing anywhere: the connector is
 * absent, not "misconfigured".
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setConfig, resetConfig } from '../../config/load.js';
import { TimonConfigSchema } from '../../config/schema.js';
import { googleAgentClient, googleAgentClientState, resetGoogleAgentClientForTests } from './client.js';

const GOOD_ID = '423194139957-abcdefghij0123456789.apps.googleusercontent.com';
const GOOD_SECRET = 'GOCSPX-not-a-real-secret';
// The exact template a maintainer's secrets.env still held on 5 December 2026.
const TEMPLATE = '<le secret du client …>'; // french-ok: the literal template under test

function withEnv(id: string | undefined, secret: string | undefined): void {
  if (id === undefined) delete process.env.TIMON_GOOGLE_AGENT_CLIENT_ID; else process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = id;
  if (secret === undefined) delete process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET; else process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = secret;
  resetGoogleAgentClientForTests();
}

/** Runs `fn` and returns what it wrote with `console.warn`. */
function warnings(fn: () => void): string[] {
  const said: string[] = [];
  const real = console.warn;
  console.warn = (...args: unknown[]) => { said.push(args.map(String).join(' ')); };
  try { fn(); } finally { console.warn = real; }
  return said;
}

test.afterEach(() => { withEnv(undefined, undefined); resetConfig(); });

test('nothing set and no build file: no client, and nothing to warn about', () => {
  withEnv(undefined, undefined);
  const said = warnings(() => assert.deepEqual(googleAgentClientState(), { kind: 'none' }));
  assert.deepEqual(said, []);
  assert.equal(googleAgentClient(), null);
});

test('a well-formed pair in the environment is the client', () => {
  withEnv(GOOD_ID, GOOD_SECRET);
  const state = googleAgentClientState();
  assert.equal(state.kind, 'ready');
  assert.equal(googleAgentClient()?.clientId, GOOD_ID);
  assert.equal(googleAgentClient()?.source, 'env');
});

test('the template left in the secret: misconfigured, one warning naming the variable, never the value', () => {
  withEnv(GOOD_ID, TEMPLATE);
  const said = warnings(() => {
    for (let i = 0; i < 3; i += 1) {
      assert.deepEqual(googleAgentClientState(), { kind: 'misconfigured', setting: 'TIMON_GOOGLE_AGENT_CLIENT_SECRET' });
    }
  });
  assert.equal(said.length, 1, 'said once per process');
  assert.match(said[0]!, /TIMON_GOOGLE_AGENT_CLIENT_SECRET/);
  assert.equal(said[0]!.includes(TEMPLATE), false);
  assert.equal(said[0]!.includes('secret du client'), false);
  assert.equal(said[0]!.includes(GOOD_ID), false, 'not the id either');
  assert.equal(googleAgentClient(), null, 'no consent may start with it');
});

test('other malformed halves are named by their variable', () => {
  for (const [id, secret, setting] of [
    ['dev-client.apps.googleusercontent.com', GOOD_SECRET, 'TIMON_GOOGLE_AGENT_CLIENT_ID'],
    ['<the client id>', GOOD_SECRET, 'TIMON_GOOGLE_AGENT_CLIENT_ID'],
    [GOOD_ID, '"GOCSPX-quoted-secret-value"', 'TIMON_GOOGLE_AGENT_CLIENT_SECRET'],
    [GOOD_ID, 'GOCSPX with spaces in it', 'TIMON_GOOGLE_AGENT_CLIENT_SECRET'],
    [GOOD_ID, 'short', 'TIMON_GOOGLE_AGENT_CLIENT_SECRET'],
    [undefined, GOOD_SECRET, 'TIMON_GOOGLE_AGENT_CLIENT_ID'],
    [GOOD_ID, undefined, 'TIMON_GOOGLE_AGENT_CLIENT_SECRET'],
  ] as const) {
    withEnv(id, secret);
    const said = warnings(() => assert.deepEqual(googleAgentClientState(), { kind: 'misconfigured', setting }, `${id} / ${secret}`));
    assert.equal(said.length, 1);
    if (secret) assert.equal(said[0]!.includes(secret), false, 'the value never reaches the log');
  }
});

test('a malformed environment pair is not bypassed by the config', () => {
  setConfig(TimonConfigSchema.parse({ google: { agentClient: { clientId: GOOD_ID, clientSecret: GOOD_SECRET } } }));
  withEnv(GOOD_ID, TEMPLATE);
  warnings(() => assert.equal(googleAgentClientState().kind, 'misconfigured'));
});

test('the config pair gets the same check, named by its key', () => {
  withEnv(undefined, undefined);
  setConfig(TimonConfigSchema.parse({ google: { agentClient: { clientId: GOOD_ID, clientSecret: TEMPLATE } } }));
  const said = warnings(() => assert.deepEqual(googleAgentClientState(), { kind: 'misconfigured', setting: 'google.agentClient.clientSecret' }));
  assert.equal(said.length, 1);
  assert.equal(said[0]!.includes(TEMPLATE), false);

  setConfig(TimonConfigSchema.parse({ google: { agentClient: { clientId: GOOD_ID, clientSecret: GOOD_SECRET, testing: true } } }));
  resetGoogleAgentClientForTests();
  const state = googleAgentClientState();
  assert.equal(state.kind, 'ready');
  assert.equal(state.kind === 'ready' && state.client.source, 'config');
  assert.equal(state.kind === 'ready' && state.client.testing, true);
});
